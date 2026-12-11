import { describe, expect, it } from "vitest";
import {
	buildContextMentionEntries,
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

	it("orders + menu as add -> skills -> files -> sessions", () => {
		const entries = buildPlusMenuEntries({ skills, files, sessions });
		expect(entries.map((e) => e.key)).toEqual([
			"add:attachment",
			"skill:pdf",
			"skill:pptx",
			"file:src/a.ts",
			"file:src/b.ts",
			"session:s1",
		]);
	});

	it("filters @ context entries across files and sessions", () => {
		expect(buildContextMentionEntries({ files, sessions, query: "a.ts" }).map((e) => e.key)).toEqual(["file:src/a.ts"]);
		expect(buildContextMentionEntries({ files, sessions, query: "重构" }).map((e) => e.key)).toEqual(["session:s1"]);
	});

	it("filters $ skill entries by slug, display name, or description", () => {
		expect(buildSkillMentionEntries({ skills, query: "幻灯片" }).map((e) => e.key)).toEqual(["skill:pptx"]);
		expect(buildSkillMentionEntries({ skills, query: "pdf" }).map((e) => e.key)).toEqual(["skill:pdf"]);
	});
});
