import { memo, useMemo } from "react";
import { Check, Copy, CornerUpLeft, FileText, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { AgentTraceTimeline } from "../chat/AgentTraceTimeline.js";
import { ModelSwitchDivider } from "../chat/ModelSwitchDivider.js";
import { Button, IconButton, Spinner } from "../ui/index.js";
import type { BtwExchange } from "../../types/btw.js";
import type { InnoModelInfo, TaskProcessDisplay } from "../../types/settings.js";
import { buildBtwTraceSteps, formatExchangeTime } from "./btw-helpers.js";

export interface BtwExchangeItemProps {
	exchange: BtwExchange;
	availableModels?: readonly InnoModelInfo[];
	taskProcessDisplay?: TaskProcessDisplay;
	isDocked: boolean;
	pending: boolean;
	copiedQuestion: boolean;
	copiedAnswer: boolean;
	canBringBack: boolean;
	bringingBackBusy: boolean;
	isBringingBack: boolean;
	savingNoteBusy: boolean;
	isSavingNote: boolean;
	onCopy: (key: string, text: string) => void;
	onRetry: (exchangeId: string) => void;
	onBringBack: (exchange: BtwExchange) => void;
	onSaveAsNote: (exchange: BtwExchange) => void;
}

export const BtwExchangeItem = memo(function BtwExchangeItem({
	exchange,
	availableModels,
	taskProcessDisplay,
	isDocked,
	pending,
	copiedQuestion,
	copiedAnswer,
	canBringBack,
	bringingBackBusy,
	isBringingBack,
	savingNoteBusy,
	isSavingNote,
	onCopy,
	onRetry,
	onBringBack,
	onSaveAsNote,
}: BtwExchangeItemProps) {
	const { t } = useTranslation();
	const resolvedTaskProcessDisplay = useSettingsStore(
		(s) => taskProcessDisplay ?? s.settings?.ui?.taskProcessDisplay ?? "summary",
	);
	// Cache derived trace steps per exchange reference so completed turns do not
	// allocate fresh step arrays and re-diff AgentTraceTimeline during streaming.
	const traceSteps = useMemo(() => buildBtwTraceSteps(exchange), [exchange]);
	const questionCopyKey = `${exchange.id}:question`;
	const answerCopyKey = `${exchange.id}:answer`;
	const questionTime = formatExchangeTime(exchange.startedAt);
	const answerTime = formatExchangeTime(exchange.finishedAt ?? exchange.startedAt);
	const useTraceShell = exchange.status === "pending" || Boolean(exchange.thinking || exchange.traceSteps?.length);
	return (
		<div className="flex flex-col gap-5">
			{exchange.modelSwitch ? (
				<ModelSwitchDivider notice={exchange.modelSwitch} models={availableModels} />
			) : null}
			<div className="flex justify-end">
				<div className={`inno-message-wrap group/msg relative w-fit [@media(pointer:coarse)]:mb-6 ${isDocked ? "max-w-[min(70%,38rem)] @max-[42rem]/btw-thread:max-w-[88%]" : "max-w-[85%]"}`}>
					<div className={`inno-message inno-user-message whitespace-pre-wrap break-words bg-[var(--inno-user-bubble-bg)] text-[var(--inno-text)] shadow-none ${isDocked ? "rounded-[20px_20px_6px_20px] px-4 py-3 text-sm leading-[1.75]" : "rounded-2xl rounded-tr-sm px-3.5 py-2 text-[length:var(--inno-font-size-caption)] leading-[1.75]"}`}>
						{exchange.question}
					</div>
					<div className="inno-message-actions absolute top-full right-0 flex min-h-7 items-center gap-0 pt-0.5 whitespace-nowrap text-[length:var(--inno-font-size-body-xs)] leading-[18px] tabular-nums text-transparent visible pointer-events-auto transition-[color] duration-0 delay-[180ms] group-hover/msg:text-inno-text-muted group-hover/msg:delay-0 has-[:focus-visible]:text-inno-text-muted has-[:focus-visible]:delay-0 [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:text-inno-text-muted [@media(pointer:coarse)]:delay-0 motion-reduce:transition-none [&>time:first-child:not(:last-child)]:mr-1 [&>time:last-child:not(:first-child)]:ml-1">
						{questionTime ? (
							<time dateTime={exchange.startedAt}>{questionTime}</time>
						) : null}
						<IconButton
							size="xs"
							className="inno-message-action inline-flex h-7 w-7 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)] [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-8"
							title={copiedQuestion ? t("common.copied") : t("common.copy")}
							aria-label={copiedQuestion ? t("common.copied") : t("common.copy")}
							onClick={() => onCopy(questionCopyKey, exchange.question)}
						>
							{copiedQuestion ? <Check size={14} /> : <Copy size={14} />}
						</IconButton>
					</div>
				</div>
			</div>
			<div className={`inno-message inno-assistant-message inno-assistant-message--no-actions group/msg relative mb-0 min-w-0 w-full max-w-full overflow-visible px-0 py-0 text-[var(--inno-text)] [@media(pointer:coarse)]:mb-7 ${isDocked ? "text-sm leading-[25px] [html[data-ui-scale=compact]_&]:leading-[23px]" : "text-[length:var(--inno-font-size-caption)] leading-[1.75]"}`}>
				{exchange.status === "pending" ? (
					<div className="inno-trace-shell w-full min-w-0">
						<AgentTraceTimeline
							steps={traceSteps}
							isSending
							startedAt={exchange.startedAt}
							showText
							animateStreamingText
							taskProcessDisplay={resolvedTaskProcessDisplay}
						/>
					</div>
				) : exchange.status === "error" ? (
					<span className="flex items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2 text-[var(--inno-danger)]">
						<span className="min-w-0 flex-1 text-xs">{t("btw.error", { message: exchange.error ?? "" })}</span>
						<Button
							variant="secondary"
							size="compact"
							shape="pill"
							className="shrink-0"
							disabled={pending}
							onClick={() => onRetry(exchange.id)}
						>
							<RotateCcw size={12} aria-hidden="true" />
							{t("btw.retry")}
						</Button>
					</span>
				) : (
					<>
						{exchange.error ? (
							<div role="alert" className="mb-2 text-xs text-inno-danger">{t("btw.error", { message: exchange.error })}</div>
						) : null}
						{useTraceShell ? (
							<div className="inno-trace-shell w-full min-w-0">
								<AgentTraceTimeline
									steps={traceSteps}
									startedAt={exchange.startedAt}
									finishedAt={exchange.finishedAt}
									showText
									fallbackText={exchange.answer}
									taskProcessDisplay={resolvedTaskProcessDisplay}
								/>
							</div>
						) : (
							<MarkdownArtifact content={exchange.answer} />
						)}
						{exchange.refs?.length ? (
							<div className="mt-2 flex flex-wrap items-center gap-1.5">
								{exchange.refs.map((ref, idx) => (
									<button
										key={`${ref.type}-${ref.path ?? ref.sessionId ?? idx}`}
										type="button"
										className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] px-2 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-sidebar-active)] hover:text-[var(--inno-text)]"
										onClick={() => {
											if (ref.type === "file" && ref.path) {
												void useWorkspaceStore.getState().selectFile(ref.path, undefined, ref.workspaceId ?? null);
											} else if (ref.type === "session" && ref.sessionId) {
												void useSessionsStore.getState().openSession(ref.sessionId);
											}
										}}
									>
										<span className="truncate">{ref.type === "session" ? `↗ ${ref.label}` : ref.label}</span>
									</button>
								))}
							</div>
						) : null}
						<div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-[var(--inno-text-muted)]">
							{exchange.answer.trim() ? (
								<IconButton
									size="xs"
									className="inno-message-action inline-flex h-7 w-7 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)] [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-8"
									title={copiedAnswer ? t("common.copied") : t("common.copy")}
									aria-label={copiedAnswer ? t("common.copied") : t("common.copy")}
									onClick={() => onCopy(answerCopyKey, exchange.answer)}
								>
									{copiedAnswer ? <Check size={14} /> : <Copy size={14} />}
								</IconButton>
							) : null}
							{!pending ? (
								<IconButton
									size="xs"
									className="inno-message-action inline-flex h-7 w-7 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)] [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-8"
									disabled={isBringingBack}
									title={t("chat.retryLast", "重新生成")}
									aria-label={t("chat.retryLast", "重新生成")}
									onClick={() => onRetry(exchange.id)}
								>
									<RotateCcw size={14} />
								</IconButton>
							) : null}
							{answerTime ? (
								<time className="px-1 tabular-nums text-[var(--inno-text-subtle)]" dateTime={exchange.finishedAt ?? exchange.startedAt}>
									{answerTime}
								</time>
							) : null}
							{canBringBack ? (
								exchange.broughtBack ? (
									<span className="inline-flex items-center gap-1 px-1.5 text-xs text-[var(--inno-text-subtle)]">
										<Check size={13} aria-hidden="true" />
										{t("btw.broughtBack")}
									</span>
								) : (
									<Button
										variant="ghost"
										size="xs"
										shape="pill"
										disabled={bringingBackBusy}
										title={t("btw.bringBackHint")}
										onClick={() => onBringBack(exchange)}
									>
										{isBringingBack ? <Spinner size={12} /> : <CornerUpLeft size={13} aria-hidden="true" />}
										{t("btw.bringBack")}
									</Button>
								)
							) : null}
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								disabled={savingNoteBusy}
								onClick={() => onSaveAsNote(exchange)}
							>
								{isSavingNote ? <Spinner size={12} /> : <FileText size={12} aria-hidden="true" />}
								<span>{t("btw.saveAsNote", "存为笔记")}</span>
							</Button>
						</div>
					</>
				)}
			</div>
		</div>
	);
});
