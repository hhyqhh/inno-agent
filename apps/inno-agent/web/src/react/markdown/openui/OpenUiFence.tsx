import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chat-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { Skeleton, WorkingLogo } from "../../ui/index.js";
import { MarkdownStreamingContext } from "../streaming-context.js";

function currentTurn() {
	const { messages, lastUserPrompt, streamingStartedAt } = useChatStore.getState();
	let user;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") {
			user = messages[i];
			break;
		}
	}
	return {
		sessionId: useSessionsStore.getState().currentSessionId,
		userKey: user?.renderKey ?? user?.entryId ?? user?.timestamp ?? streamingStartedAt,
		prompt: lastUserPrompt,
	};
}

export type OpenUiTurn = ReturnType<typeof currentTurn>;
export const OpenUiTurnContext = createContext<OpenUiTurn | null>(null);

export function ownsOpenUiTurn(turn: OpenUiTurn) {
	const current = currentTurn();
	return turn.sessionId !== null && current.sessionId === turn.sessionId
		&& current.userKey === turn.userKey && current.prompt === turn.prompt;
}

// Batch token bursts without postponing the next paint on each new chunk.
// A completed fence bypasses the timer, including when the reply is stopped.
export function useOpenUiPreviewCode(code: string, building: boolean) {
	const [preview, setPreview] = useState(code);
	const latest = useRef(code);
	useLayoutEffect(() => {
		latest.current = code;
	}, [code]);
	const pending = building && code !== preview;
	useEffect(() => {
		if (!pending) return;
		const timer = window.setTimeout(() => setPreview(latest.current), 100);
		return () => window.clearTimeout(timer);
	}, [pending]);
	return building && code.startsWith(preview) ? preview : code;
}

export function OpenUiProgress() {
	const { t } = useTranslation();
	return (
		<div role="status" aria-busy="true" className="flex min-h-12 items-center gap-2 px-4 py-2 text-xs text-inno-text-muted">
			<WorkingLogo />
			<span>{t("markdown.openuiBuilding", "正在生成卡片…")}</span>
			<Skeleton className="ml-1 h-1.5 min-w-0 max-w-32 flex-1 rounded-full" />
		</div>
	);
}

/** Keep the frame and the owner of a live fence stable even during a cold chunk load. */
export function OpenUiFence({ children, incomplete }: { children: ReactNode; incomplete: boolean }) {
	const streaming = useContext(MarkdownStreamingContext);
	const [turn, setTurn] = useState(() => streaming && incomplete ? currentTurn() : null);
	const building = streaming && incomplete;
	useLayoutEffect(() => {
		// Streamdown drops its incomplete flag after the final animation.
		// An interrupted fence must never become eligible for a retry later.
		if (!streaming && incomplete) setTurn(null);
	}, [streaming, incomplete]);

	return (
		<OpenUiTurnContext.Provider value={turn}>
			<div
				data-inno-openui-card=""
				data-inno-openui-building={building || undefined}
				className="my-4 min-w-0 rounded-xl border border-inno-border bg-inno-surface text-inno-text"
			>
				{children}
			</div>
		</OpenUiTurnContext.Provider>
	);
}
