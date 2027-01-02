import { localPtyBackend, type PtySession } from "./local-pty-backend.js";
import type { RunRecordStore } from "./run-record-store.js";
import type { RunRecord } from "../shared/terminal-types.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { logger } from "../logger.js";

export interface TerminalCreateInput {
	sessionId: string;
	workspaceId: string;
	/** Optional client tab id so one session can own multiple independent PTYs. */
	clientTabId?: string;
	cols?: number;
	rows?: number;
}

export interface TerminalSession {
	id: string;
	sessionId: string;
	clientTabId: string;
	workspaceId: string;
	cwd: string;
	pty: PtySession;
	createdAt: number;
	lastActivityAt: number;
	attachedClients: number;
	idleTimer: ReturnType<typeof setTimeout> | null;
	// In-flight Run state used to slice pty output into a run record.
	activeRun?: RunRecord;
	// Sentinel-scanner state for the active run only.
	sentinelBuffer: string;
	sentinelTag?: string;
	// Set true once both echo + result of the sentinel have been processed and
	// we've collected an exit code (or run-cancel). The next chunk falls back
	// to pass-through immediately.
	sentinelDone: boolean;
}

export interface ProcessedChunk {
	/** Output to forward to client and append to log (sentinel artifacts removed). */
	cleaned: string;
	/** When the active run just completed via sentinel detection. */
	finishedRun?: { exitCode: number | null; signal?: string };
}

const SENTINEL_PREFIX = "__INNO_RUN_DONE_";
/** Max bytes we hold in the trailing-window buffer while scanning. */
const SENTINEL_SCAN_WINDOW = SENTINEL_PREFIX.length + 32 + 1 + 10 + 1;

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Upper bound of concurrent PTYs per inno session to prevent runaway shell leaks. */
const MAX_TERMINALS_PER_SESSION = 8;
/** Global upper bound of concurrent PTYs across all sessions. */
const MAX_GLOBAL_TERMINALS = 32;
/** Default idle timeout before reaping a detached PTY without an active run. */
const DEFAULT_DETACHED_IDLE_TTL_MS = 10 * 60_000;

export interface TerminalSessionManagerOptions {
	maxPerSession?: number;
	maxGlobal?: number;
	detachedIdleTtlMs?: number;
}

/**
 * Manages live PTY sessions keyed by (innoSessionId, clientTabId).
 *
 * Each tab slot gets at most one live PTY at a time: re-creating for the same
 * (sessionId, clientTabId) kills the previous PTY so reconnects never leak
 * shells, while distinct tabs under the same session can run concurrently.
 */
export class TerminalSessionManager {
	private bySlotKey = new Map<string, TerminalSession>();
	private bySessionIds = new Map<string, Set<string>>();
	private byTerminalId = new Map<string, TerminalSession>();
	private readonly maxPerSession: number;
	private readonly maxGlobal: number;
	private readonly detachedIdleTtlMs: number;

	constructor(
		private readonly registry: WorkspaceRegistry,
		private readonly runs: RunRecordStore,
		options: TerminalSessionManagerOptions = {},
	) {
		this.maxPerSession = Math.max(1, options.maxPerSession ?? MAX_TERMINALS_PER_SESSION);
		this.maxGlobal = Math.max(1, options.maxGlobal ?? MAX_GLOBAL_TERMINALS);
		this.detachedIdleTtlMs = options.detachedIdleTtlMs ?? DEFAULT_DETACHED_IDLE_TTL_MS;
	}

	private slotKey(sessionId: string, clientTabId: string): string {
		return `${sessionId}::${clientTabId}`;
	}

	async createAsync(input: TerminalCreateInput): Promise<TerminalSession> {
		const cwd = await this.registry.resolveWorkspaceDirByIdAsync(input.workspaceId);
		if (!cwd) throw new Error(`Workspace not found: ${input.workspaceId}`);

		const clientTabId = input.clientTabId?.trim() || "default";
		const key = this.slotKey(input.sessionId, clientTabId);

		// Kill any pre-existing terminal in the exact same tab slot.
		const previous = this.bySlotKey.get(key);
		if (previous) this.close(previous.id);

		const existingIds = this.bySessionIds.get(input.sessionId);
		if (existingIds && existingIds.size >= this.maxPerSession) {
			throw new Error(`Too many open terminals for session (max ${this.maxPerSession})`);
		}
		if (this.byTerminalId.size >= this.maxGlobal) {
			throw new Error(`Too many open terminals globally (max ${this.maxGlobal})`);
		}

		const pty = localPtyBackend.create({
			cwd,
			cols: input.cols ?? 100,
			rows: input.rows ?? 24,
			env: {
				...process.env,
				INNO_WORKSPACE: cwd,
				INNO_SESSION: input.sessionId,
			},
		});

		const ts: TerminalSession = {
			id: pty.id,
			sessionId: input.sessionId,
			clientTabId,
			workspaceId: input.workspaceId,
			cwd,
			pty,
			createdAt: Date.now(),
			lastActivityAt: Date.now(),
			attachedClients: 0,
			idleTimer: null,
			sentinelBuffer: "",
			sentinelDone: false,
		};
		this.bySlotKey.set(key, ts);
		this.byTerminalId.set(ts.id, ts);
		let sessionSet = this.bySessionIds.get(input.sessionId);
		if (!sessionSet) {
			sessionSet = new Set();
			this.bySessionIds.set(input.sessionId, sessionSet);
		}
		sessionSet.add(ts.id);

		pty.onExit(() => {
			// Auto-cleanup when the shell process dies on its own.
			this.unlink(ts);
		});
		// Arm idle reap immediately so a created PTY that never attaches a WS cannot leak forever.
		this.scheduleIdleReap(ts);

		return ts;
	}

	private clearIdleTimer(ts: TerminalSession): void {
		if (ts.idleTimer) {
			clearTimeout(ts.idleTimer);
			ts.idleTimer = null;
		}
	}

	private scheduleIdleReap(ts: TerminalSession): void {
		this.clearIdleTimer(ts);
		if (this.detachedIdleTtlMs <= 0 || ts.attachedClients > 0) return;
		const remaining = this.detachedIdleTtlMs - (Date.now() - ts.lastActivityAt);
		// Re-arm for a full TTL when an active run kept the PTY past the initial window
		// so the callback never busy-loops on a 0ms timer.
		const delay = remaining > 0 ? remaining : this.detachedIdleTtlMs;
		ts.idleTimer = setTimeout(() => {
			ts.idleTimer = null;
			if (!this.byTerminalId.has(ts.id) || ts.attachedClients > 0) return;
			if (ts.activeRun || Date.now() - ts.lastActivityAt < this.detachedIdleTtlMs) {
				this.scheduleIdleReap(ts);
				return;
			}
			logger.info({ terminalId: ts.id, sessionId: ts.sessionId, idleTtlMs: this.detachedIdleTtlMs }, "reaping idle detached PTY");
			this.close(ts.id);
		}, delay);
		ts.idleTimer.unref?.();
	}

	touch(ts: TerminalSession): void {
		ts.lastActivityAt = Date.now();
		if (ts.attachedClients === 0 && ts.idleTimer) {
			this.scheduleIdleReap(ts);
		}
	}

	attachClient(ts: TerminalSession): void {
		ts.attachedClients += 1;
		this.clearIdleTimer(ts);
		ts.lastActivityAt = Date.now();
	}

	detachClient(ts: TerminalSession): void {
		ts.attachedClients = Math.max(0, ts.attachedClients - 1);
		ts.lastActivityAt = Date.now();
		if (ts.attachedClients === 0 && this.byTerminalId.has(ts.id)) {
			this.scheduleIdleReap(ts);
		}
	}

	get(id: string): TerminalSession | undefined {
		return this.byTerminalId.get(id);
	}

	close(id: string): void {
		const ts = this.byTerminalId.get(id);
		if (!ts) return;
		try { ts.pty.kill(); } catch (err) { logger.warn({ err }, "pty kill failed (process already dead)"); /* already dead */ }
		this.unlink(ts);
	}

	private unlink(ts: TerminalSession): void {
		this.clearIdleTimer(ts);
		this.byTerminalId.delete(ts.id);
		const key = this.slotKey(ts.sessionId, ts.clientTabId);
		if (this.bySlotKey.get(key)?.id === ts.id) {
			this.bySlotKey.delete(key);
		}
		const sessionSet = this.bySessionIds.get(ts.sessionId);
		if (sessionSet) {
			sessionSet.delete(ts.id);
			if (sessionSet.size === 0) this.bySessionIds.delete(ts.sessionId);
		}
	}

	closeAll(): void {
		for (const id of Array.from(this.byTerminalId.keys())) {
			this.close(id);
		}
	}

	/**
	 * Start a Run on this terminal: writes the wrapped command, opens a run
	 * record, primes the sentinel scanner. The wrapped form:
	 *
	 *   ( <user command> ) ; printf '\n__INNO_RUN_DONE_<runId> %d\n' "$?"
	 *
	 * The `( ... )` subshell isolates the user command so a stray exit/return
	 * doesn't kill the interactive shell. The sentinel ALWAYS prints, so even
	 * non-zero exits are reported.
	 *
	 * The whole line is wrapped in `\e[200~ ... \e[201~` (bracketed paste mode)
	 * so the user's shell readline (esp. zsh-autosuggestions /
	 * zsh-syntax-highlighting) does NOT mangle the echoed sentinel tag with
	 * inline ANSI control codes — otherwise our scanner would never find the
	 * tag as a contiguous substring in the echoed line.
	 */
	startRun(ts: TerminalSession, command: string, sourceFile?: string): RunRecord {
		// Finalize any prior unfinished run before starting a new one.
		if (ts.activeRun) this.finishActiveRun(ts, null);
		const record = this.runs.start({
			sessionId: ts.sessionId,
			workspaceId: ts.workspaceId,
			command,
			cwd: ts.cwd,
			sourceFile,
		});
		ts.activeRun = record;
		ts.sentinelBuffer = "";
		ts.sentinelTag = `${SENTINEL_PREFIX}${record.id}`;
		ts.sentinelDone = false;
		this.touch(ts);

		const wrapped = process.platform === "win32"
			? `& { ${command} }; Write-Host ("\`n{0} {1}" -f "${ts.sentinelTag}", $LASTEXITCODE)`
			: `( ${command} ) ; printf '\\n%s %d\\n' "${ts.sentinelTag}" "$?"`;
		// \e[200~ ... \e[201~ = bracketed paste; \r submits.
		const BRACKETED_PASTE_START = "\x1b[200~";
		const BRACKETED_PASTE_END = "\x1b[201~";
		ts.pty.write(`${BRACKETED_PASTE_START}${wrapped}${BRACKETED_PASTE_END}\r`);
		return record;
	}

	/**
	 * Filter a pty output chunk while a run is active.
	 *
	 * Strategy: the user shell's readline echoes the wrapped command back with
	 * embedded ANSI escapes (zsh-syntax-highlighting wraps every char in
	 * `\e[7m...\e[27m`, zsh-autosuggestions inserts `\e[K`, etc.), so the
	 * echoed sentinel tag is rarely a contiguous substring in our pty stream.
	 *
	 * The printf marker line, on the other hand, is pure shell stdout and is
	 * NOT subject to readline highlighting. So we scan for the unique pattern
	 * `<tag> <int>` — which can only appear in the printf result — using a
	 * regex. We strip that line from the forwarded stream and capture the
	 * exit code.
	 *
	 * The echoed wrapper line itself is passed through to xterm unchanged.
	 * The user briefly sees the wrapper command in the terminal. Acceptable
	 * for an MVP; cosmetic improvements (e.g. line-rewriting) can come later.
	 */
	processOutput(ts: TerminalSession, chunk: string): ProcessedChunk {
		if (!ts.activeRun || !ts.sentinelTag || ts.sentinelDone) {
			return { cleaned: chunk };
		}

		ts.sentinelBuffer += chunk;
		const buf = ts.sentinelBuffer;
		const pattern = new RegExp(`${escapeRegex(ts.sentinelTag)}\\s+(-?\\d+)\\s*(\\n|\\r\\n)?`);
		const m = pattern.exec(buf);

		if (!m) {
			// Hold the trailing window so we don't miss a split marker.
			const cut = Math.max(0, buf.length - SENTINEL_SCAN_WINDOW);
			const out = buf.slice(0, cut);
			ts.sentinelBuffer = buf.slice(cut);
			return { cleaned: out };
		}

		const exitCode = Number.parseInt(m[1], 10);
		const matchEnd = m.index + m[0].length;
		// Strip the entire line containing the marker so the user doesn't see it.
		const lineStart = buf.lastIndexOf("\n", m.index - 1) + 1;
		const cleaned = buf.slice(0, lineStart) + buf.slice(matchEnd);
		ts.sentinelBuffer = "";
		ts.sentinelDone = true;
		return {
			cleaned,
			finishedRun: { exitCode },
		};
	}

	/** Capture a chunk into the active run's log (if any). */
	recordOutput(ts: TerminalSession, chunk: string): void {
		if (!ts.activeRun) return;
		try {
			this.runs.appendOutput(ts.activeRun, chunk);
		} catch (err) {
			logger.warn({ err }, "failed to record terminal output chunk (best-effort)");
			// best-effort; don't break the pty stream
		}
	}

	/** Mark the active run as complete based on a shell exit-code echo. */
	finishActiveRun(ts: TerminalSession, exitCode: number | null, signal?: string): RunRecord | null {
		const run = ts.activeRun;
		if (!run) return null;
		ts.activeRun = undefined;
		ts.sentinelBuffer = "";
		ts.sentinelTag = undefined;
		ts.sentinelDone = false;
		this.touch(ts);
		return this.runs.finish(run, { exitCode, signal });
	}
}
