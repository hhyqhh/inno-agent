import { memo } from "react";
import type { ChatTraceStep } from "../../../types/chat.js";
import { extractPartialJsonStringField } from "../../../utils/chat-tool-stream.js";
import { OpenUILangCardRenderer } from "../special-renderers.js";
import { MarkdownStreamingContext } from "../streaming-context.js";

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Keep the stored tool step untouched. Only the presentation becomes a
 * normal-flow body, so collapsing the process cannot hide a submitted card. */
export function projectOpenUiStep(step: ChatTraceStep, sending: boolean): ChatTraceStep {
	if (step.kind !== "tool" || step.toolName !== "render_openui" || step.isError || step.status === "error"
		|| step.status === "waiting" || step.id.startsWith("permission:")) return step;
	if (sending && (step.status === "preparing" || step.status === "running")) {
		return { ...step, kind: "progress" };
	}
	// SSE wraps details in a result. The JSONL history parser unwraps them.
	const result = step.result;
	const details = record(result) && "details" in result ? result.details : result;
	if (step.status === "completed" && record(details) && details.ok === true
		&& typeof details.code === "string" && details.code.trim()) {
		return { ...step, kind: "progress", result: details.code };
	}
	return { ...step, status: "error", isError: true };
}

export const OpenUiToolCard = memo(function OpenUiToolCard({ step }: { step: ChatTraceStep }) {
	const draft = step.status !== "completed";
	const code = draft
		? record(step.args) && typeof step.args.code === "string"
			? step.args.code
			: extractPartialJsonStringField(step.argsText ?? "", ["code"])
		: step.result;
	if (typeof code !== "string" && !draft) return null;
	// Feed the SDK directly. Passing tool input through Markdown would allow
	// embedded backticks to close a draft fence and activate optional widgets.
	return (
		<div className="inno-trace-body inno-markdown [&>[data-inno-openui-card]]:my-0">
			<MarkdownStreamingContext.Provider value={draft}>
				<OpenUILangCardRenderer code={typeof code === "string" ? code : ""} language="openui-lang" isIncomplete={draft} />
			</MarkdownStreamingContext.Provider>
		</div>
	);
});
