import { AlertCircle } from "lucide-react";
import { useContext, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chat-store.js";
import { AIActionButton } from "../../ui/index.js";
import { MarkdownStreamingContext } from "../streaming-context.js";
import { OpenUiTurnContext, ownsOpenUiTurn, type OpenUiTurn } from "./OpenUiFence.js";

const attempted = new Set<string>();

export function resetOpenUiFallbackAttemptsForTest() {
	attempted.clear();
}

function reserveRetry(turn: OpenUiTurn) {
	const key = `${turn.sessionId}::${turn.userKey}`;
	if (attempted.has(key)) return false;
	if (attempted.size >= 64) {
		const oldest = attempted.values().next().value;
		if (oldest !== undefined) attempted.delete(oldest);
	}
	attempted.add(key);
	return true;
}

function usePlainTextRetry(enabled: boolean) {
	const turn = useContext(OpenUiTurnContext);
	const streaming = useContext(MarkdownStreamingContext);
	const sending = useChatStore((state) => state.isSending);
	const { t } = useTranslation();
	const finished = useRef(false);

	useEffect(() => {
		// A closed fence can precede the last text chunk. Only consume the retry
		// after both the Markdown stream and the owning request have settled.
		if (!enabled || !turn || streaming || sending || finished.current) return;
		const timer = window.setTimeout(() => {
			// Consume the retry before the guards: when the turn is still busy, the
			// stream errored or the user moved on, a later state change must not
			// silently start another conversation turn.
			finished.current = true;
			const chat = useChatStore.getState();
			const last = chat.messages.at(-1);
			if (chat.isSending || chat.streamingError || chat.canReconnect || !ownsOpenUiTurn(turn)) return;
			if (last?.role === "assistant" && (last.error || last.stopReason === "aborted" || last.stopReason === "error")) return;
			if (!reserveRetry(turn)) return;
			const question = turn.prompt?.trim().slice(0, 2000);
			const prompt = question
				? t("markdown.openuiFallbackPromptWithQuestion", { question })
				: t("markdown.openuiFallbackPrompt");
			void chat.send(prompt, undefined, turn.sessionId ?? undefined, undefined, { disableGenerativeUi: true });
		}, 0);
		return () => window.clearTimeout(timer);
	}, [enabled, turn, streaming, sending, t]);
	return sending;
}

function repairSummary(errors: string[]) {
	const top = errors.slice(0, 2).map((item) => item.length > 120 ? `${item.slice(0, 120)}…` : item);
	return top.join("; ") + (errors.length > top.length ? ` (+${errors.length - top.length})` : "");
}

export function OpenUiNotice({ code, errors, fatal, retry }: {
	code: string;
	errors: string[];
	fatal: boolean;
	retry: boolean;
}) {
	const { t } = useTranslation();
	const sending = usePlainTextRetry(retry);
	const message = fatal ? t("markdown.openuiEmpty") : t("markdown.openuiNotice");
	const repair = () => {
		const chat = useChatStore.getState();
		if (chat.isSending) return;
		const title = /\bTitle\(\s*"([^"\n]{1,32})"/.exec(code)?.[1]?.trim();
		void chat.send(t("markdown.openuiRepairPrompt", {
			hint: title ? `「${title}」` : "",
			errors: repairSummary(errors) || message,
		}));
	};
	return (
		<div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-xs text-inno-text-muted">
			<AlertCircle size={16} aria-hidden className="shrink-0 text-inno-warning" />
			<span className="min-w-0 flex-1 basis-36">{message}</span>
			<AIActionButton disabled={sending} onClick={repair}>
				{t("markdown.openuiRepair", "让 AI 修复")}
			</AIActionButton>
			{errors.length > 0 ? (
				<details className="min-w-0 basis-full">
					<summary className="cursor-pointer text-inno-text-subtle">{t("markdown.openuiDetails")}</summary>
					<div className="mt-1 font-mono text-inno-micro [overflow-wrap:anywhere]">{repairSummary(errors)}</div>
				</details>
			) : null}
		</div>
	);
}
