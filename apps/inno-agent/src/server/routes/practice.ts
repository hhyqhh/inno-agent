import { access, mkdir } from "node:fs/promises";
import { honoJson, type HttpApp, parseHonoValidatedBody } from "../hono-helpers.js";
import { ArchiveRunRequestSchema, CreateTerminalSessionSchema } from "../route-schemas.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { dirname, extname } from "node:path";
import { wikiPathJoin } from "../../memory/l2/wiki-paths.js";
import { logger } from "../../logger.js";
import { getL2Memory } from "../../memory/l2/l2-memory.js";
import { rebuildIndex, serializeFrontmatter } from "../../memory/l2/wiki-maintainer.js";
import { writeTextAsync } from "../../storage/file-store.js";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TerminalSessionManager } from "../../terminal/terminal-session-manager.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";

/**
 * Practice-lab dependencies owned by server.ts. `terminalManager` and
 * `runRecordStore` are initialized during bootstrap and shared with the
 * WebSocket terminal handler, so they are injected rather than imported.
 */
export interface PracticeRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	l2DataDir: string;
	terminalManager: TerminalSessionManager;
	runRecordStore: RunRecordStore;
}

export function registerPracticeRoutes(app: HttpApp, ctx: PracticeRouteContext) {
	const { l2DataDir } = ctx;

	// --- Terminal sessions ---
	app.post("/api/terminal/sessions", async (c) => {
		const body = await parseHonoValidatedBody(c, CreateTerminalSessionSchema);
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) return honoJson(c, 400, { error: "Missing sessionId" });
		const requestedWs = typeof body.workspaceId === "string" && body.workspaceId.trim()
			? body.workspaceId.trim()
			: await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
		const clientTabId = typeof body.clientTabId === "string" && body.clientTabId.trim()
			? body.clientTabId.trim()
			: undefined;
		const cols = typeof body.cols === "number" ? body.cols : 100;
		const rows = typeof body.rows === "number" ? body.rows : 24;
		if (!Number.isInteger(cols) || cols < 1 || cols > 500 || !Number.isInteger(rows) || rows < 1 || rows > 200) {
			return honoJson(c, 400, { error: "Invalid terminal dimensions" });
		}
		try {
			const ts = await ctx.terminalManager.createAsync({ sessionId, workspaceId: requestedWs, clientTabId, cols, rows });
			return honoJson(c, 201, { id: ts.id, sessionId: ts.sessionId, workspaceId: ts.workspaceId, cwd: ts.cwd, status: "ready" });
		} catch (err) {
			logger.error({ err }, "failed to create terminal session");
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Failed to create terminal" });
		}
	});

	app.post("/api/terminal/sessions/:id/close", async (c) => {
		ctx.terminalManager.close(c.req.param("id"));
		return honoJson(c, 200, { closed: true });
	});

	// --- Runs ---
	app.get("/api/runs", async (c) => {
		const sessionId = c.req.query("sessionId") ?? "";
		const limit = Math.min(Number.parseInt(c.req.query("limit") ?? "20", 10) || 20, 100);
		if (!sessionId) return honoJson(c, 400, { error: "Missing sessionId" });
		return honoJson(c, 200, await ctx.runRecordStore.listForSession(sessionId, limit));
	});

	app.get("/api/runs/:id", async (c) => {
		const record = await ctx.runRecordStore.get(c.req.param("id"));
		if (!record) return honoJson(c, 404, { error: "Run not found" });
		const lines = Math.min(Number.parseInt(c.req.query("lines") ?? "200", 10) || 200, 2000);
		const tail = await ctx.runRecordStore.getOutputTail(record, lines);
		return honoJson(c, 200, { ...record, outputTail: tail });
	});

	app.post("/api/runs/:id/archive", async (c) => {
		const record = await ctx.runRecordStore.get(c.req.param("id"));
		if (!record) return honoJson(c, 404, { error: "Run not found" });
		const body = await parseHonoValidatedBody(c, ArchiveRunRequestSchema);
		const title = typeof body.title === "string" && body.title.trim()
			? body.title.trim()
			: `Run: ${record.command.slice(0, 40)}`;
		const note = typeof body.note === "string" ? body.note.trim() : "";
		const outputTail = await ctx.runRecordStore.getOutputTail(record, 500);
		const ws = await ctx.workspaceRegistry.getWorkspaceAsync(record.workspaceId);

		const now = new Date().toISOString();
		const wikiRelPath = wikiPathJoin("wiki", "analysis", `run-${record.id}.md`);
		const fullPath = await resolveContainedPathAsync(l2DataDir, wikiRelPath);
		if (!fullPath) return honoJson(c, 403, { error: "Invalid archive path" });
		let alreadyExists = false;
		try {
			await access(fullPath);
			alreadyExists = true;
		} catch {
			alreadyExists = false;
		}
		if (alreadyExists) {
			return honoJson(c, 409, { error: "Run already archived", path: wikiRelPath });
		}
		await mkdir(dirname(fullPath), { recursive: true });

		const tags = ["run", "code-execution"];
		if (ws) tags.push(`workspace:${ws.name}`);
		if (record.sourceFile) {
			const ext = extname(record.sourceFile).slice(1);
			if (ext) tags.push(`lang:${ext}`);
		}
		const exitCodeText = record.exitCode === null || record.exitCode === undefined
			? "(unknown)"
			: String(record.exitCode);
		const exitStatus = record.exitCode === 0 ? "成功" : record.exitCode !== null && record.exitCode !== undefined ? "失败" : "未完成";

		const frontmatter = serializeFrontmatter({
			title,
			created: record.startedAt,
			updated: now,
			type: "analysis",
			tags,
			sources: record.sourceFile ? [record.sourceFile] : [],
			source_ids: [],
			status: "draft",
			confidence: "high",
		});

		const bodyLines = [
			`# ${title}`,
			"",
			"## 元信息",
			`- 命令: \`${record.command}\``,
			`- 工作区: ${ws?.name ?? record.workspaceId} (\`${record.cwd}\`)`,
			record.sourceFile ? `- 源文件: \`${record.sourceFile}\`` : "",
			`- 开始: ${record.startedAt}`,
			record.endedAt ? `- 结束: ${record.endedAt}` : "",
			`- 退出码: ${exitCodeText} (${exitStatus})`,
			record.signal ? `- 信号: ${record.signal}` : "",
			`- run id: ${record.id}`,
			"",
			"## 输出",
			"```",
			outputTail || "(无输出)",
			"```",
		].filter(Boolean);
		if (note) {
			bodyLines.push("", "## 备注", note);
		}

		const content = `${frontmatter}\n\n${bodyLines.join("\n")}\n`;
		await writeTextAsync(fullPath, content);
		try {
			await getL2Memory(l2DataDir).indexPageByPath(wikiRelPath);
		} catch (err) {
			logger.warn({ err, path: wikiRelPath }, "failed to index archived run page in L2");
		}
		try {
			await rebuildIndex(l2DataDir);
		} catch (err) {
			logger.warn({ err, path: wikiRelPath }, "failed to rebuild wiki index after run archive");
		}
		return honoJson(c, 201, { path: wikiRelPath, title, runId: record.id });
	});
}
