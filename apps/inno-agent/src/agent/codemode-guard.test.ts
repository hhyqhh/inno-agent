import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { isCodemodeEnabled, isCodemodeReadOnly, type InnoConfig } from "../config.js";
import {
	CODEMODE_READ_ONLY_TOOLS,
	createCodemodeReadOnlyGuardExtension,
	isReadOnlyCodemodeTool,
} from "./codemode-guard.js";

function createFakePi() {
	const handlers = new Map<string, Array<(event: any) => any>>();
	const pi = {
		on(eventName: string, handler: (event: any) => any) {
			const list = handlers.get(eventName) ?? [];
			list.push(handler);
			handlers.set(eventName, list);
		},
	} as unknown as ExtensionAPI;

	function emit(eventName: string, event: Record<string, unknown>) {
		const list = handlers.get(eventName) ?? [];
		let lastResult: unknown;
		for (const handler of list) {
			const res = handler(event);
			if (res !== undefined) lastResult = res;
		}
		return lastResult;
	}

	return { pi, emit };
}

describe("codemode read-only guardrail", () => {
	it("defaults codemode enabled=false and readOnly=true in config helpers", () => {
		const empty: InnoConfig = { defaultProvider: "", defaultModel: "", providers: {} };
		expect(isCodemodeEnabled(empty)).toBe(false);
		expect(isCodemodeReadOnly(empty)).toBe(true);

		const optedIn: InnoConfig = { ...empty, plugins: { codemode: { enabled: true } } };
		expect(isCodemodeEnabled(optedIn)).toBe(true);
		expect(isCodemodeReadOnly(optedIn)).toBe(true);

		const writable: InnoConfig = { ...empty, plugins: { codemode: { enabled: true, readOnly: false } } };
		expect(isCodemodeReadOnly(writable)).toBe(false);
	});

	it("classifies read-only tools strictly with fail-closed defaults", () => {
		for (const allowed of ["read", "grep", "find", "ls", "l2_query", "l3_recall", "get_learner_context", "web_search", "parse_document"]) {
			expect(CODEMODE_READ_ONLY_TOOLS.has(allowed)).toBe(true);
			expect(isReadOnlyCodemodeTool(allowed)).toBe(true);
		}
		for (const blocked of ["write", "edit", "bash", "office_edit_document", "l2_archive", "patch_learner_profile", "act_ui", "mcp", "unknown_custom_tool"]) {
			expect(isReadOnlyCodemodeTool(blocked)).toBe(false);
		}
	});

	it("blocks mutating nested calls via parentToolCallId ancestor chain while allowing parallel top-level calls", () => {
		let readOnly = true;
		const { pi, emit } = createFakePi();
		createCodemodeReadOnlyGuardExtension(() => readOnly)(pi);

		// Outside codemode: mutating tools are never blocked by this guard.
		expect(emit("tool_call", { toolName: "write", toolCallId: "t0" })).toBeUndefined();

		// Enter codemode execution window.
		expect(emit("tool_call", { toolName: "codemode", toolCallId: "cm-1" })).toBeUndefined();
		emit("tool_execution_start", { toolName: "codemode", toolCallId: "cm-1" });

		// Parallel top-level mutating tool call (no parentToolCallId) MUST NOT be blocked.
		expect(emit("tool_call", { toolName: "write", toolCallId: "parallel-top-write" })).toBeUndefined();
		expect(emit("tool_call", { toolName: "bash", toolCallId: "parallel-top-bash" })).toBeUndefined();

		// Read-only nested tool calls are allowed.
		expect(emit("tool_call", { toolName: "read", toolCallId: "cm-1/1", parentToolCallId: "cm-1" })).toBeUndefined();
		expect(emit("tool_call", { toolName: "l2_query", toolCallId: "cm-1/2", parentToolCallId: "cm-1" })).toBeUndefined();

		// Mutating or unlisted nested calls (direct or grandchild) are blocked fail-closed.
		const blockedWrite = emit("tool_call", {
			toolName: "write",
			toolCallId: "cm-1/3",
			parentToolCallId: "cm-1",
		}) as { block?: boolean; reason?: string };
		expect(blockedWrite).toMatchObject({ block: true });
		expect(blockedWrite.reason).toContain("read-only codemode");

		const blockedBash = emit("tool_call", {
			toolName: "bash",
			toolCallId: "cm-1/4",
			parentToolCallId: "cm-1",
		}) as { block?: boolean };
		expect(blockedBash).toMatchObject({ block: true });

		const blockedMcp = emit("tool_call", {
			toolName: "mcp",
			toolCallId: "cm-1/5",
			parentToolCallId: "cm-1",
		}) as { block?: boolean };
		expect(blockedMcp).toMatchObject({ block: true });

		// Grandchild nested call (codemode -> read -> write) is also caught via ancestor chain.
		emit("tool_execution_start", { toolName: "read", toolCallId: "cm-1/1", parentToolCallId: "cm-1" });
		const blockedGrandchild = emit("tool_call", {
			toolName: "write",
			toolCallId: "cm-1/1/1",
			parentToolCallId: "cm-1/1",
		}) as { block?: boolean };
		expect(blockedGrandchild).toMatchObject({ block: true });
		emit("tool_execution_end", { toolName: "read", toolCallId: "cm-1/1" });

		// Nested call under a non-codemode parent tool is NOT blocked by codemode guard.
		emit("tool_execution_start", { toolName: "other_tool", toolCallId: "other-1" });
		expect(
			emit("tool_call", { toolName: "write", toolCallId: "other-1/1", parentToolCallId: "other-1" }),
		).toBeUndefined();
		emit("tool_execution_end", { toolName: "other_tool", toolCallId: "other-1" });

		// When readOnly is explicitly disabled at runtime, nested writes are allowed.
		readOnly = false;
		expect(
			emit("tool_call", { toolName: "write", toolCallId: "cm-1/6", parentToolCallId: "cm-1" }),
		).toBeUndefined();
		readOnly = true;

		// Exiting codemode restores normal state.
		emit("tool_execution_end", { toolName: "codemode", toolCallId: "cm-1" });
		expect(emit("tool_call", { toolName: "write", toolCallId: "t1" })).toBeUndefined();

		// Defensive cleanup on agent_end prevents stale lockouts if codemode aborted abnormally.
		emit("tool_execution_start", { toolName: "codemode", toolCallId: "cm-crashed" });
		expect(
			emit("tool_call", { toolName: "write", toolCallId: "cm-crashed/1", parentToolCallId: "cm-crashed" }),
		).toMatchObject({ block: true });
		emit("agent_end", {});
		expect(
			emit("tool_call", { toolName: "write", toolCallId: "cm-crashed/2", parentToolCallId: "cm-crashed" }),
		).toBeUndefined();
	});
});
