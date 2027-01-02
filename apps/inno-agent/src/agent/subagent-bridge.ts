/**
 * Worker-side bridge to `pi-subagents@0.91.0`'s in-process event-bus RPC.
 *
 * Keeps `pi-subagents` as the single owner of run state and artifacts while
 * exposing a bounded, path-sanitized, read+control seam to Master over IPC.
 * Never exposes `spawn` or `manage` methods and always cleans up listeners.
 */
import { randomUUID } from "node:crypto";
import { open, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { logger, sanitizeHomePath } from "../logger.js";
import {
	SUBAGENT_DETAIL_MAX_BYTES,
	SUBAGENT_TRANSCRIPT_MAX_LINES,
	type SubagentEventHint,
	type SubagentEventKind,
	type SubagentRpcError,
	type SubagentRpcMethod,
	type SubagentRpcResult,
} from "../shared/subagent-protocol.js";
import { resolveAllowedReadPathAsync } from "../utils/path-safety.js";
import type { SubagentEventBus } from "./extensions/bundled-plugins.js";
import { CASCADE_STOP_TIMEOUT_MS, collectStoppableTopLevelRunIds, stopActiveSubagentRuns } from "./subagent-cascade-stop.js";

export { collectStoppableTopLevelRunIds };

const RPC_REQUEST_EVENT = "subagents:rpc:v1:request";
const RPC_READY_EVENT = "subagents:rpc:v1:ready";
const RPC_REPLY_PREFIX = "subagents:rpc:v1:reply:";
const DEFAULT_RPC_TIMEOUT_MS = 10_000;

const ALLOWED_RPC_METHODS: ReadonlySet<string> = new Set<SubagentRpcMethod>([
	"ping",
	"status",
	"steer",
	"interrupt",
	"stop",
	"cost",
]);

/** Keys carrying host filesystem paths that must never cross IPC into browser DTOs. */
const PATH_FIELD_KEYS = new Set([
	"asyncDir",
	"sessionFile",
	"outputFile",
	"archivePath",
	"artifactPaths",
	"cwd",
	"sessionDir",
	"reportPath",
	"transcriptPath",
]);

const SUBSCRIBED_EVENTS: ReadonlyArray<{ channel: string; kind: SubagentEventKind }> = [
	{ channel: RPC_READY_EVENT, kind: "rpc_ready" },
	{ channel: "subagent:async-started", kind: "async_started" },
	{ channel: "subagent:child-status", kind: "child_status" },
	{ channel: "subagent:async-complete", kind: "async_complete" },
	{ channel: "subagent:process-terminal", kind: "process_terminal" },
	{ channel: "task:subagent:lifecycle", kind: "foreground_lifecycle" },
	{ channel: "subagent:control-event", kind: "control_event" },
];

export interface SubagentHostBridgeOptions {
	getSessionId: () => string;
	getAllowedSessionRoots?: () => readonly string[];
	onEvent: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
}

export interface SubagentTranscriptEntry {
	role: "user" | "assistant" | "tool" | "system";
	text: string;
	toolName?: string;
	timestamp?: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Scrub absolute home/temp filesystem paths embedded inside free-form text. */
export function scrubEmbeddedHostPaths(input: string): string {
	return sanitizeHomePath(input)
		.replace(/\/var\/folders\/[^\s"')]+/g, "<tmp>")
		.replace(/\/private\/var\/folders\/[^\s"')]+/g, "<tmp>")
		.replace(/\/Users\/[^/\s"')]+/g, "~")
		.replace(/\/home\/[^/\s"')]+/g, "~")
		.replace(/[A-Za-z]:\\Users\\[^\\\s"')]+/g, "~");
}

function boundedString(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = scrubEmbeddedHostPaths(value.trim());
	if (!trimmed) return undefined;
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

function toEventHint(raw: unknown): SubagentEventHint {
	const rec = asRecord(raw);
	const ts = typeof rec?.ts === "number" && Number.isFinite(rec.ts) ? rec.ts : Date.now();
	if (!rec) return { ts };
	const runId = boundedString(rec.runId ?? rec.id ?? rec.asyncId, 128);
	const childId = boundedString(rec.childId, 128);
	const agent = boundedString(rec.agent, 96);
	const label = boundedString(rec.label ?? rec.description, 120);
	const status = boundedString(rec.status ?? rec.state, 48);
	const mode = boundedString(rec.mode, 48);
	const parentWorkflowRunId = boundedString(rec.parentWorkflowRunId, 128);
	const workflowKey = boundedString(rec.workflowKey, 128);
	return {
		...(runId ? { runId } : {}),
		...(childId ? { childId } : {}),
		...(agent ? { agent } : {}),
		...(label ? { label } : {}),
		...(status ? { status } : {}),
		...(mode ? { mode } : {}),
		...(typeof rec.success === "boolean" ? { success: rec.success } : {}),
		...(parentWorkflowRunId ? { parentWorkflowRunId } : {}),
		...(workflowKey ? { workflowKey } : {}),
		ts,
	};
}

/** Recursively strip filesystem path keys and sanitize strings for safe browser projection. */
export function sanitizeSubagentPayload(value: unknown, depth = 0): unknown {
	if (depth > 8 || value == null) return value;
	if (typeof value === "string") {
		const cleaned = scrubEmbeddedHostPaths(value);
		return cleaned.length > 8_000 ? `${cleaned.slice(0, 8_000)}…` : cleaned;
	}
	if (typeof value !== "object") return value;
	if (Array.isArray(value)) {
		const slice = value.length > 200 ? value.slice(-200) : value;
		return slice.map((item) => sanitizeSubagentPayload(item, depth + 1));
	}
	const out: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
		if (PATH_FIELD_KEYS.has(key)) continue;
		out[key] = sanitizeSubagentPayload(entry, depth + 1);
	}
	return out;
}

const NOT_FOUND_STATUS_RE = /No run matches\b|No active top-level async runs|Async run not found/i;
const STATUS_NOISE_LINE_RE = /^\s*(Artifacts:|Output:|Session:|Events:|Log:|Spawn budget:|Active async capacity:|Transcript target:|Transcript tail from|Mission:|Run fan-out:|Detached non-interactive run:|Active top-level async runs|No run matches|No active top-level async runs|Commands:)/i;
const SAFE_RUN_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

function formatCompactTokens(input: number, output: number): string | undefined {
	const total = Math.max(0, input) + Math.max(0, output);
	if (!Number.isFinite(total) || total <= 0) return undefined;
	if (total < 1000) return `${Math.round(total)} tok`;
	if (total < 1_000_000) return `${(total / 1000).toFixed(1).replace(/\.0$/, "")}k tok`;
	return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, "")}m tok`;
}

function splitModelAndThinking(rawModel: unknown): { model?: string; thinking?: string; resolvedModel?: { provider?: string; model: string } } {
	if (typeof rawModel !== "string" || !rawModel.trim()) return {};
	const trimmed = rawModel.trim();
	const colonIdx = trimmed.lastIndexOf(":");
	const hasThinkingSuffix = colonIdx > 0 && /^(?:minimal|low|medium|high|xhigh|off|none)$/i.test(trimmed.slice(colonIdx + 1));
	const baseModel = hasThinkingSuffix ? trimmed.slice(0, colonIdx) : trimmed;
	const thinking = hasThinkingSuffix ? trimmed.slice(colonIdx + 1).toLowerCase() : undefined;
	const slash = baseModel.indexOf("/");
	const resolvedModel = slash > 0
		? { provider: baseModel.slice(0, slash), model: baseModel.slice(slash + 1) }
		: { model: baseModel };
	return { model: baseModel, ...(thinking ? { thinking } : {}), resolvedModel };
}

/**
 * Fallback loader for completed foreground runs whose `session.jsonl` and
 * `subagent-artifacts/*_meta.json` persist on disk under the current session
 * directory even though `pi-subagents`'s in-memory `foregroundRuns` lookup
 * returned `No run matches`. Strictly scoped to the caller's session directory.
 */
async function readPersistedForegroundRun(
	runId: string,
	index: number,
	sessionId: string,
	allowedRoots: readonly string[],
	lines: number,
): Promise<Record<string, unknown> | null> {
	if (!SAFE_RUN_ID_RE.test(runId) || !sessionId || allowedRoots.length === 0) return null;
	const safeIndex = Math.max(0, Math.min(64, Math.floor(index)));
	const cleanSessionId = sessionId.replace(/\.jsonl$/i, "");
	if (!cleanSessionId) return null;

	for (const root of allowedRoots) {
		let dirNames: string[] = [];
		try {
			dirNames = await readdir(root);
		} catch {
			continue;
		}
		const sessionFolder = dirNames.find(
			(name) => name === cleanSessionId || name.endsWith(`_${cleanSessionId}`),
		);
		if (!sessionFolder) continue;

		const candidateSessionFile = path.join(root, sessionFolder, runId, `run-${safeIndex}`, "session.jsonl");
		const parsedTranscript = await readSubagentSessionTranscript(candidateSessionFile, allowedRoots, lines);
		if (!parsedTranscript) continue;

		// Optional metadata enrichment from `<root>/subagent-artifacts/<runId>_<agent>_<index>_meta.json`.
		let agent: string | undefined;
		let exitCode: number | undefined;
		let durationMs: number | undefined;
		let turns: number | undefined;
		let toolCount: number | undefined;
		let tokensText: string | undefined;
		let modelInfo: ReturnType<typeof splitModelAndThinking> = {};
		const artifactsDir = path.join(root, "subagent-artifacts");
		try {
			const files = await readdir(artifactsDir);
			const metaSuffix = `_${safeIndex}_meta.json`;
			const metaFile = files.find((name) => name.startsWith(`${runId}_`) && name.endsWith(metaSuffix));
			if (metaFile) {
				const safeMetaPath = await resolveAllowedReadPathAsync(path.join(artifactsDir, metaFile), allowedRoots);
				if (safeMetaPath) {
					const rawMeta = JSON.parse(await readFile(safeMetaPath, "utf8")) as Record<string, unknown>;
					if (typeof rawMeta.agent === "string" && rawMeta.agent.trim()) agent = rawMeta.agent.trim();
					if (typeof rawMeta.exitCode === "number" && Number.isFinite(rawMeta.exitCode)) exitCode = rawMeta.exitCode;
					if (typeof rawMeta.durationMs === "number" && Number.isFinite(rawMeta.durationMs) && rawMeta.durationMs >= 0) {
						durationMs = rawMeta.durationMs;
					}
					if (typeof rawMeta.toolCount === "number" && Number.isFinite(rawMeta.toolCount) && rawMeta.toolCount >= 0) {
						toolCount = rawMeta.toolCount;
					}
					modelInfo = splitModelAndThinking(rawMeta.model);
					const usage = asRecord(rawMeta.usage);
					if (usage) {
						if (typeof usage.turns === "number" && Number.isFinite(usage.turns) && usage.turns >= 0) {
							turns = usage.turns;
						}
						const inputTok = typeof usage.input === "number" ? usage.input : 0;
						const outputTok = typeof usage.output === "number" ? usage.output : 0;
						tokensText = formatCompactTokens(inputTok, outputTok);
					}
				}
			}
		} catch {
			// Metadata enrichment is best-effort; transcript alone is still valuable.
		}

		const state = exitCode !== undefined && exitCode !== 0 ? "failed" : "completed";
		return {
			runId,
			state,
			mode: "single",
			...(agent ? { agent } : {}),
			...(modelInfo.model ? { model: modelInfo.model } : {}),
			...(modelInfo.resolvedModel ? { resolvedModel: modelInfo.resolvedModel } : {}),
			...(modelInfo.thinking ? { thinking: modelInfo.thinking } : {}),
			...(turns !== undefined ? { turns } : {}),
			...(toolCount !== undefined ? { toolCount } : {}),
			...(tokensText ? { tokensText } : {}),
			...(durationMs !== undefined ? { durationMs } : {}),
			...(parsedTranscript.task ? { task: parsedTranscript.task } : {}),
			...(parsedTranscript.finalOutput ? { finalOutput: parsedTranscript.finalOutput } : {}),
			entries: parsedTranscript.entries,
			...(parsedTranscript.truncated ? { truncated: true } : {}),
			details: {
				state,
				mode: "single",
				...(agent ? { agent } : {}),
				...(turns !== undefined ? { turns } : {}),
				...(toolCount !== undefined ? { toolCount } : {}),
				...(durationMs !== undefined ? { durationMs } : {}),
			},
			text: "",
		};
	}
	return null;
}

/** Ensure serialized RPC payloads stay within the 64 KB inspection budget. */
export function capSubagentPayload(
	value: unknown,
	maxBytes = SUBAGENT_DETAIL_MAX_BYTES,
): { data: unknown; truncated: boolean } {
	const sanitized = sanitizeSubagentPayload(value);
	try {
		const encoded = JSON.stringify(sanitized);
		if (encoded !== undefined && Buffer.byteLength(encoded, "utf8") <= maxBytes) {
			return { data: sanitized, truncated: false };
		}
	} catch {
		return { data: { text: "", truncated: true }, truncated: true };
	}
	const rec = asRecord(sanitized);
	if (!rec) {
		const str = typeof sanitized === "string" ? sanitized : "";
		return { data: `${str.slice(0, Math.max(256, Math.floor(maxBytes / 4)))}…`, truncated: true };
	}
	const slim: Record<string, unknown> = { truncated: true };
	for (const key of ["text", "task", "finalOutput", "output", "summary"]) {
		if (typeof rec[key] === "string") {
			slim[key] = (rec[key] as string).slice(-Math.min(12_000, Math.floor(maxBytes / 3)));
		}
	}
	for (const key of [
		"fleet", "asyncSnapshot", "resolvedModel", "version", "state", "status",
		"agent", "label", "runId", "id", "mode", "context", "model", "thinking",
		"turns", "toolCount", "tokensText", "durationMs", "notFound", "error",
	]) {
		if (rec[key] !== undefined) slim[key] = rec[key];
	}
	if (Array.isArray(rec.entries)) {
		const kept = [...rec.entries];
		while (kept.length > 0 && Buffer.byteLength(JSON.stringify({ ...slim, entries: kept }), "utf8") > maxBytes) {
			kept.shift();
		}
		slim.entries = kept;
	}
	if (Buffer.byteLength(JSON.stringify(slim), "utf8") > maxBytes && typeof slim.text === "string") {
		slim.text = (slim.text as string).slice(-4_000);
	}
	if (Buffer.byteLength(JSON.stringify(slim), "utf8") > maxBytes && Array.isArray(slim.entries)) {
		slim.entries = [];
	}
	return { data: slim, truncated: true };
}

interface ParsedStatusMeta {
	state?: string;
	mode?: string;
	context?: string;
	agent?: string;
	label?: string;
	turns?: number;
	toolCount?: number;
	tokensText?: string;
	model?: string;
	thinking?: string;
	/** Server-only path; never sent over IPC to Master or browser. */
	sessionFile?: string;
}

/** Parse structured metadata from `pi-subagents` status text output without leaking artifact paths. */
export function parseSubagentStatusText(text: string): ParsedStatusMeta {
	const meta: ParsedStatusMeta = {};
	const stateMatch = text.match(/^State:\s*(\S+)/mi);
	if (stateMatch?.[1]) meta.state = stateMatch[1].trim().toLowerCase();

	const modeMatch = text.match(/^Mode:\s*(\S+)(?:\s*\[(\w+)\])?/mi);
	if (modeMatch?.[1]) meta.mode = modeMatch[1].trim().toLowerCase();
	if (modeMatch?.[2]) meta.context = modeMatch[2].trim().toLowerCase();

	const stepMatch = text.match(/^Step:\s*\d+\s*\(([^:)]+)(?::\s*([^)]+))?\)(?:\s*\[(\w+)\])?\s*\|([^\n]+)/mi);
	if (stepMatch) {
		meta.agent = stepMatch[1]?.trim();
		if (stepMatch[2]?.trim()) meta.label = stepMatch[2].trim();
		if (stepMatch[3]?.trim()) meta.context = stepMatch[3].trim().toLowerCase();
		const rest = stepMatch[4] ?? "";
		const turnsMatch = rest.match(/(\d+)\s+turns?/i);
		if (turnsMatch) meta.turns = Number(turnsMatch[1]);
		const toolsMatch = rest.match(/(\d+)\s+tools?/i);
		if (toolsMatch) meta.toolCount = Number(toolsMatch[1]);
		const tokMatch = rest.match(/(\d+(?:\.\d+)?[kKmM]?\s+tok)/i);
		if (tokMatch?.[1]) meta.tokensText = tokMatch[1].trim();
		const parts = rest.split("|").map((p) => p.trim()).filter(Boolean);
		const modelPart = parts.find((p) => p.includes("/") && !p.startsWith("active ") && !p.includes("turns") && !p.includes("tools"));
		if (modelPart) {
			const [m, thinkPart] = modelPart.split("·").map((s) => s.trim());
			if (m) meta.model = m;
			const thinkMatch = thinkPart?.match(/thinking\s+(\S+)/i);
			if (thinkMatch?.[1]) meta.thinking = thinkMatch[1];
		}
		if (!meta.state && parts[0]) meta.state = parts[0].toLowerCase();
	}

	const sessionMatch = text.match(/^\s*Session:\s*(\S[^\r\n]*)/mi);
	if (sessionMatch?.[1]) meta.sessionFile = sessionMatch[1].trim();
	return meta;
}

function summarizeToolArgs(args: unknown): string {
	const rec = asRecord(args);
	if (!rec) return "";
	for (const key of ["command", "path", "file_path", "filePath", "pattern", "query", "url", "title"]) {
		const val = rec[key];
		if (typeof val === "string" && val.trim()) {
			return scrubEmbeddedHostPaths(val.trim()).slice(0, 240);
		}
	}
	return "";
}

function extractTextFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b): b is { type: string; text: string } => Boolean(b && typeof b === "object" && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string"))
		.map((b) => b.text)
		.join("\n");
}

/**
 * Safely tail a child's JSONL transcript inside allowed session roots.
 * Returns structured user/assistant/tool entries with embedded host paths scrubbed.
 */
async function readSubagentSessionTranscript(
	sessionFile: string,
	allowedRoots: readonly string[],
	maxLines = 120,
): Promise<{ entries: SubagentTranscriptEntry[]; task?: string; finalOutput?: string; truncated: boolean } | null> {
	const safePath = await resolveAllowedReadPathAsync(sessionFile, allowedRoots);
	if (!safePath) return null;
	const clampedLines = Math.max(1, Math.min(SUBAGENT_TRANSCRIPT_MAX_LINES, Math.floor(maxLines)));
	let handle: Awaited<ReturnType<typeof open>> | null = null;
	try {
		handle = await open(safePath, "r");
		const stat = await handle.stat();
		const maxRead = Math.min(stat.size, SUBAGENT_DETAIL_MAX_BYTES * 4);
		const startPos = Math.max(0, stat.size - maxRead);
		const buffer = Buffer.alloc(maxRead);
		const { bytesRead } = await handle.read(buffer, 0, maxRead, startPos);
		const rawText = buffer.subarray(0, bytesRead).toString("utf8");
		const lines = rawText.split(/\r?\n/).filter((line) => line.trim().length > 0);
		if (startPos > 0 && lines.length > 0) lines.shift();
		const truncated = startPos > 0 || lines.length > clampedLines;
		const entries: SubagentTranscriptEntry[] = [];
		let firstUserTask: string | undefined;
		let finalOutput: string | undefined;

		for (const line of lines.slice(-clampedLines)) {
			try {
				const rec = JSON.parse(line) as Record<string, unknown>;
				const msg = asRecord(rec.message) ?? rec;
				const roleRaw = msg.role ?? rec.type;
				const ts = typeof rec.timestamp === "string" ? rec.timestamp : undefined;

				if (roleRaw === "user") {
					const text = scrubEmbeddedHostPaths(extractTextFromContent(msg.content).trim());
					if (!text) continue;
					if (!firstUserTask && !truncated) {
						firstUserTask = text.slice(0, 2_000);
						continue;
					}
					entries.push({ role: "user", text: text.slice(0, 2_000), ...(ts ? { timestamp: ts } : {}) });
				} else if (roleRaw === "assistant") {
					const blocks = Array.isArray(msg.content) ? msg.content : [];
					for (const rawBlock of blocks) {
						const block = asRecord(rawBlock);
						if (!block) continue;
						if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
							const cleaned = scrubEmbeddedHostPaths(block.text.trim()).slice(0, 6_000);
							entries.push({ role: "assistant", text: cleaned, ...(ts ? { timestamp: ts } : {}) });
							finalOutput = cleaned;
						} else if (block.type === "toolCall") {
							const toolName = typeof block.name === "string" ? block.name : "tool";
							const summary = summarizeToolArgs(block.arguments);
							entries.push({
								role: "tool",
								toolName,
								text: summary,
								...(ts ? { timestamp: ts } : {}),
							});
						}
					}
					if (typeof msg.content === "string" && msg.content.trim()) {
						const cleaned = scrubEmbeddedHostPaths(msg.content.trim()).slice(0, 6_000);
						entries.push({ role: "assistant", text: cleaned, ...(ts ? { timestamp: ts } : {}) });
						finalOutput = cleaned;
					}
				} else if (roleRaw === "toolResult" || roleRaw === "tool") {
					const resultText = scrubEmbeddedHostPaths(extractTextFromContent(msg.content).trim()).slice(0, 1_500);
					if (!resultText) continue;
					entries.push({
						role: "tool",
						toolName: typeof msg.toolName === "string" ? msg.toolName : "result",
						text: resultText,
						...(ts ? { timestamp: ts } : {}),
					});
				}
			} catch {
				// Skip malformed tail lines.
			}
		}
		return {
			entries,
			...(firstUserTask ? { task: firstUserTask } : {}),
			...(finalOutput ? { finalOutput } : {}),
			truncated,
		};
	} catch {
		return null;
	} finally {
		await handle?.close().catch(() => {});
	}
}

export class SubagentHostBridge {
	private bus: SubagentEventBus | null = null;
	private unsubscribers: Array<() => void> = [];
	private pending = new Map<string, { timer: ReturnType<typeof setTimeout>; unsub: () => void; resolve: (r: SubagentRpcResult) => void }>();
	private ready = false;
	private readonly opts: SubagentHostBridgeOptions;

	constructor(opts: SubagentHostBridgeOptions) {
		this.opts = opts;
	}

	isAttached(): boolean { return this.bus !== null; }
	isRpcReady(): boolean { return this.ready; }

	attach(events: SubagentEventBus): void {
		this.detach();
		this.bus = events;
		this.ready = true;
		for (const { channel, kind } of SUBSCRIBED_EVENTS) {
			const unsub = events.on(channel, (raw) => {
				if (kind === "rpc_ready") this.ready = true;
				const sessionId = this.opts.getSessionId();
				if (!sessionId) return;
				this.opts.onEvent(sessionId, kind, toEventHint(raw));
			});
			this.unsubscribers.push(unsub);
		}
	}

	detach(): void {
		for (const unsub of this.unsubscribers) {
			try { unsub(); } catch { /* ignore */ }
		}
		this.unsubscribers = [];
		for (const [id, entry] of this.pending) {
			clearTimeout(entry.timer);
			try { entry.unsub(); } catch { /* ignore */ }
			this.pending.delete(id);
			entry.resolve({ ok: false, error: { code: "bridge_detached", message: "Subagent bridge detached" } });
		}
		this.bus = null;
		this.ready = false;
	}

	private async resolveMissingRunFallback(params: Record<string, unknown>): Promise<Record<string, unknown>> {
		const runId = typeof params.id === "string" ? params.id : "";
		const index = typeof params.index === "number" && Number.isInteger(params.index) && params.index >= 0
			? params.index
			: 0;
		const lines = typeof params.lines === "number" ? params.lines : 120;
		const persisted = await readPersistedForegroundRun(
			runId,
			index,
			this.opts.getSessionId(),
			this.opts.getAllowedSessionRoots?.() ?? [],
			lines,
		);
		if (persisted) return persisted;
		return {
			runId,
			state: "stopped",
			notFound: true,
			error: "Run not found or no longer active.",
			text: "",
			details: {
				state: "stopped",
				notFound: true,
			},
		};
	}

	private async enrichTargetedStatusReply(raw: unknown, params: Record<string, unknown> | undefined): Promise<unknown> {
		const rec = asRecord(raw);
		if (!rec || typeof params?.id !== "string") return raw;
		const details = asRecord(rec.details) ?? {};
		const rawText = typeof rec.text === "string" ? rec.text : "";
		// `pi-subagents` may report missing/foreground runs as `"No run matches"`
		// even when the child's `session.jsonl` persists on disk under the session.
		if (NOT_FOUND_STATUS_RE.test(rawText)) {
			return this.resolveMissingRunFallback(params);
		}
		const meta = parseSubagentStatusText(rawText);
		const candidateSessionFile = typeof details.sessionFile === "string"
			? details.sessionFile
			: meta.sessionFile;
		const allowedRoots = this.opts.getAllowedSessionRoots?.() ?? [];
		const lines = typeof params.lines === "number" ? params.lines : 120;
		const parsedTranscript = candidateSessionFile && allowedRoots.length > 0
			? await readSubagentSessionTranscript(candidateSessionFile, allowedRoots, lines)
			: null;
		const isFork = meta.context === "fork";
		const resolvedModel = meta.model
			? (() => {
				const slash = meta.model.indexOf("/");
				return slash > 0
					? { provider: meta.model.slice(0, slash), model: meta.model.slice(slash + 1) }
					: { model: meta.model };
			})()
			: undefined;

		// Replace raw CLI artifact dump (which contains absolute /var/folders paths)
		// with structured session metadata + sanitized transcript entries.
		return {
			runId: params.id,
			...(meta.state ? { state: meta.state } : {}),
			...(meta.mode ? { mode: meta.mode } : {}),
			...(meta.context ? { context: meta.context } : {}),
			...(meta.agent ? { agent: meta.agent } : {}),
			...(meta.label ? { label: meta.label } : {}),
			...(meta.model ? { model: meta.model } : {}),
			...(resolvedModel ? { resolvedModel } : {}),
			...(meta.thinking ? { thinking: meta.thinking } : {}),
			...(meta.turns !== undefined ? { turns: meta.turns } : {}),
			...(meta.toolCount !== undefined ? { toolCount: meta.toolCount } : {}),
			...(meta.tokensText ? { tokensText: meta.tokensText } : {}),
			...(!isFork && parsedTranscript?.task ? { task: parsedTranscript.task } : {}),
			...(parsedTranscript?.finalOutput ? { finalOutput: parsedTranscript.finalOutput } : {}),
			...(parsedTranscript?.entries ? { entries: parsedTranscript.entries } : {}),
			...(parsedTranscript?.truncated ? { truncated: true } : {}),
			details: {
				...details,
				...(meta.state ? { state: meta.state } : {}),
				...(meta.mode ? { mode: meta.mode } : {}),
				...(meta.agent ? { agent: meta.agent } : {}),
				...(meta.label ? { label: meta.label } : {}),
				...(meta.turns !== undefined ? { turns: meta.turns } : {}),
				...(meta.toolCount !== undefined ? { toolCount: meta.toolCount } : {}),
			},
			// Keep only a scrubbed tail fallback when no structured transcript exists.
			text: parsedTranscript
				? ""
				: scrubEmbeddedHostPaths(
					rawText
						.split(/\r?\n/)
						.filter((line) => !STATUS_NOISE_LINE_RE.test(line))
						.join("\n")
						.trim(),
				),
		};
	}

	/**
	 * Request stop for all active top-level async subagent runs in the current
	 * session. Never throws so main turn abort always completes promptly.
	 */
	stopActiveRuns(timeoutMs = CASCADE_STOP_TIMEOUT_MS): Promise<number> {
		if (!this.bus || !this.ready) return Promise.resolve(0);
		return stopActiveSubagentRuns((method, params, t) => this.callRpc(method, params, t), timeoutMs);
	}

	callRpc(
		method: SubagentRpcMethod,
		params: Record<string, unknown> | undefined,
		timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
	): Promise<SubagentRpcResult> {
		if (!ALLOWED_RPC_METHODS.has(method)) {
			return Promise.resolve({
				ok: false,
				error: { code: "method_not_allowed", message: `Subagent RPC method '${method}' is not permitted` },
			});
		}
		const bus = this.bus;
		if (!bus) {
			return Promise.resolve({
				ok: false,
				error: { code: "subagents_disabled", message: "pi-subagents is not active in this worker" },
			});
		}
		const requestId = randomUUID();
		const replyChannel = `${RPC_REPLY_PREFIX}${requestId}`;
		return new Promise<SubagentRpcResult>((resolve) => {
			let settled = false;
			const finish = (result: SubagentRpcResult) => {
				if (settled) return;
				settled = true;
				const entry = this.pending.get(requestId);
				if (entry) {
					clearTimeout(entry.timer);
					try { entry.unsub(); } catch { /* ignore */ }
					this.pending.delete(requestId);
				}
				resolve(result);
			};

			const unsub = bus.on(replyChannel, (raw) => {
				const reply = asRecord(raw);
				if (!reply || reply.requestId !== requestId) return;
				if (reply.success === true) {
					const finalize = (payload: unknown) => {
						const { data, truncated } = capSubagentPayload(payload);
						const wrapped = truncated && asRecord(data) ? { ...asRecord(data), truncated: true } : data;
						finish({ ok: true, data: wrapped });
					};
					if (method === "status" && typeof params?.id === "string") {
						void this.enrichTargetedStatusReply(reply.data, params)
							.then(finalize)
							.catch(() => finalize(reply.data));
					} else {
						finalize(reply.data);
					}
					return;
				}
				const rawErr = asRecord(reply.error);
				const errorMessage = typeof rawErr?.message === "string"
					? scrubEmbeddedHostPaths(rawErr.message)
					: "Subagent RPC request failed";
				// `executeChecked` converts `inspectSubagentStatus`'s `isError: true`
				// into `reply.success === false`, so recover persisted foreground
				// transcripts and normalize missing runs on the error path too.
				if (method === "status" && typeof params?.id === "string" && NOT_FOUND_STATUS_RE.test(errorMessage)) {
					void this.resolveMissingRunFallback(params)
						.then((payload) => {
							const { data, truncated } = capSubagentPayload(payload);
							const wrapped = truncated && asRecord(data) ? { ...asRecord(data), truncated: true } : data;
							finish({ ok: true, data: wrapped });
						})
						.catch(() => {
							finish({
								ok: true,
								data: {
									runId: params.id,
									state: "stopped",
									notFound: true,
									error: "Run not found or no longer active.",
									text: "",
									details: { state: "stopped", notFound: true },
								},
							});
						});
					return;
				}
				const error: SubagentRpcError = {
					code: typeof rawErr?.code === "string" ? rawErr.code : "rpc_error",
					message: errorMessage,
				};
				finish({ ok: false, error });
			});

			const timer = setTimeout(() => {
				finish({ ok: false, error: { code: "timeout", message: `Subagent RPC '${method}' timed out` } });
			}, timeoutMs);
			timer.unref?.();

			this.pending.set(requestId, { timer, unsub, resolve: finish });
			try {
				bus.emit(RPC_REQUEST_EVENT, {
					version: 1,
					requestId,
					method,
					...(params ? { params } : {}),
				});
			} catch (err) {
				logger.warn({ err, method }, "subagent RPC emit failed");
				finish({
					ok: false,
					error: { code: "emit_failed", message: err instanceof Error ? err.message : String(err) },
				});
			}
		});
	}
}
