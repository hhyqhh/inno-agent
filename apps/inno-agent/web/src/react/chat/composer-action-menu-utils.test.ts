import { describe, expect, it } from "vitest";
import {
	buildContextMentionEntries,
	buildMcpMentionEntries,
	buildPlusMenuEntries,
	buildSkillMentionEntries,
	detectInlineTrigger,
	replaceTextRange,
	selectWorkspaceSessions,
} from "./composer-action-menu-utils.js";
import type { SessionMeta } from "../../api/sessions.js";

describe("detectInlineTrigger", () => {
	it("detects @ at start and after whitespace", () => {
		expect(detectInlineTrigger("@", 1)).toEqual({ trigger: "@", query: "", start: 0, end: 1 });
		expect(detectInlineTrigger("check @app.ts", 13)).toEqual({ trigger: "@", query: "app.ts", start: 6, end: 13 });
	});

	it("normalizes $, ¥, and ￥ to the $ skill trigger", () => {
		expect(detectInlineTrigger("$pdf", 4)).toEqual({ trigger: "$", query: "pdf", start: 0, end: 4 });
		expect(detectInlineTrigger("use ¥ppt", 8)).toEqual({ trigger: "$", query: "ppt", start: 4, end: 8 });
		expect(detectInlineTrigger("￥", 1)).toEqual({ trigger: "$", query: "", start: 0, end: 1 });
	});

	it("detects # as the MCP trigger while ignoring markdown heading spaces", () => {
		expect(detectInlineTrigger("#", 1)).toEqual({ trigger: "#", query: "", start: 0, end: 1 });
		expect(detectInlineTrigger("use #git", 8)).toEqual({ trigger: "#", query: "git", start: 4, end: 8 });
		expect(detectInlineTrigger("# heading", 9)).toBeNull();
		expect(detectInlineTrigger("foo#bar", 7)).toBeNull();
	});

	it("ignores triggers inside words or followed by spaces", () => {
		expect(detectInlineTrigger("user@example.com", 16)).toBeNull();
		expect(detectInlineTrigger("@foo bar", 8)).toBeNull();
		expect(detectInlineTrigger("100$usd", 7)).toBeNull();
	});
});

describe("replaceTextRange", () => {
	it("replaces a slice and returns the caret right after the replacement", () => {
		expect(replaceTextRange("hello @app world", 6, 10, "")).toEqual({
			nextValue: "hello  world",
			nextCaret: 6,
		});
		expect(replaceTextRange("use $pd now", 4, 7, "/skill:pdf ")).toEqual({
			nextValue: "use /skill:pdf  now",
			nextCaret: 15,
		});
	});
});

describe("selectWorkspaceSessions", () => {
	const sessions: SessionMeta[] = [
		{ id: "s1", name: "Current", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z", messageCount: 2, preview: "", channels: ["web"], hasTopic: true },
		{ id: "s2", name: "Older topic", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z", messageCount: 2, preview: "", channels: ["web"], hasTopic: true },
		{ id: "s3", name: "Newer topic", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-04T00:00:00Z", messageCount: 2, preview: "", channels: ["web"], hasTopic: true },
		{ id: "s4", name: "Archived", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-06T00:00:00Z", messageCount: 2, preview: "", channels: ["web"], hasTopic: true, archived: true },
		{ id: "s5", name: "s5", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-06T00:00:00Z", messageCount: 0, preview: "", channels: ["web"], hasTopic: false },
		{ id: "s6", name: "Other WS", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-06T00:00:00Z", messageCount: 2, preview: "", channels: ["web"], hasTopic: true },
	];
	const workspaces = [
		{ id: "ws1", isTemp: false, sessionIds: ["s1", "s2", "s3", "s4", "s5"] },
		{ id: "ws2", isTemp: false, sessionIds: ["s6"] },
	];

	it("returns non-archived titled sessions in the active workspace excluding current", () => {
		const result = selectWorkspaceSessions({
			sessions,
			workspaces,
			activeWorkspaceId: "ws1",
			currentSessionId: "s1",
		});
		expect(result.map((s) => s.id)).toEqual(["s3", "s2"]);
	});
});

describe("menu builders", () => {
	const skills = [
		{ name: "pdf", displayName: "PDF 文档", description: "读取和制作 PDF" },
		{ name: "pptx", displayName: "演示文档", description: "制作幻灯片" },
	];
	const files = [
		{ name: "b.ts", path: "src/b.ts" },
		{ name: "a.ts", path: "src/a.ts" },
	];
	const sessions = [
		{ id: "s1", name: "重构方案讨论", updatedAt: "2026-01-02", createdAt: "2026-01-01" },
	];

	const mcpServers = [
		{ name: "github", transport: "stdio" as const, status: "connected" as const, toolCount: 4 },
		{ name: "weather", transport: "http" as const, status: "not-connected" as const, toolCount: 0 },
	];

	it("orders + menu as add -> skills -> mcp -> files -> sessions", () => {
		const entries = buildPlusMenuEntries({ skills, mcpServers, files, sessions });
		expect(entries.map((e) => e.key)).toEqual([
			"add:attachment",
			"add:paste",
			"skill:pdf",
			"skill:pptx",
			"mcp:github",
			"mcp:weather",
			"file:src/a.ts",
			"file:src/b.ts",
			"session:s1",
		]);
	});

	it("keeps a manage entry in the mcp group when no MCP servers are available", () => {
		const entries = buildPlusMenuEntries({ skills: [], mcpServers: [], files: [], sessions: [] });
		expect(entries.map((e) => e.key)).toEqual(["add:attachment", "add:paste", "mcp:manage"]);
	});

	it("filters # MCP entries by name or transport", () => {
		expect(buildMcpMentionEntries({ servers: mcpServers, query: "git" }).map((e) => e.key)).toEqual(["mcp:github"]);
		expect(buildMcpMentionEntries({ servers: mcpServers, query: "http" }).map((e) => e.key)).toEqual(["mcp:weather"]);
		expect(buildMcpMentionEntries({ servers: [], query: "" }).map((e) => e.key)).toEqual(["mcp:manage"]);
		expect(buildMcpMentionEntries({ servers: mcpServers, query: "missing" })).toEqual([]);
	});

	it("filters @ context entries across files and sessions", () => {
		expect(buildContextMentionEntries({ files, sessions, query: "a.ts" }).map((e) => e.key)).toEqual(["file:src/a.ts"]);
		expect(buildContextMentionEntries({ files, sessions, query: "重构" }).map((e) => e.key)).toEqual(["session:s1"]);
	});

	it("filters $ skill entries by slug, display name, or description", () => {
		expect(buildSkillMentionEntries({ skills, query: "幻灯片" }).map((e) => e.key)).toEqual(["skill:pptx"]);
		expect(buildSkillMentionEntries({ skills, query: "pdf" }).map((e) => e.key)).toEqual(["skill:pdf"]);
	});

	it("collapses every multi-item group in + mode with a toggle entry and avoids collapsing a single trailing item", () => {
		const manySkills = Array.from({ length: 6 }, (_, i) => ({ name: `s${i}`, displayName: `Skill ${i}`, description: "" }));
		const manyMcps = Array.from({ length: 5 }, (_, i) => ({ name: `m${i}`, transport: "stdio" as const }));
		const manyFiles = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.ts`, path: `src/f${i}.ts` }));
		const fourSessions = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, name: `Chat ${i}`, updatedAt: "2026-01-01", createdAt: "2026-01-01" }));

		const collapsed = buildPlusMenuEntries({
			skills: manySkills,
			mcpServers: manyMcps,
			files: manyFiles,
			sessions: fourSessions,
		});

		expect(collapsed.filter((e) => e.group === "skills").map((e) => e.key)).toEqual(["skill:s0", "skill:s1", "skill:s2", "toggle:skills"]);
		expect(collapsed.find((e) => e.key === "toggle:skills")).toMatchObject({ kind: "group-toggle", expanded: false, hiddenCount: 3, shownCount: 3, totalCount: 6 });
		expect(collapsed.filter((e) => e.group === "mcp").map((e) => e.key)).toEqual(["mcp:m0", "mcp:m1", "mcp:m2", "toggle:mcp"]);
		expect(collapsed.filter((e) => e.group === "files").map((e) => e.key)).toEqual(["file:src/f0.ts", "file:src/f1.ts", "file:src/f2.ts", "toggle:files"]);
		// 4 items === collapsedLimit (3) + 1 -> show all directly instead of a "1 more" row.
		expect(collapsed.filter((e) => e.group === "sessions").map((e) => e.key)).toEqual(["session:c0", "session:c1", "session:c2", "session:c3"]);

		const expanded = buildPlusMenuEntries({
			skills: manySkills,
			mcpServers: manyMcps,
			files: manyFiles,
			sessions: fourSessions,
			expandedGroups: new Set(["skills"]),
		});
		expect(expanded.filter((e) => e.group === "skills").map((e) => e.key)).toEqual([
			"skill:s0", "skill:s1", "skill:s2", "skill:s3", "skill:s4", "skill:s5", "toggle:skills",
		]);
		expect(expanded.find((e) => e.key === "toggle:skills")).toMatchObject({ kind: "group-toggle", expanded: true, hiddenCount: 0, shownCount: 6, totalCount: 6 });
		expect(expanded.find((e) => e.key === "toggle:mcp")).toMatchObject({ expanded: false });
	});

	it("collapses inline @, $, and # mention modes and caps expanded lists safely", () => {
		const manySkills = Array.from({ length: 10 }, (_, i) => ({ name: `sk${i}`, displayName: `Skill ${i}`, description: "" }));
		const manyMcps = Array.from({ length: 9 }, (_, i) => ({ name: `mcp${i}`, transport: "http" as const }));
		const manyFiles = Array.from({ length: 60 }, (_, i) => ({ name: `f${String(i).padStart(2, "0")}.ts`, path: `src/f${String(i).padStart(2, "0")}.ts` }));

		const skillCollapsed = buildSkillMentionEntries({ skills: manySkills, query: "" });
		expect(skillCollapsed.length).toBe(7);
		expect(skillCollapsed[6]).toMatchObject({ key: "toggle:skills", expanded: false, hiddenCount: 4, totalCount: 10 });

		const mcpCollapsed = buildMcpMentionEntries({ servers: manyMcps, query: "" });
		expect(mcpCollapsed.length).toBe(7);
		expect(mcpCollapsed[6]).toMatchObject({ key: "toggle:mcp", expanded: false, hiddenCount: 3, totalCount: 9 });

		const ctxCollapsed = buildContextMentionEntries({ files: manyFiles, sessions: [], query: "" });
		expect(ctxCollapsed.length).toBe(6);
		expect(ctxCollapsed[5]).toMatchObject({ key: "toggle:files", expanded: false, hiddenCount: 55, totalCount: 60 });

		const ctxExpanded = buildContextMentionEntries({ files: manyFiles, sessions: [], query: "", expandedGroups: new Set(["files"]) });
		expect(ctxExpanded.length).toBe(51);
		expect(ctxExpanded[50]).toMatchObject({ key: "toggle:files", expanded: true, hiddenCount: 10, shownCount: 50, totalCount: 60 });
	});
});
