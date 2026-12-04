import type { Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { writeRunFile } from "../terminal/run-file.js";
import type { TerminalSessionManager } from "../terminal/terminal-session-manager.js";
import type { ClientTerminalEvent, ServerTerminalEvent } from "../terminal/terminal-types.js";
import { validateHttpRequestSecurity } from "./http-security.js";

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

	sendTerminal(ws, { type: "ready", sessionId: ts.sessionId, cwd: ts.cwd, workspaceId: ts.workspaceId });

	const offData = ts.pty.onData((chunk: string) => {
		const { cleaned, finishedRun } = terminalManager.processOutput(ts, chunk);
		if (cleaned) {
			terminalManager.recordOutput(ts, cleaned);
			sendTerminal(ws, { type: "output", data: cleaned });
		}
		if (finishedRun) {
			const run = terminalManager.finishActiveRun(ts, finishedRun.exitCode);
			sendTerminal(ws, { type: "exit", code: finishedRun.exitCode, runId: run?.id });
		}
	});
	const offExit = ts.pty.onExit(({ exitCode, signal }) => {
		const run = terminalManager.finishActiveRun(ts, exitCode, signal ? String(signal) : undefined);
		sendTerminal(ws, { type: "exit", code: exitCode, signal: signal ? String(signal) : undefined, runId: run?.id });
		ws.close();
	});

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
				if (typeof event.data === "string") ts.pty.write(event.data);
				break;
			case "resize":
				if (typeof event.cols === "number" && typeof event.rows === "number") {
					ts.pty.resize(event.cols, event.rows);
				}
				break;
			case "run": {
				if (typeof event.command !== "string" || !event.command.trim()) break;
				if (event.command.length > 4096) {
					sendTerminal(ws, { type: "error", message: "Command too long" });
					break;
				}
				// Long sources travel as file content instead of an inlined command
				// so they bypass the 4096-char limit and land in the terminal's cwd.
				if (typeof event.content === "string" && event.content && event.sourceFile) {
					try {
						writeRunFile(ts.cwd, event.sourceFile, event.content);
					} catch (err) {
						sendTerminal(ws, { type: "error", message: err instanceof Error ? err.message : "Failed to write run file" });
						break;
					}
				}
				const record = terminalManager.startRun(ts, event.command, event.sourceFile);
				sendTerminal(ws, { type: "run_started", runId: record.id, command: event.command });
				break;
			}
			case "close":
				ws.close();
				break;
		}
	});

	let cleanedUp = false;
	const cleanup = () => {
		if (cleanedUp) return;
		cleanedUp = true;
		offData();
		offExit();
		terminalManager.finishActiveRun(ts, null);
	};
	ws.on("close", cleanup);
	ws.on("error", cleanup);
}

export interface AttachTerminalWebSocketOptions {
	/** When true, reject upgrades whose Host header is not a loopback hostname. */
	loopbackOnly?: boolean;
}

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
	const wss = new WebSocketServer({ noServer: true });
	const loopbackOnly = options.loopbackOnly ?? false;
	server.on("upgrade", (req, socket, head) => {
		const securityCheck = validateHttpRequestSecurity(req, { loopbackOnly });
		if (!securityCheck.ok) {
			const statusCode = securityCheck.statusCode ?? 403;
			rejectUpgrade(socket, statusCode, statusCode === 400 ? "Bad Request" : "Forbidden", securityCheck.error);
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
