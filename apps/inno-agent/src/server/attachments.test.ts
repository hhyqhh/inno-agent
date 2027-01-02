import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import {
	DEFAULT_SMART_INPUT_RULES,
	normalizeSmartInputConfig,
	normalizeSmartInputExtension,
} from "../config.js";
import {
	buildAttachmentContext,
	parseChatAttachments,
	validateChatAttachmentsAsync,
	type ChatAttachments,
} from "./attachments.js";
import {
	clearSessionAttachments,
	clearSessionAttachmentsAsync,
	mergeSessionAttachments,
	mergeSessionAttachmentsAsync,
	readAttachmentsMetadata,
	recordSessionAttachments,
	recordSessionAttachmentsAsync,
	resetAttachmentsStoreForTests,
} from "./attachments-store.js";

describe("normalizeSmartInputExtension", () => {
	it("normalizes case, whitespace and the leading dot", () => {
		expect(normalizeSmartInputExtension(" PDF ")).toBe(".pdf");
		expect(normalizeSmartInputExtension("pdf")).toBe(".pdf");
		expect(normalizeSmartInputExtension(".DocX")).toBe(".docx");
	});

	it("rejects empty or extension-less values", () => {
		expect(normalizeSmartInputExtension("")).toBeNull();
		expect(normalizeSmartInputExtension(".")).toBeNull();
		expect(normalizeSmartInputExtension(".@@")).toBeNull();
	});
});

describe("normalizeSmartInputConfig", () => {
	it("defaults to enabled with Agent command bubbles and the six built-in rules", () => {
		const config = normalizeSmartInputConfig(undefined);
		expect(config.enabled).toBe(true);
		expect(config.allowDrag).toBe(true);
		expect(config.allowRightClick).toBe(true);
		expect(config.allowAgentCommands).toBe(true);
		expect(config.allowMcpKeywords).toBe(true);
		expect(config.rules).toEqual(DEFAULT_SMART_INPUT_RULES);
	});

	it("honors an explicit opt-out", () => {
		expect(normalizeSmartInputConfig({ enabled: false }).enabled).toBe(false);
	});

	it("keeps Agent command bubbles enabled unless explicitly disabled", () => {
		expect(normalizeSmartInputConfig({ allowAgentCommands: true }).allowAgentCommands).toBe(true);
		expect(normalizeSmartInputConfig({ allowAgentCommands: false }).allowAgentCommands).toBe(false);
	});

	it("keeps MCP keyword bubbles enabled unless explicitly disabled", () => {
		expect(normalizeSmartInputConfig({ allowMcpKeywords: true }).allowMcpKeywords).toBe(true);
		expect(normalizeSmartInputConfig({ allowMcpKeywords: false }).allowMcpKeywords).toBe(false);
	});

	it("dedupes keywords, normalizes extensions and keeps an intentionally empty rule list", () => {
		const config = normalizeSmartInputConfig({
			enabled: true,
			rules: [
				{ id: "a", isPreset: false, keyword: " 报告 ", extensions: ["PDF", ".docx", "docx"], allExtensions: false, excludeExtensions: ["TMP", ".tmp"], enabled: true },
				{ id: "b", isPreset: false, keyword: "报告", extensions: [".pdf"], allExtensions: false, excludeExtensions: [], enabled: true },
				{ id: "", isPreset: false, keyword: "  ", extensions: [".png"], allExtensions: false, excludeExtensions: [], enabled: true },
			],
		});
		const custom = config.rules.find((rule) => rule.keyword === "报告");
		expect(custom).toBeDefined();
		expect(custom).toMatchObject({ extensions: [".pdf", ".docx"], allExtensions: false, excludeExtensions: [".tmp"] });

		const emptied = normalizeSmartInputConfig({ rules: [] });
		expect(emptied.rules).toEqual(DEFAULT_SMART_INPUT_RULES);
	});

	it("retains system presets, preserves disabled state, and drops duplicate custom keywords", () => {
		const config = normalizeSmartInputConfig({
			rules: [
				{ id: "custom-pdf", isPreset: false, keyword: "pdf", extensions: [], allExtensions: true, excludeExtensions: [], enabled: true },
				{ id: "custom-report", isPreset: false, keyword: "报告", extensions: [".md"], allExtensions: false, excludeExtensions: [], enabled: true },
				{ id: "smart-rule-pdf", isPreset: true, keyword: "pdf", extensions: [".pdf"], allExtensions: false, excludeExtensions: [], enabled: false },
			],
		});
		expect(config.rules.filter((rule) => rule.isPreset).map((rule) => rule.id)).toEqual(
			DEFAULT_SMART_INPUT_RULES.map((rule) => rule.id),
		);
		expect(config.rules.find((rule) => rule.id === "smart-rule-pdf")?.enabled).toBe(false);
		expect(config.rules.filter((rule) => rule.keyword === "pdf")).toHaveLength(1);
		expect(config.rules.find((rule) => rule.id === "custom-report")).toBeDefined();
	});

	it("keeps a custom all-formats rule usable without an allow-list", () => {
		const config = normalizeSmartInputConfig({
			rules: [{ id: "a", isPreset: false, keyword: "附件", extensions: [], allExtensions: true, excludeExtensions: ["PDF"], enabled: true }],
		});
		expect(config.rules.find((rule) => rule.keyword === "附件")).toMatchObject({ allExtensions: true, extensions: [], excludeExtensions: [".pdf"] });
	});

	it("migrates built-in rules as presets and keeps their all-formats value", () => {
		const config = normalizeSmartInputConfig({
			rules: [{ id: "smart-rule-pdf", isPreset: true, keyword: "pdf", extensions: [".pdf"], allExtensions: true, excludeExtensions: [], enabled: true }],
		});
		expect(config.rules[0]).toMatchObject({ isPreset: true, allExtensions: true, extensions: [".pdf"] });
	});
});

describe("parseChatAttachments", () => {
	it("returns null for missing or malformed payloads", () => {
		expect(parseChatAttachments(undefined)).toBeNull();
		expect(parseChatAttachments("nope")).toBeNull();
		expect(parseChatAttachments({})).toBeNull();
		expect(parseChatAttachments({ bindings: [], loose: [] })).toBeNull();
	});

	it("parses bindings and loose refs, dropping broken entries", () => {
		const parsed = parseChatAttachments({
			bindings: [
				{ word: "pdf", wordIndex: 2, files: [{ path: "a.pdf", kind: "pdf", source: "workspace" }] },
				{ word: "", files: [{ path: "x" }] },
				{ word: "no-files", files: [] },
				{ word: "doc", files: [{ path: " b.docx ", kind: "bogus" }] },
			],
			loose: [{ path: "c.xlsx", kind: "xls", source: "upload" }, { path: "" }],
		});
		expect(parsed).not.toBeNull();
		expect(parsed!.bindings.map((b) => b.word)).toEqual(["pdf", "doc"]);
		expect(parsed!.bindings[0].wordIndex).toBe(2);
		expect(parsed!.bindings[1].files[0]).toEqual({ path: "b.docx", kind: "file", source: "workspace" });
		expect(parsed!.loose).toEqual([{ path: "c.xlsx", kind: "xls", source: "upload" }]);
	});

	it("normalizes presentation prefixes and Windows separators", () => {
		const parsed = parseChatAttachments({
			loose: [{ path: " .\\docs\\paper.pdf ", kind: "pdf", source: "workspace" }],
		});
		expect(parsed!.loose).toEqual([{ path: "docs/paper.pdf", kind: "pdf", source: "workspace" }]);
	});
});

describe("validateChatAttachments + buildAttachmentContext", () => {
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "inno-attachments-"));
		writeFileSync(join(root, "a.pdf"), "pdf");
		writeFileSync(join(root, "b.pdf"), "pdf");
		writeFileSync(join(root, "c.xlsx"), "xls");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("drops refs outside the workspace or pointing at missing files", async () => {
		const attachments: ChatAttachments = {
			bindings: [
				{
					word: "pdf",
					wordIndex: 0,
					files: [
						{ path: "a.pdf", kind: "pdf", source: "workspace" },
						{ path: "../escape.pdf", kind: "pdf", source: "workspace" },
						{ path: "missing.pdf", kind: "pdf", source: "workspace" },
					],
				},
				{ word: "gone", wordIndex: 1, files: [{ path: "nope.docx", kind: "doc", source: "upload" }] },
			],
			loose: [{ path: "c.xlsx", kind: "xls", source: "workspace" }, { path: "/etc/passwd", kind: "file", source: "workspace" }],
		};
		const validated = await validateChatAttachmentsAsync(attachments, root);
		expect(validated.bindings).toHaveLength(1);
		expect(validated.bindings[0].files).toEqual([{ path: "a.pdf", kind: "pdf", source: "workspace" }]);
		expect(validated.loose).toEqual([{ path: "c.xlsx", kind: "xls", source: "workspace" }]);

		const context = buildAttachmentContext(validated);
		expect(context).toContain("第1个「pdf」→ a.pdf");
		expect(context).toContain("普通附件");
		expect(context).toContain("- c.xlsx");
		expect(context).not.toContain("escape");
	});

	it("returns an empty context when nothing survives", async () => {
		const validated = await validateChatAttachmentsAsync(
			{ bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "gone.pdf", kind: "pdf", source: "workspace" }] }], loose: [] },
			root,
		);
		expect(validated.bindings).toHaveLength(0);
		expect(buildAttachmentContext(validated)).toBe("");
	});

	it("omits the loose section when only bindings exist", () => {
		const context = buildAttachmentContext({
			bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "a.pdf", kind: "pdf", source: "workspace" }, { path: "b.pdf", kind: "pdf", source: "workspace" }] }],
			loose: [],
		});
		expect(context).toContain("第1个「pdf」→ a.pdf、b.pdf");
		expect(context).not.toContain("普通附件");
	});

	it("labels repeated keyword occurrences so the model can distinguish their files", () => {
		const context = buildAttachmentContext({
			bindings: [
				{ word: "pdf", wordIndex: 0, files: [{ path: "first.pdf", kind: "pdf", source: "workspace" }] },
				{ word: "pdf", wordIndex: 1, files: [{ path: "second.pdf", kind: "pdf", source: "workspace" }] },
			],
			loose: [],
		});
		expect(context).toContain("第1个「pdf」→ first.pdf");
		expect(context).toContain("第2个「pdf」→ second.pdf");
	});
});

describe("attachments sidecar store", () => {
	let dataDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-attachments-store-"));
		mkdirSync(join(dataDir, "sessions"), { recursive: true });
		resetAttachmentsStoreForTests();
	});

	afterEach(async () => {
		await flushAllJsonWrites();
		resetAttachmentsStoreForTests(dataDir);
		rmSync(dataDir, { recursive: true, force: true });
	});

	const attachments: ChatAttachments = {
		bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "a.pdf", kind: "pdf", source: "workspace" }] }],
		loose: [],
	};

	it("merges recorded entries into matching user messages FIFO and skips non-matching ones", () => {
		recordSessionAttachments(dataDir, "s1", { promptContent: "请读这份pdf", attachments, timestamp: 1 });
		recordSessionAttachments(dataDir, "s1", { promptContent: "再看一次", attachments, timestamp: 2 });
		recordSessionAttachments(dataDir, "s1", { promptContent: "请读这份pdf", attachments, timestamp: 3 });

		const merged = mergeSessionAttachments(dataDir, "s1", [
			{ role: "assistant", content: "好的", timestamp: 0 },
			{ role: "user", content: "请读这份pdf", timestamp: 1 },
			{ role: "assistant", content: "完成", timestamp: 2 },
			{ role: "user", content: "请读这份pdf", timestamp: 3 },
		]);
		expect(merged[1].attachments).toEqual(attachments);
		expect(merged[3].attachments).toEqual(attachments);
		expect(merged[0].attachments).toBeUndefined();

		// Unmatched entries (no "再看一次" message) stay inert for other sessions.
		const other = mergeSessionAttachments(dataDir, "s2", [
			{ role: "user", content: "请读这份pdf", timestamp: 4 },
		]);
		expect(other[0].attachments).toBeUndefined();
	});

	it("clears entries for a deleted session only", () => {
		recordSessionAttachments(dataDir, "s1", { promptContent: "p", attachments, timestamp: 1 });
		recordSessionAttachments(dataDir, "s2", { promptContent: "p", attachments, timestamp: 2 });
		clearSessionAttachments(dataDir, "s1");
		const merged = mergeSessionAttachments(dataDir, "s1", [{ role: "user", content: "p", timestamp: 1 }]);
		expect(merged[0].attachments).toBeUndefined();
		const kept = mergeSessionAttachments(dataDir, "s2", [{ role: "user", content: "p", timestamp: 2 }]);
		expect(kept[0].attachments).toEqual(attachments);
	});

	it("matches attachments after PI SDK expands a leading /skill:<name> prompt on reload", () => {
		const skillWithAttachments: ChatAttachments = {
			bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "report.pdf", kind: "pdf", source: "workspace" }] }],
			loose: [],
			sessionRefs: [{ sessionId: "sess-1.jsonl", name: "架构评审", word: "参考对话「架构评审」", wordIndex: 0 }],
		};
		recordSessionAttachments(dataDir, "s-skill", {
			promptContent: "/skill:ppt 分析这份 pdf 和 参考对话「架构评审」",
			attachments: skillWithAttachments,
			timestamp: 10,
		});

		const merged = mergeSessionAttachments(dataDir, "s-skill", [{
			role: "user",
			content: '<skill name="ppt" location="/tmp/ppt/SKILL.md">\n# PPT body\n</skill>\n\n分析这份 pdf 和 参考对话「架构评审」',
			timestamp: 10,
		}]);

		expect(merged[0].attachments).toEqual(skillWithAttachments);
	});

	it("parses, validates, and formats sessionRefs alongside file attachments", async () => {
		const parsed = parseChatAttachments({
			bindings: [],
			loose: [],
			sessionRefs: [
				{ sessionId: "2026-07-12_abc.jsonl", name: "Python print常见误区练习", word: "参考对话「Python print常见误区练习」", wordIndex: 0 },
				{ sessionId: "../evil.jsonl", name: "Bad", word: "Bad", wordIndex: 0 },
			],
		});
		expect(parsed).toEqual({
			bindings: [],
			loose: [],
			sessionRefs: [
				{ sessionId: "2026-07-12_abc.jsonl", name: "Python print常见误区练习", word: "参考对话「Python print常见误区练习」", wordIndex: 0 },
			],
		});

		const validated = await validateChatAttachmentsAsync(parsed!, dataDir);
		expect(validated.sessionRefs).toEqual(parsed!.sessionRefs);
		const context = buildAttachmentContext(validated);
		expect(context).toContain("Python print常见误区练习");
		expect(context).toContain("2026-07-12_abc.jsonl");
	});

	it("parses, validates, deduplicates, and formats mcpRefs with soft-guidance context", async () => {
		const parsed = parseChatAttachments({
			bindings: [],
			loose: [],
			mcpRefs: [
				{ serverName: "github", word: "使用 MCP「github」", wordIndex: 0 },
				{ serverName: "github", word: "使用 MCP「github」", wordIndex: 1 },
				{ serverName: "bad\nname", word: "bad", wordIndex: 0 },
				{ serverName: "bad[name]", word: "bad", wordIndex: 0 },
			],
		});
		expect(parsed).toEqual({
			bindings: [],
			loose: [],
			mcpRefs: [
				{ serverName: "github", word: "使用 MCP「github」", wordIndex: 0 },
				{ serverName: "github", word: "使用 MCP「github」", wordIndex: 1 },
			],
		});

		const validated = await validateChatAttachmentsAsync(parsed!, dataDir);
		expect(validated.mcpRefs).toEqual(parsed!.mcpRefs);
		const context = buildAttachmentContext(validated);
		expect(context).toContain("MCP 服务");
		expect(context.match(/- github/g)).toHaveLength(1);
	});

	it("parses and validates commandRefs without injecting extra attachment context", async () => {
		const parsed = parseChatAttachments({
			bindings: [],
			loose: [],
			commandRefs: [
				{ command: "wiki", word: "/wiki", wordIndex: 0 },
				{ command: "skill:ppt", word: "/skill:ppt", wordIndex: 0 },
				{ command: "review", word: "/review", wordIndex: 1 },
				{ command: "skill:", word: "/skill:", wordIndex: 0 },
				{ command: "tmp/test", word: "/tmp/test", wordIndex: 0 },
				{ command: "wiki", word: "//wiki", wordIndex: 0 },
				{ command: "bad\ncmd", word: "/bad", wordIndex: 0 },
			],
		});
		expect(parsed).toEqual({
			bindings: [],
			loose: [],
			commandRefs: [
				{ command: "wiki", word: "/wiki", wordIndex: 0 },
				{ command: "skill:ppt", word: "/skill:ppt", wordIndex: 0 },
				{ command: "review", word: "/review", wordIndex: 1 },
			],
		});

		const validated = await validateChatAttachmentsAsync(parsed!, dataDir);
		expect(validated.commandRefs).toEqual(parsed!.commandRefs);
		expect(buildAttachmentContext(validated)).toBe("");
	});

	it("persists and clears attachment metadata in StateDb across restarts", async () => {
		await recordSessionAttachmentsAsync(dataDir, "s-db.jsonl", {
			promptContent: "review this",
			attachments,
			timestamp: 100,
			workspaceId: "ws-1",
		});
		await recordSessionAttachmentsAsync(dataDir, "s-other.jsonl", {
			promptContent: "keep this",
			attachments,
			timestamp: 200,
		});

		resetAttachmentsStoreForTests(dataDir);

		const merged = await mergeSessionAttachmentsAsync(dataDir, "s-db.jsonl", [
			{ role: "user", content: "review this", timestamp: 100 },
		]);
		expect(merged[0].attachments).toEqual(attachments);
		expect(readAttachmentsMetadata(dataDir)["s-db.jsonl"]).toHaveLength(1);

		await clearSessionAttachmentsAsync(dataDir, "s-db.jsonl");
		const afterClear = await mergeSessionAttachmentsAsync(dataDir, "s-db.jsonl", [
			{ role: "user", content: "review this", timestamp: 100 },
		]);
		expect(afterClear[0].attachments).toBeUndefined();
		expect(readAttachmentsMetadata(dataDir)["s-other.jsonl"]).toHaveLength(1);
	});
});
