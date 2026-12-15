import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { logger } from "../../logger.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TerminalSessionManager } from "../../terminal/terminal-session-manager.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { json, matchRoute, readBody } from "../http-helpers.js";

/**
 * Terminal & code-run dependencies owned by server-app.ts. `terminalManager`
 * and `runRecordStore` are initialized during bootstrap and shared with the
 * WebSocket terminal handler.
 */
export interface PracticeRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	terminalManager: TerminalSessionManager;
	runRecordStore: RunRecordStore;
}

/**
 * /api/terminal/sessions* and /api/runs* route domain (the PTY WebSocket
 * upgrade stays in server-app.ts). Returns true when the request was handled.
 */
export async function handlePracticeRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: PracticeRouteContext,
): Promise<boolean> {
	const { workspaceRegistry, terminalManager, runRecordStore } = ctx;

	// --- Terminal sessions ---
	if (method === "POST" && url === "/api/terminal/sessions") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) { json(res, 400, { error: "Missing sessionId" }); return true; }
		const requestedWs = typeof body.workspaceId === "string" && body.workspaceId.trim()
			? body.workspaceId.trim()
			: workspaceRegistry.getSessionWorkspaceId(sessionId);
		const clientTabId = typeof body.clientTabId === "string" && body.clientTabId.trim()
			? body.clientTabId.trim()
			: undefined;
		const cols = typeof body.cols === "number" ? body.cols : 100;
		const rows = typeof body.rows === "number" ? body.rows : 24;
		try {
			const ts = terminalManager.create({ sessionId, workspaceId: requestedWs, clientTabId, cols, rows });
			json(res, 201, { id: ts.id, sessionId: ts.sessionId, workspaceId: ts.workspaceId, cwd: ts.cwd, status: "ready" });
		} catch (err) {
			logger.error({ err }, "failed to create terminal session");
			json(res, 400, { error: err instanceof Error ? err.message : "Failed to create terminal" });
		}
		return true;
	}

	const terminalCloseMatch = matchRoute("POST", method, url, "/api/terminal/sessions/:id/close");
	if (terminalCloseMatch) {
		terminalManager.close(decodeURIComponent(terminalCloseMatch.id));
		json(res, 200, { closed: true });
		return true;
	}

	// --- Runs ---
	if (method === "GET" && url.startsWith("/api/runs?")) {
		const params = new URL(url, "http://localhost").searchParams;
		const sessionId = params.get("sessionId") ?? "";
		const limit = Math.min(Number.parseInt(params.get("limit") ?? "20", 10) || 20, 100);
		if (!sessionId) { json(res, 400, { error: "Missing sessionId" }); return true; }
		json(res, 200, runRecordStore.listForSession(sessionId, limit));
		return true;
	}

	const runDetailMatch = matchRoute("GET", method, url.split("?")[0], "/api/runs/:id");
	if (runDetailMatch) {
		const record = runRecordStore.get(decodeURIComponent(runDetailMatch.id));
		if (!record) { json(res, 404, { error: "Run not found" }); return true; }
		const params = new URL(url, "http://localhost").searchParams;
		const lines = Math.min(Number.parseInt(params.get("lines") ?? "200", 10) || 200, 2000);
		const tail = runRecordStore.getOutputTail(record, lines);
		json(res, 200, { ...record, outputTail: tail });
		return true;
	}

	return false;
}
