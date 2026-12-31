import type { Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { writeRunFileAsync } from "../terminal/run-file.js";
import type { TerminalSessionManager } from "../terminal/terminal-session-manager.js";
import type { ClientTerminalEvent, ServerTerminalEvent } from "../shared/terminal-types.js";
import { validateApiToken, validateHttpRequestSecurity } from "./http-security.js";

const OUTPUT_COALESCE_MS = 16;
const OUTPUT_FLUSH_BYTES = 32 * 1024;
const WS_BACKPRESSURE_HIGH_WATER = 256 * 1024;
const WS_BACKPRESSURE_LOW_WATER = 64 * 1024;
const BACKPRESSURE_POLL_MS = 25;

function rejectUpgrade(socket: Duplex, statusCode: number, statusText: string, message = statusText): void {
	if (socket.destroyed) return;
	const body = JSON.stringify({ error: message });
	socket.end(
		`HTTP/1.1 ${statusCode} ${statusText}\r\n` +
		`Content-Type: application/json; charset=utf-8\r\n` +
		`Content-Length: ${Buffer.byteLength(body)}\r\n` +
		`Connection: close\r\n` +
		`\r\n` +
		body,
	);
}

function sendTerminal(ws: WebSocket, event: ServerTerminalEvent): void {
	if (ws.readyState === ws.OPEN) {
		ws.send(JSON.stringify(event));
	}
}

interface TerminalWsClient {
	emitOutput: (cleaned: string) => void;
	flushPendingOutput: () => void;
	sendEvent: (event: ServerTerminalEvent) => void;
	close: () => void;
}

interface TerminalWsHub {
	clients: Set<TerminalWsClient>;
	pausedClients: Set<TerminalWsClient>;
	offData: () => void;
	offExit: () => void;
}

// Single PTY consumer per live TerminalSession so multiple attached WebSockets
// share one sentinel scanner / RunRecord writer and ref-counted backpressure.
const terminalWsHubs = new WeakMap<object, TerminalWsHub>();

function getOrCreateTerminalWsHub(
	ts: NonNullable<ReturnType<TerminalSessionManager["get"]>>,
	terminalManager: TerminalSessionManager,
): TerminalWsHub {
	const existing = terminalWsHubs.get(ts);
	if (existing) return existing;

	const hub: TerminalWsHub = {
		clients: new Set(),
		pausedClients: new Set(),
		offData: () => {},
		offExit: () => {},
	};
	hub.offData = ts.pty.onData((chunk: string) => {
		terminalManager.touch(ts);
		const { cleaned, finishedRun } = terminalManager.processOutput(ts, chunk);
		if (cleaned) {
			terminalManager.recordOutput(ts, cleaned);
			for (const client of [...hub.clients]) {
				client.emitOutput(cleaned);
			}
		}
		if (finishedRun) {
			for (const client of [...hub.clients]) {
				client.flushPendingOutput();
			}
			const run = terminalManager.finishActiveRun(ts, finishedRun.exitCode);
			for (const client of [...hub.clients]) {
				client.sendEvent({ type: "exit", code: finishedRun.exitCode, runId: run?.id });
			}
		}
	});
	hub.offExit = ts.pty.onExit(({ exitCode, signal }) => {
		const clients = [...hub.clients];
		for (const client of clients) {
			client.flushPendingOutput();
		}
		const sig = signal ? String(signal) : undefined;
		const run = terminalManager.finishActiveRun(ts, exitCode, sig);
		for (const client of clients) {
			client.sendEvent({ type: "exit", code: exitCode, signal: sig, runId: run?.id });
			client.close();
		}
	});
	terminalWsHubs.set(ts, hub);
	return hub;
}

/**
 * Bind a live WebSocket connection to an active PTY terminal session and tear
 * down listeners cleanly on close.
 */
export function bindTerminalWs(
	ws: WebSocket,
	terminalManager: TerminalSessionManager,
	terminalId: string,
): void {
	const ts = terminalManager.get(terminalId);
	if (!ts) {
		sendTerminal(ws, { type: "error", message: "Terminal not found" });
		ws.close();
		return;
	}

	const hub = getOrCreateTerminalWsHub(ts, terminalManager);
	sendTerminal(ws, { type: "ready", sessionId: ts.sessionId, cwd: ts.cwd, workspaceId: ts.workspaceId });
	terminalManager.attachClient(ts);

	// Leading-edge + 16ms coalescing with ref-counted WS high-watermark PTY backpressure:
	// first keystroke echoes with 0ms delay, while output bursts coalesce into
	// bounded frames and pause the PTY while any attached WS exceeds 256 KiB.
	let pendingOutput = "";
	let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
	let ptyPaused = false;
	let drainTimer: ReturnType<typeof setInterval> | null = null;

	const setClientPaused = (paused: boolean) => {
		if (paused) {
			if (ptyPaused) return;
			ptyPaused = true;
			const wasEmpty = hub.pausedClients.size === 0;
			hub.pausedClients.add(client);
			if (wasEmpty) ts.pty.pause?.();
			return;
		}
		if (!ptyPaused) return;
		ptyPaused = false;
		if (hub.pausedClients.delete(client) && hub.pausedClients.size === 0) {
			ts.pty.resume?.();
		}
	};

	const checkBackpressure = () => {
		const buffered = typeof ws.bufferedAmount === "number" ? ws.bufferedAmount : 0;
		if (!ptyPaused && buffered >= WS_BACKPRESSURE_HIGH_WATER) {
			setClientPaused(true);
			if (!drainTimer) {
				drainTimer = setInterval(() => {
					const current = typeof ws.bufferedAmount === "number" ? ws.bufferedAmount : 0;
					if (ws.readyState !== ws.OPEN || current <= WS_BACKPRESSURE_LOW_WATER) {
						if (drainTimer) {
							clearInterval(drainTimer);
							drainTimer = null;
						}
						setClientPaused(false);
						flushPendingOutput();
					}
				}, BACKPRESSURE_POLL_MS);
				drainTimer.unref?.();
			}
		}
	};

	const flushPendingOutput = () => {
		if (coalesceTimer) {
			clearTimeout(coalesceTimer);
			coalesceTimer = null;
		}
		if (!pendingOutput) return;
		const chunk = pendingOutput;
		pendingOutput = "";
		sendTerminal(ws, { type: "output", data: chunk });
		checkBackpressure();
	};

	const MAX_PENDING_OUTPUT_BYTES = 2 * 1024 * 1024;
	const emitOutput = (cleaned: string) => {
		if (!coalesceTimer && !ptyPaused && !pendingOutput) {
			sendTerminal(ws, { type: "output", data: cleaned });
			checkBackpressure();
			coalesceTimer = setTimeout(() => {
				coalesceTimer = null;
				if (pendingOutput && !ptyPaused) flushPendingOutput();
			}, OUTPUT_COALESCE_MS);
			coalesceTimer.unref?.();
			return;
		}
		pendingOutput += cleaned;
		if (pendingOutput.length > MAX_PENDING_OUTPUT_BYTES) {
			const marker = "\r\n[terminal output truncated due to slow client]\r\n";
			const keep = Math.max(0, MAX_PENDING_OUTPUT_BYTES - marker.length);
			pendingOutput = marker + pendingOutput.slice(-keep);
		}
		if (!ptyPaused && pendingOutput.length >= OUTPUT_FLUSH_BYTES) {
			flushPendingOutput();
			return;
		}
		if (!coalesceTimer && !ptyPaused) {
			coalesceTimer = setTimeout(() => {
				coalesceTimer = null;
				if (pendingOutput && !ptyPaused) flushPendingOutput();
			}, OUTPUT_COALESCE_MS);
			coalesceTimer.unref?.();
		}
	};

	const client: TerminalWsClient = {
		emitOutput,
		flushPendingOutput,
		sendEvent: (event) => sendTerminal(ws, event),
		close: () => ws.close(),
	};
	hub.clients.add(client);

	ws.on("message", (raw) => {
		let event: ClientTerminalEvent;
		try {
			event = JSON.parse(raw.toString()) as ClientTerminalEvent;
		} catch {
			sendTerminal(ws, { type: "error", message: "Invalid JSON" });
			return;
		}
		switch (event.type) {
			case "input":
				if (typeof event.data === "string") {
					terminalManager.touch(ts);
					ts.pty.write(event.data);
				}
				break;
			case "resize":
				if (
					Number.isInteger(event.cols) && Number.isInteger(event.rows)
					&& event.cols >= 1 && event.cols <= 500
					&& event.rows >= 1 && event.rows <= 200
				) {
					terminalManager.touch(ts);
					ts.pty.resize(event.cols, event.rows);
				}
				break;
			case "run": {
				if (typeof event.command !== "string" || !event.command.trim()) break;
				if (event.command.length > 4096) {
					sendTerminal(ws, { type: "error", message: "Command too long" });
					break;
				}
				const runCommand = event.command;
				const sourceFile = event.sourceFile;
				const content = event.content;
				void (async () => {
					// Long sources travel as file content instead of an inlined command
					// so they bypass the 4096-char limit and land in the terminal's cwd.
					if (typeof content === "string" && content && sourceFile) {
						try {
							await writeRunFileAsync(ts.cwd, sourceFile, content);
						} catch (err) {
							sendTerminal(ws, { type: "error", message: err instanceof Error ? err.message : "Failed to write run file" });
							return;
						}
					}
					if (cleanedUp || ws.readyState !== ws.OPEN) return;
					const record = terminalManager.startRun(ts, runCommand, sourceFile);
					for (const peer of [...hub.clients]) {
						peer.sendEvent({ type: "run_started", runId: record.id, command: runCommand });
					}
				})();
				break;
			}
			case "close":
				ws.close();
				break;
		}
	});

	let alive = true;
	const onPong = () => {
		alive = true;
	};
	ws.on("pong", onPong);
	const heartbeat = setInterval(() => {
		if (!alive) {
			try {
				if (typeof ws.terminate === "function") ws.terminate();
				else ws.close();
			} catch {
				// Socket already closed.
			}
			cleanup();
			return;
		}
		alive = false;
		if (ws.readyState === ws.OPEN && typeof ws.ping === "function") {
			try {
				ws.ping();
			} catch {
				cleanup();
			}
		}
	}, 30_000);
	heartbeat.unref?.();

	let cleanedUp = false;
	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		clearInterval(heartbeat);
		if (coalesceTimer) {
			clearTimeout(coalesceTimer);
			coalesceTimer = null;
		}
		if (drainTimer) {
			clearInterval(drainTimer);
			drainTimer = null;
		}
		setClientPaused(false);
		pendingOutput = "";
		ws.removeListener?.("pong", onPong);
		hub.clients.delete(client);
		if (hub.clients.size === 0) {
			if (terminalWsHubs.get(ts) === hub) {
				terminalWsHubs.delete(ts);
			}
			hub.offData();
			hub.offExit();
			terminalManager.finishActiveRun(ts, null);
		}
		terminalManager.detachClient(ts);
	};
	ws.on("close", cleanup);
	ws.on("error", cleanup);
}

export interface AttachTerminalWebSocketOptions {
	/** When true, reject upgrades whose Host header is not a loopback hostname. */
	loopbackOnly?: boolean;
	/** Optional shared API token enforced on WS upgrade when set. */
	apiToken?: string;
}

const MAX_TERMINAL_WS_PAYLOAD_BYTES = 2 * 1024 * 1024;

/**
 * Attach `/api/terminal/sessions/:id/ws` WebSocket upgrade handling to an HTTP
 * server. Validates Origin/Host before upgrading and responds with real HTTP
 * status lines when rejecting upgrades.
 */
export function attachTerminalWebSocket(
	server: HttpServer,
	getTerminalManager: () => TerminalSessionManager | null,
	options: AttachTerminalWebSocketOptions = {},
): { wss: WebSocketServer } {
	const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_TERMINAL_WS_PAYLOAD_BYTES });
	const loopbackOnly = options.loopbackOnly ?? false;
	const apiToken = options.apiToken;
	server.on("upgrade", (req, socket, head) => {
		socket.on("error", () => {});
		const securityCheck = validateHttpRequestSecurity(req, { loopbackOnly });
		if (!securityCheck.ok) {
			const statusCode = securityCheck.statusCode ?? 403;
			rejectUpgrade(socket, statusCode, statusCode === 400 ? "Bad Request" : "Forbidden", securityCheck.error);
			return;
		}
		const authCheck = validateApiToken(req, apiToken);
		if (!authCheck.ok) {
			rejectUpgrade(socket, 401, "Unauthorized", authCheck.error);
			return;
		}
		const terminalManager = getTerminalManager();
		if (!terminalManager) {
			rejectUpgrade(socket, 503, "Service Unavailable", "Terminal service unavailable");
			return;
		}
		const url = req.url ?? "";
		const m = /^\/api\/terminal\/sessions\/([^/?]+)\/ws$/.exec(url.split("?")[0]);
		if (!m) {
			rejectUpgrade(socket, 404, "Not Found", "Not found");
			return;
		}
		let terminalId: string;
		try {
			terminalId = decodeURIComponent(m[1]);
		} catch {
			rejectUpgrade(socket, 400, "Bad Request", "Malformed URL encoding");
			return;
		}
		if (!terminalManager.get(terminalId)) {
			rejectUpgrade(socket, 404, "Not Found", "Terminal not found");
			return;
		}
		wss.handleUpgrade(req, socket, head, (ws) => {
			bindTerminalWs(ws, terminalManager, terminalId);
		});
	});
	return { wss };
}
