/**
 * Read-only guardrail extension for PI's built-in `codemode` tool.
 *
 * PI's `createCodemodeExtension()` runs scripts inside an isolated QuickJS
 * sandbox (no Node/FS/network/timers), so scripts can only touch the host
 * through nested `tools.<name>()` calls routed via `ctx.executeTool()`.
 * However, `createCodemodeExtension()` does not accept a tool allowlist, and
 * Inno's managed `pi-permission-system` default allows file-write tools (`*`).
 * Because the web trace timeline collapses an entire `codemode` script into a
 * single step, unrestricted scripts could silently mutate many files without
 * per-tool visibility.
 *
 * When `plugins.codemode.readOnly` is true (the default whenever `codemode` is
 * enabled), this guard tracks active `codemode` execution windows via
 * `tool_execution_start` / `tool_execution_end` and enforces a fail-closed
 * read-only allowlist on every nested `tool_call`. Mutating tools (`write`,
 * `edit`, `bash`, `office_*`, `act_ui`, `mcp`, etc.) are blocked with a clear
 * instruction to call them directly outside `codemode`.
 */
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { logger } from "../logger.js";

const guardLogger = logger.child({ module: "codemode-guard" });

/**
 * Explicit fail-closed allowlist of read-only tools permitted inside a
 * read-only `codemode` script. Any unlisted or mutating tool is rejected.
 */
export const CODEMODE_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
	// PI built-in read-only workspace inspection tools
	"read",
	"grep",
	"find",
	"ls",
	// Inno read-only memory & knowledge tools
	"get_learner_context",
	"l2_query",
	"l2_lint",
	"l3_recall",
	// Inno read-only document, OCR, status & web retrieval tools
	"parse_document",
	"ocr_image",
	"office_engine_status",
	"web_search",
	"fetch_content",
	"get_search_content",
	// pi-computer-use passive observation tools (side-effect tools stay blocked)
	"find_roots",
	"observe_ui",
	"search_ui",
	"expand_ui",
	"inspect_ui",
	"read_text",
	"wait_for",
	// pi-literature-review read-only discovery tools
	"search_literature",
	"get_paper",
	"get_citations",
	"get_references",
]);

export function isReadOnlyCodemodeTool(toolName: string): boolean {
	return CODEMODE_READ_ONLY_TOOLS.has(toolName.trim().toLowerCase());
}

/**
 * Create a PI extension that restricts nested tool calls inside `codemode` to
 * `CODEMODE_READ_ONLY_TOOLS` whenever `isReadOnly()` returns true.
 */
export function createCodemodeReadOnlyGuardExtension(
	isReadOnly: () => boolean = () => true,
): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const activeCodemodeCalls = new Set<string>();
		const parentByToolCallId = new Map<string, string>();
		let anonymousCodemodeDepth = 0;

		const resetActive = () => {
			activeCodemodeCalls.clear();
			parentByToolCallId.clear();
			anonymousCodemodeDepth = 0;
		};

		const hasCodemodeAncestor = (parentToolCallId: string | undefined): boolean => {
			if (!parentToolCallId) return false;
			let cursor: string | undefined = parentToolCallId;
			for (let depth = 0; depth < 32 && cursor; depth++) {
				if (activeCodemodeCalls.has(cursor)) return true;
				cursor = parentByToolCallId.get(cursor);
			}
			return false;
		};

		// Track only executions that actually passed all `tool_call` gates and
		// entered `codemode.execute()`, avoiding stale state if an earlier hook
		// blocked `codemode` itself.
		pi.on("tool_execution_start", (event) => {
			const callId = typeof event.toolCallId === "string" ? event.toolCallId : "";
			const parentId = typeof event.parentToolCallId === "string" ? event.parentToolCallId : "";
			if (callId && parentId) {
				parentByToolCallId.set(callId, parentId);
			}
			if (event.toolName !== "codemode") return;
			if (callId) {
				activeCodemodeCalls.add(callId);
			} else {
				anonymousCodemodeDepth++;
			}
		});

		pi.on("tool_execution_end", (event) => {
			const callId = typeof event.toolCallId === "string" ? event.toolCallId : "";
			if (callId) parentByToolCallId.delete(callId);
			if (event.toolName !== "codemode") return;
			if (callId && activeCodemodeCalls.delete(callId)) {
				return;
			}
			if (anonymousCodemodeDepth > 0) {
				anonymousCodemodeDepth--;
			}
		});

		// Defensive cleanup so an aborted turn or runtime tear-down can never
		// leave subsequent top-level tool calls trapped inside the guard.
		pi.on("agent_end", resetActive);
		pi.on("session_shutdown", resetActive);

		pi.on("tool_call", (event) => {
			if (event.toolName === "codemode") return undefined;
			const callId = typeof event.toolCallId === "string" ? event.toolCallId : "";
			const parentId = typeof event.parentToolCallId === "string" && event.parentToolCallId
				? event.parentToolCallId
				: undefined;
			if (callId && parentId) {
				parentByToolCallId.set(callId, parentId);
			}
			if (!isReadOnly()) return undefined;
			// Match nested calls strictly via `parentToolCallId` ancestor chain so
			// parallel top-level tool calls running alongside codemode are never
			// falsely blocked. Only fall back to anonymous depth if an older/synthetic
			// caller started an anonymous codemode without a toolCallId.
			const isNestedInCodemode = parentId
				? hasCodemodeAncestor(parentId)
				: anonymousCodemodeDepth > 0;
			if (!isNestedInCodemode) return undefined;
			if (isReadOnlyCodemodeTool(event.toolName)) return undefined;

			guardLogger.warn(
				{ nestedTool: event.toolName, toolCallId: event.toolCallId, parentToolCallId: parentId },
				"blocked non-read-only nested tool call inside read-only codemode",
			);
			return {
				block: true,
				reason:
					`Tool "${event.toolName}" is blocked inside read-only codemode. ` +
					"Codemode scripts may only call read-only inspection/retrieval tools; " +
					`call "${event.toolName}" directly outside codemode so approval cards and trace visibility apply.`,
			};
		});
	};
}
