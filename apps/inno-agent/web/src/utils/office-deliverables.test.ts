import { describe, expect, it } from "vitest";
import type { ChatMessage, ChatStreamEvent } from "../types/chat.js";
import { officeDeliverables, turnDeliverables } from "./office-deliverables.js";

const message = (events: ChatStreamEvent[]): ChatMessage => ({
	role: "assistant", content: "完成", timestamp: 1,
	traceEvents: events.map((event) => ({ event })),
});

describe("Office deliverables from persisted turn events", () => {
	it("deduplicates repeated saves, preserves ownership and removes deleted outputs", () => {
		const changes = (workspaceId: string, path: string, change: "created" | "modified" | "deleted"): ChatStreamEvent => ({ type: "workspace_change", workspaceId, changes: [{ path, change }] });
		expect(officeDeliverables([message([
			changes("owner", "report.docx", "created"),
			changes("owner", "report.docx", "modified"),
			changes("other", "report.docx", "created"),
			changes("owner", "draft.pptx", "created"),
			changes("owner", "draft.pptx", "deleted"),
			changes("owner", "budget.XLSX", "created"),
		])], "current")).toEqual([
			{ workspaceId: "owner", path: "report.docx", kind: "doc", type: "Word" },
			{ workspaceId: "other", path: "report.docx", kind: "doc", type: "Word" },
			{ workspaceId: "owner", path: "budget.XLSX", kind: "xls", type: "Excel" },
		]);
	});

	it("excludes preview assets, unsafe paths, lock files and read-only input documents", () => {
		const input = message([{ type: "workspace_change", changes: [
			".inno-previews/a.pdf", ".inno-previews/a.png", ".inno-previews/a.docx",
			"../a.docx", "/tmp/a.docx", "C:\\tmp\\a.docx", "~$report.docx", "notes.md",
		].map((path) => ({ path, change: "created" })) }]);
		input.tools = [{ toolCallId: "read", toolName: "office_open_document", args: { path: "input.docx" }, result: { docId: "1" } }];
		expect(officeDeliverables([input], null)).toEqual([]);
	});

	it("supports live and older reduced traces without a separate delivery registry", () => {
		const input: ChatMessage = { role: "assistant", content: "完成", timestamp: 1, trace: [{
			id: "tool", kind: "tool", status: "completed", title: "写入", workspaceChanges: [
				{ path: "slides.pptx", change: "created" }, { path: "slides.pptx", change: "modified" },
			],
		}] };
		expect(officeDeliverables([input], "session-workspace")).toEqual([
			{ workspaceId: "session-workspace", path: "slides.pptx", kind: "ppt", type: "PowerPoint" },
		]);
	});
});

describe("General generated file deliverables from turn events", () => {
	it("includes non-Office created/modified files and removes deleted ones", () => {
		const changes = (workspaceId: string, path: string, change: "created" | "modified" | "deleted"): ChatStreamEvent => ({
			type: "workspace_change",
			workspaceId,
			changes: [{ path, change }],
		});
		expect(turnDeliverables([message([
			changes("ws-1", "simple.svg", "created"),
			changes("ws-1", "docs/notes.md", "modified"),
			changes("ws-1", "scripts/demo.py", "created"),
			changes("ws-1", "draft.html", "created"),
			changes("ws-1", "draft.html", "deleted"),
			changes("ws-1", "report.pdf", "created"),
		])], "current")).toEqual([
			{ workspaceId: "ws-1", path: "simple.svg", kind: "image", type: "SVG" },
			{ workspaceId: "ws-1", path: "docs/notes.md", kind: "doc", type: "Markdown" },
			{ workspaceId: "ws-1", path: "scripts/demo.py", kind: "file", type: "Python" },
			{ workspaceId: "ws-1", path: "report.pdf", kind: "pdf", type: "PDF" },
		]);
	});

	it("excludes preview assets, hidden files, lock/temp files, model_reply.py, and unsafe paths", () => {
		const input = message([{
			type: "workspace_change",
			changes: [
				".inno-previews/a.png",
				".DS_Store",
				".git/config",
				".~lock.report.docx#",
				"~$report.docx",
				"model_reply.py",
				"cache/out.tmp",
				"__pycache__/mod.pyc",
				"../escape.svg",
				"/tmp/abs.svg",
				"C:\\tmp\\win.svg",
			].map((path) => ({ path, change: "created" })),
		}]);
		input.tools = [{ toolCallId: "read-1", toolName: "read", args: { path: "input.svg" }, result: "ok" }];
		expect(turnDeliverables([input], "ws-1")).toEqual([]);
	});

	it("falls back to completed file-writing tool records when workspace_change did not flush", () => {
		const input = message([
			{ type: "tool_start", toolCallId: "w-1", toolName: "write", args: { path: "simple.svg", content: "<svg/>" } },
			{ type: "tool_end", toolCallId: "w-1", toolName: "write", result: { ok: true }, isError: false },
			{ type: "tool_start", toolCallId: "w-2", toolName: "write", args: { path: "broken.svg", content: "" } },
			{ type: "tool_end", toolCallId: "w-2", toolName: "write", result: { error: "denied" }, isError: true },
			{ type: "tool_start", toolCallId: "d-1", toolName: "delete_file", args: { path: "old.svg" } },
			{ type: "tool_end", toolCallId: "d-1", toolName: "delete_file", result: { ok: true }, isError: false },
		]);
		expect(turnDeliverables([input], "ws-fallback")).toEqual([
			{ workspaceId: "ws-fallback", path: "simple.svg", kind: "image", type: "SVG" },
		]);
	});
});
