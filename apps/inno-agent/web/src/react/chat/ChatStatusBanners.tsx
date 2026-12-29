import { useId, useState, type RefObject } from "react";
import { ChevronDown, ListOrdered, X } from "lucide-react";
import { Ring } from "ldrs/react";
import "ldrs/react/Ring.css";
import { useTranslation } from "react-i18next";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import type { ChatQueueItem } from "../../api/chat.js";
import { Button, Collapsible, IconButton } from "../ui/index.js";
import { clearPendingQuestionDismiss, markPendingQuestionDismiss } from "./QuestionPrimitives.js";

export function QuestionHint({
	scrollRef,
	pendingQuestionId,
}: {
	scrollRef: RefObject<HTMLDivElement | null>;
	pendingQuestionId?: string;
}) {
	const { t } = useTranslation();
	return (
		<div className="inno-dock-bar flex items-center gap-2.5 px-3.5 py-2.5 mb-2 rounded-2xl border border-inno-border bg-inno-surface-raised text-xs text-inno-text-muted shadow-inno-soft">
			<span className="min-w-0 flex-1 text-[var(--inno-text)]">{t("common.questionPending")}</span>
			<div className="flex shrink-0 items-center gap-1.5">
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					onClick={() => {
						const el = scrollRef.current;
						if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
					}}
				>
					{t("common.questionPendingJump")}
				</Button>
				{pendingQuestionId ? (
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={() => {
							markPendingQuestionDismiss(pendingQuestionId);
							void Promise.resolve(useChatStore.getState().dismissQuestion(pendingQuestionId)).finally(() => {
								window.setTimeout(() => {
									if (useChatStore.getState().pendingQuestion?.questionId === pendingQuestionId) {
										clearPendingQuestionDismiss(pendingQuestionId);
									}
								}, 0);
							});
						}}
					>
						{t("common.questionPendingStop")}
					</Button>
				) : null}
			</div>
		</div>
	);
}

export function BusyBlocker({
	busyBlocker,
}: {
	busyBlocker: { sessionId: string; turnId: string; questionPending: boolean } | null;
}) {
	const { t } = useTranslation();
	if (!busyBlocker) return null;
	return (
		<div className="inno-dock-bar flex items-center gap-2.5 px-3.5 py-2.5 mb-2 rounded-2xl border border-inno-border bg-inno-surface-raised text-xs text-inno-text-muted shadow-inno-soft">
			<span className="min-w-0 flex-1 text-[var(--inno-text)]">
				{t(busyBlocker.questionPending ? "common.sessionBusyQuestion" : "common.sessionBusy")}
			</span>
			<div className="flex shrink-0 items-center gap-1.5">
				<Button
					variant="primary"
					size="xs"
					shape="pill"
					onClick={() => void useSessionsStore.getState().stopBusyBlockerAndRetry()}
				>
					{t("common.sessionBusyStop")}
				</Button>
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					onClick={() => useSessionsStore.getState().dismissBusyBlocker()}
				>
					{t("common.sessionBusyDismiss")}
				</Button>
			</div>
		</div>
	);
}

function sessionLabel(sessionId: string, sessions: Array<{ id: string; name?: string; topic?: string }>): string {
	const found = sessions.find((s) => s.id === sessionId);
	const title = found?.topic?.trim() || found?.name?.trim();
	return title || sessionId.replace(/\.jsonl$/i, "");
}

export function QueuePanel({
	isWelcome = false,
	queueBlocker,
	blockerResolved,
	chatQueue,
	currentSessionId,
	sessions,
}: {
	isWelcome?: boolean;
	queueBlocker: { sessionId: string; turnId: string; questionPending: boolean } | null;
	blockerResolved: boolean;
	chatQueue: ChatQueueItem[];
	currentSessionId: string | null;
	sessions: Array<{ id: string; name?: string; topic?: string }>;
}) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(!isWelcome);
	const panelId = useId();
	const hasQueued = chatQueue.some((item) => item.status === "queued");
	// Home has no active turn inline, so keep showing whenever any background turn is active.
	// In an active conversation, only show the queue UI once concurrency is exceeded (a turn is queued) or a blocker exists.
	if (!queueBlocker && (isWelcome ? chatQueue.length < 1 : !hasQueued)) return null;

	const blockerName = queueBlocker ? sessionLabel(queueBlocker.sessionId, sessions) : "";
	const headline = queueBlocker
		? blockerResolved
			? t("common.queueBusyResolved")
			: queueBlocker.questionPending
				? t("common.queueBusyQuestionNamed", { name: blockerName })
				: t("common.queueBusyStreamingNamed", { name: blockerName })
		: null;
	const runningCount = chatQueue.filter((item) => item.status === "running").length;
	const queuedCount = chatQueue.filter((item) => item.status === "queued").length;
	const queueLabel = queuedCount > 0
		? t("common.queueSummaryQueued", { queued: queuedCount, running: runningCount })
		: t("common.queueSummaryRunning", { count: chatQueue.length });
	return (
		<aside
			className="inno-chat-queue group/queue absolute top-3 right-4 z-20 w-[38px] max-w-[calc(100%-2rem)] rounded-[1.25rem] border border-[var(--inno-border)] bg-[var(--inno-surface-raised)] p-1 text-xs text-[var(--inno-text-muted)] shadow-[var(--inno-shadow-soft)] transition-[width,border-radius] duration-[var(--inno-dur-ui)] ease-inno-in-out motion-reduce:transition-none data-[expanded=true]:w-[min(20rem,calc(100%-2rem))] data-[expanded=true]:overflow-hidden data-[expanded=true]:rounded-lg data-[expanded=true]:p-0"
			data-expanded={expanded}
		>
			{!expanded && chatQueue.length > 0 ? (
				<div className="inno-chat-queue-ring pointer-events-none absolute top-0.5 right-0.5 grid motion-reduce:[&_svg]:animate-none motion-reduce:[&_circle]:animate-none motion-reduce:[&_circle:last-child]:[stroke-dasharray:25_75]" aria-hidden="true">
					<Ring size={32} stroke={2} speed={1.6} bgOpacity={0.18} color="var(--inno-accent)" />
				</div>
			) : null}
			<IconButton
				size="xs"
				shape={expanded ? "default" : "pill"}
				className="inno-chat-queue-toggle flex w-full justify-start gap-0 overflow-hidden group-data-[expanded=true]/queue:min-h-[36px] group-data-[expanded=true]/queue:rounded-none group-data-[expanded=true]/queue:px-1.5 [&[aria-expanded=true]:not(:hover):not(:disabled)]:bg-transparent [&[aria-expanded=true]:not(:hover):not(:disabled)]:text-inno-text-muted"
				aria-label={queueLabel}
				aria-expanded={expanded}
				aria-controls={panelId}
				onClick={() => setExpanded((open) => !open)}
			>
				<span className="grid w-[26px] shrink-0 place-items-center">
					<ListOrdered size={18} className="inno-chat-queue-icon transition-transform duration-[var(--inno-dur-ui)] ease-inno-in-out motion-reduce:transition-none group-data-[expanded=true]/queue:scale-[0.778]" aria-hidden="true" />
				</span>
				<span className="inno-chat-queue-label flex min-w-0 flex-1 items-center gap-1 overflow-hidden pr-2 opacity-0 transition-opacity duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none group-data-[expanded=true]/queue:opacity-100" aria-hidden="true">
					<span className="min-w-0 flex-1 truncate text-left">{queueLabel}</span>
					<ChevronDown size={14} className="rotate-180 shrink-0" />
				</span>
			</IconButton>
			<div id={panelId} inert={!expanded}>
				<Collapsible open={expanded} duration="ui">
					<div className="inno-stable-scroll max-h-[min(10rem,30dvh)] overflow-y-auto overscroll-contain border-t border-[var(--inno-border)] p-1">
						{queueBlocker ? (
							<div className="mb-1 px-1">
								<p className="mb-1 truncate text-[var(--inno-text)]" title={headline ?? undefined}>{headline}</p>
								<div className="flex flex-wrap items-center gap-1">
									{blockerResolved ? (
										<Button
											variant="primary"
											size="xs"
											shape="pill"
											onClick={() => void useChatStore.getState().takeoverQueueBlocker()}
										>
											{t("common.queueBusySendNow")}
										</Button>
									) : (
										<>
											<Button
												variant="secondary"
												size="xs"
												shape="pill"
												onClick={() => void useSessionsStore.getState().openSession(queueBlocker.sessionId)}
											>
												{t(queueBlocker.questionPending ? "common.queueBusyGoToSession" : "common.queueBusyViewSession")}
											</Button>
											<Button
												variant={queueBlocker.questionPending ? "primary" : "secondary"}
												size="xs"
												shape="pill"
												onClick={() => void useChatStore.getState().takeoverQueueBlocker()}
											>
												{t(queueBlocker.questionPending ? "common.queueBusyTakeover" : "common.queueBusyStopAndRun")}
											</Button>
										</>
									)}
									<Button
										variant="ghost"
										size="xs"
										shape="pill"
										onClick={() => useChatStore.getState().dismissQueueBlocker()}
									>
										{t(queueBlocker.questionPending ? "common.queueBusyCancel" : "common.sessionBusyDismiss")}
									</Button>
								</div>
							</div>
						) : null}

						{chatQueue.length > 0 ? (
							<div className="flex flex-col">
								{(() => {
									let queuedRank = 0;
									return chatQueue.map((item) => {
										const isCurrent = item.sessionId === currentSessionId;
										const isQueued = item.status === "queued";
										const rank = isQueued ? ++queuedRank : null;
										const name = sessionLabel(item.sessionId, sessions);
										const statusLabel = item.questionPending
											? t("common.queueItemWaitingAnswer")
											: item.status === "running"
												? t("common.queueItemRunning")
												: rank && rank > 1
													? `${t("common.queueItemQueued")} #${rank}`
													: t("common.queueItemQueued");
										const itemDot = item.questionPending
											? "bg-[var(--inno-warning)]"
											: item.status === "running"
												? "bg-[var(--inno-success)]"
												: "bg-[var(--inno-text-subtle)]";
										return (
											<div
												key={item.turnId}
												className="flex items-center gap-0.5"
											>
												<Button
													variant="ghost"
													size="xs"
													className="min-w-0 flex-1 justify-start gap-1.5 px-1.5 font-normal"
													aria-label={isCurrent ? `${name} (${t("common.queueItemCurrent")})` : name}
													aria-current={isCurrent ? "true" : undefined}
													onClick={() => {
														if (!isCurrent) void useSessionsStore.getState().openSession(item.sessionId);
													}}
												>
													<span className={`h-1.5 w-1.5 shrink-0 rounded-full ${itemDot}`} aria-hidden="true" />
													<span className="min-w-0 flex-1 truncate text-left text-xs">
														{name}
														{isCurrent ? ` (${t("common.queueItemCurrent")})` : ""}
													</span>
													<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">{statusLabel}</span>
												</Button>
												{isQueued ? (
													<IconButton
														size="compact"
														variant="ghost"
														aria-label={t("common.queueItemCancel")}
														onClick={() => void useChatStore.getState().cancelQueuedTurn(item.sessionId, item.turnId)}
													>
														<X size={12} aria-hidden="true" />
													</IconButton>
												) : null}
											</div>
										);
									});
								})()}
							</div>
						) : null}
					</div>
				</Collapsible>
			</div>
		</aside>
	);
}
