import { Fragment, memo, useMemo, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { formatDuration, localizedRequestError } from "./trace-format.js";
import type { TFunction } from "i18next";
import { AlertTriangle, ChevronRight, FileCode2, Check, Copy, MessageCircleQuestion, Pencil, RotateCcw } from "lucide-react";
import type { CancelledQuestion, ChatMessage, ChatTraceStep } from "../../types/chat.js";
import type { InnoModelInfo, TaskProcessDisplay } from "../../types/settings.js";
import { answeredQuestionnaireFromTool, buildAnsweredQuestionnaireTimeline, readRestoredQuestionPrompt } from "../../utils/questionnaire.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { hasAnyAttachments } from "../../utils/user-message-segments.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { MarkdownFullscreenDialog } from "../markdown/shared.js";
import { AnsweredQuestionCard, CancelledQuestionCard } from "./AnsweredQuestionCard.js";
import { IconButton, Popover, PopoverContent, PopoverTrigger, useCopyText } from "../ui/index.js";
import { AgentTraceTimeline } from "./AgentTraceTimeline.js";
import type { SubagentSessionOverview } from "../../types/subagent.js";
import type { SubagentCardProps } from "./SubagentCard.js";
import { ModelSwitchDivider } from "./ModelSwitchDivider.js";
import { UserMessageContent, type AttachmentOpenHandler, type AttachmentUrlResolver } from "./UserMessageContent.js";
import { finalizeTraceSteps, hasVisibleTraceSteps, parseTraceTime, traceStepsFromEvents, traceStepsFromLegacy, traceTerminalState } from "../../utils/chat-trace.js";

export type { AttachmentOpenHandler, AttachmentUrlResolver };

// Pure, props-driven chat rendering components. This module must NOT import
// stores or the api/ layer — apps/showcase reuses it to replay recorded
// sessions, so everything here renders from props alone.

const LONG_ASSISTANT_CHARS = 6000;
const LONG_ASSISTANT_LINES = 140;
const UNKNOWN_TERMINAL_STATE = { status: "unknown" } as const;

function parseBtwBroughtBackContent(content: string): { question: string; answer: string } | null {
	if (!content.startsWith("📌 旁注问答")) return null;
	const match = content.match(/\nQ:\s*([\s\S]*?)\n\nA:\s*([\s\S]*)$/);
	if (!match) return { question: "", answer: content.replace(/^📌 旁注问答[^\n]*\n*/, "").trim() };
	return { question: match[1].trim(), answer: match[2].trim() };
}

function BtwBroughtBackRecord({ content, time, animateEntry }: { content: string; time: string; animateEntry: boolean }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const parsed = parseBtwBroughtBackContent(content);
	const question = parsed?.question ?? "";
	const answer = parsed?.answer ?? content;

	return (
		<motion.div
			className="-mt-3 mb-2 flex justify-end"
			initial={animateEntry ? { opacity: 0, y: 4 } : false}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.18, ease: "easeOut" }}
		>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<button
						type="button"
						className="inline-flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-3 py-1.5 text-left text-xs transition-colors hover:bg-[var(--inno-surface-muted)]"
					>
						<MessageCircleQuestion size={14} strokeWidth={1.85} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
						<span className="shrink-0 font-medium text-[var(--inno-text)]">{t("chat.btwBroughtIn.badge", "已从随便问问带入")}</span>
						{time ? (
							<span className="ml-1 shrink-0 tabular-nums text-[var(--inno-text-subtle)]">{time}</span>
						) : null}
						<ChevronRight
							size={13}
							aria-hidden="true"
							className={`shrink-0 text-[var(--inno-text-subtle)] transition-transform duration-150 ${open ? "rotate-90" : ""}`}
						/>
					</button>
				</PopoverTrigger>
				<PopoverContent align="end" sideOffset={6} className="w-[min(90vw,28rem)] max-h-[60vh] overflow-y-auto p-3.5">
					<div className="space-y-3 text-sm">
						{question ? (
							<div className="flex flex-col gap-1">
								<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("chat.btwBroughtIn.question", "提问")}</span>
								<div className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--inno-text)]">{question}</div>
							</div>
						) : null}
						<div className="flex flex-col gap-1">
							<span className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("chat.btwBroughtIn.answer", "回答")}</span>
							<div className="text-sm leading-relaxed text-[var(--inno-text)]">
								<MarkdownArtifact content={answer} compact />
							</div>
						</div>
					</div>
				</PopoverContent>
			</Popover>
		</motion.div>
	);
}

type RecordedMessageStreamSegment =
	| { kind: "thinking"; text: string }
	| { kind: "text"; text: string }
	| { kind: "tool"; toolCallId: string; toolName: string; args: unknown; result?: unknown; isError?: boolean };

function traceStepsFromRecordedStream(message: ChatMessage): ChatTraceStep[] | undefined {
	const segments = (message as ChatMessage & { stream?: RecordedMessageStreamSegment[] }).stream;
	if (!segments?.length) return undefined;
	return segments.map((segment, index) => {
		if (segment.kind === "thinking") {
			return {
				id: `recorded:thinking:${index}`,
				kind: "thinking",
				status: "completed",
				title: "思考",
				titleKey: "chat.trace.steps.thinking",
				text: segment.text,
			} satisfies ChatTraceStep;
		}
		if (segment.kind === "text") {
			return {
				id: `recorded:text:${index}`,
				kind: "answer",
				status: "completed",
				title: "回复",
				titleKey: "chat.trace.steps.reply",
				text: segment.text,
			} satisfies ChatTraceStep;
		}
		return {
			id: `recorded:tool:${segment.toolCallId}:${index}`,
			kind: "tool",
			status: segment.isError ? "error" : "completed",
			title: segment.toolName,
			toolCallId: segment.toolCallId,
			toolName: segment.toolName,
			args: segment.args,
			result: segment.result,
			isError: segment.isError,
		} satisfies ChatTraceStep;
	});
}

const CHANNEL_BADGE_CLASS: Record<string, string> = {
	cli: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]",
	web: "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]",
	feishu: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
	scheduler: "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)]",
	qq: "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]",
	wechat: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
};

const CHANNEL_LABEL: Record<string, string> = {
	cli: "CLI",
	web: "Web",
	feishu: "Feishu",
	qq: "QQ",
	wechat: "WeChat",
};

export function ChannelBadge({ channel }: { channel: string }) {
	const { t } = useTranslation();
	// The scheduler badge is user-facing copy (打卡/Check-in), not a brand name —
	// resolve it through i18n like the rest of the UI.
	const label = channel === "scheduler" ? t("sidebar.channelScheduler") : CHANNEL_LABEL[channel] ?? channel;
	return (
		<span className={`inline-block rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium leading-tight ring-1 ring-black/5 ${CHANNEL_BADGE_CLASS[channel] ?? "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]"}`}>
			{label}
		</span>
	);
}

function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
	const { t } = useTranslation();
	// Use the same titlebar reservation as the other fullscreen viewers; the
	// previous top-4 close button overlapped native macOS window chrome.
	return (
		<MarkdownFullscreenDialog open title={t("markdown.imagePreview", "图片预览")} closeLabel={t("markdown.exitFullscreen", "退出全屏")} onClose={onClose}>
			<div className="inno-fullscreen-image flex h-full min-h-0 items-center justify-center p-4" onClick={onClose}>
				<img
					src={src}
					alt={t("markdown.imagePreview", "图片预览")}
					className="max-h-full max-w-full object-contain"
					onClick={(e) => e.stopPropagation()}
				/>
			</div>
		</MarkdownFullscreenDialog>
	);
}

// Reveal via instant `color` switch (duration-0, keeping 180ms leave grace)
// instead of `opacity` or a 160ms color ramp: avoids both compositor-layer
// prose flicker and multi-frame main-thread paint on first hover.
const USER_MESSAGE_ACTIONS_CLASS =
	"inno-message-actions absolute top-full right-0 flex min-h-7 items-center gap-0 pt-0.5 whitespace-nowrap text-[length:var(--inno-font-size-body-xs)] leading-[18px] tabular-nums text-transparent visible pointer-events-auto transition-[color] duration-0 delay-[180ms] group-hover/msg:text-inno-text-muted group-hover/msg:delay-0 has-[:focus-visible]:text-inno-text-muted has-[:focus-visible]:delay-0 [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:text-inno-text-muted [@media(pointer:coarse)]:delay-0 motion-reduce:transition-none [&>time:first-child:not(:last-child)]:mr-1 [&>time:last-child:not(:first-child)]:ml-1";

const ASSISTANT_MESSAGE_ACTIONS_CLASS =
	"inno-message-actions absolute top-[calc(100%-6px)] right-auto left-0 flex min-h-7 items-center gap-0 whitespace-nowrap text-[length:var(--inno-font-size-body-xs)] leading-[18px] tabular-nums text-transparent visible pointer-events-auto transition-[color] duration-0 delay-[180ms] group-hover/msg:text-inno-text-muted group-hover/msg:delay-0 has-[:focus-visible]:text-inno-text-muted has-[:focus-visible]:delay-0 [@media(pointer:coarse)]:min-h-8 [@media(pointer:coarse)]:text-inno-text-muted [@media(pointer:coarse)]:delay-0 motion-reduce:transition-none [&>time:first-child:not(:last-child)]:mr-1 [&>time:last-child:not(:first-child)]:ml-1";

const MESSAGE_ACTION_BUTTON_CLASS =
	"inno-message-action inline-flex h-7 w-7 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)] [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:w-8";

export function ErrorBlock({ error }: { error: string }) {
	const { t } = useTranslation();
	const isLong = error.length > 80 || error.includes("\n");
	return (
		<details className="rounded-md border border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)] px-2.5 py-1.5 text-xs text-[var(--inno-danger)]" open={!isLong}>
			<summary className="flex cursor-pointer select-none items-center gap-1.5 font-medium">
				<AlertTriangle size={14} className="shrink-0" />
				{localizedRequestError(error, t) ?? t("chat.trace.steps.requestFailed", "请求失败")}
				{isLong ? <span className="text-[var(--inno-danger)]">· {t("chat.trace.details.expandError", "点击展开")}</span> : null}
			</summary>
			<pre className="mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[length:var(--inno-font-size-micro)] leading-relaxed text-[var(--inno-danger)]">{error}</pre>
		</details>
	);
}

function shouldCollapseAssistantContent(content: string): boolean {
	if (content.length > LONG_ASSISTANT_CHARS) return true;
	return content.split(/\r\n|\r|\n/).length > LONG_ASSISTANT_LINES;
}

function formatMessageTime(timestamp: number, t: TFunction, language?: string): string {
	if (!Number.isFinite(timestamp)) return "";
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "";
	const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	const now = new Date();
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	if (date >= startOfToday) return time;
	const startOfYesterday = new Date(startOfToday);
	startOfYesterday.setDate(startOfYesterday.getDate() - 1);
	if (date >= startOfYesterday) return `${t("chat.yesterday")} ${time}`;
	// Weeks start on Monday; anything from this week shows the weekday name.
	const startOfWeek = new Date(startOfToday);
	startOfWeek.setDate(startOfWeek.getDate() - ((startOfToday.getDay() + 6) % 7));
	if (date >= startOfWeek) return `${formatHistoryDate(date, language, "weekday")} ${time}`;
	const withYear = date.getFullYear() !== now.getFullYear();
	return `${formatHistoryDate(date, language, withYear ? "year" : "day")} ${time}`;
}

// History mounts many old messages per batch. Keep at most three ICU
// formatters for the current language instead of constructing one per row.
type HistoryDateStyle = "weekday" | "day" | "year";
let historyDates: { language?: string } & Partial<Record<HistoryDateStyle, Intl.DateTimeFormat>> = {};

function formatHistoryDate(date: Date, language: string | undefined, style: HistoryDateStyle): string {
	if (historyDates.language !== language) historyDates = { language };
	historyDates[style] ??= new Intl.DateTimeFormat(language || undefined, style === "weekday" ? { weekday: "short" } : {
		year: style === "year" ? "numeric" : undefined,
		month: (language ?? "").toLowerCase().startsWith("zh") ? "long" : "short",
		day: "numeric",
	});
	return historyDates[style].format(date);
}

function AssistantContent({ content }: { content: string }) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	const trimmed = content.trim();
	if (!trimmed) return null;
	if (!shouldCollapseAssistantContent(trimmed)) {
		return <MarkdownArtifact content={trimmed} />;
	}
	const lineCount = trimmed.split(/\r\n|\r|\n/).length;
	const preview = trimmed.slice(0, 900);
	return (
		<div className="rounded-md border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] p-2.5">
			<div className="mb-2 flex min-w-0 items-center gap-2 text-xs text-[var(--inno-text-muted)]">
				<FileCode2 size={14} className="shrink-0 text-[var(--inno-accent)]" />
				<span className="min-w-0 flex-1 truncate">{t("chat.longContentCollapsed", "内容较长，已折叠以保持页面流畅")}</span>
				<span className="shrink-0 tabular-nums">{lineCount} {t("preview.streamingLines", "行")}</span>
			</div>
			{expanded ? (
				<div className="max-h-[60vh] overflow-auto rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] p-2">
					<MarkdownArtifact content={trimmed} />
				</div>
			) : (
				<pre className="max-h-36 overflow-hidden whitespace-pre-wrap break-words font-mono text-[length:var(--inno-font-size-micro)] leading-relaxed text-[var(--inno-text-muted)] [overflow-wrap:anywhere]">
					{preview}
					{trimmed.length > preview.length ? "\n\n…" : ""}
				</pre>
			)}
			<button
				type="button"
				aria-expanded={expanded}
				className="mt-2 rounded-md border border-[var(--inno-border)] px-2.5 py-1 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface)] hover:text-[var(--inno-text)]"
				onClick={() => setExpanded((v) => !v)}
			>
				{expanded ? t("chat.collapseFullContent", "收起完整内容") : t("chat.expandFullContent", "展开完整内容")}
			</button>
		</div>
	);
}

/** Keep a completed questionnaire anchored where its tool call interrupted the
 * assistant text. Session history merges the text before and after a tool call
 * into one message, so rendering every tool above the message moves the card
 * away from the point at which the learner originally answered it. */
const EMPTY_QUESTIONNAIRES: AnsweredQuestionnaireView[] = [];

const AssistantTimelineContent = memo(function AssistantTimelineContent({ content, questionnaires }: { content: string; questionnaires: AnsweredQuestionnaireView[] }) {
	const timeline = buildAnsweredQuestionnaireTimeline(content, questionnaires);
	return (
		<>
			{timeline.entries.map(({ tool, questionnaire, restored, createdAt, before }) => (
				<Fragment key={tool.toolCallId}>
					<AssistantContent content={before} />
					<div className="my-2">
						<AnsweredQuestionCard questionnaire={questionnaire} restored={restored} createdAt={createdAt} collapsible />
					</div>
				</Fragment>
			))}
			<AssistantContent content={timeline.tail} />
		</>
	);
});

export const MessageBubble = memo(function MessageBubble({ message, showChannel, collapseUserToFirstLine = false, availableModels, taskProcessDisplay, onCancelPendingSteer, resolveAttachmentUrl, onOpenAttachment, onOpenSkill, resolveSkillLabel, onOpenSession, onOpenMcp, onInspectSubagent, subagentOverview, onEdit, showRetry, showActions = true, restoredQuestionContext = false, resumedQuestionTurn = false, hidePreloadedSkills = false, interruptedAt, prependedTraceSteps, cancelledQuestions, answeredQuestionnaires: suppliedQuestionnaires, animateEntry = true, animateStreamingText = true, liveBodies = false, animateSettleOnMount = false, renderSettledSteers = false, isStreaming = false, isQueued = false, pendingQuestion, trailingCard, resultContent, onRetry }: {
	message: ChatMessage;
	showChannel?: boolean;
	/** Render user messages as their first line only (job-prompt turns in
	 *  scheduler-born conversations). Full text stays on hover. */
	collapseUserToFirstLine?: boolean;
	/** Configured model list used to resolve display names and thinking labels
	 *  for persisted modelSwitch dividers without coupling this module to stores. */
	availableModels?: readonly InnoModelInfo[];
	/** Controls whether settled process timelines default to summary collapse or stay expanded. */
	taskProcessDisplay?: TaskProcessDisplay;
	/** Callback for withdrawing an unconsumed mid-turn steer bubble. */
	onCancelPendingSteer?: (steerId: string) => Promise<boolean> | boolean;
	/** Optional URL resolver for attachment chips (workspace raw link). Kept as
	 *  a prop so this module stays store/api-free for showcase replay. */
	resolveAttachmentUrl?: AttachmentUrlResolver;
	/** Prefer the host app's workspace preview when available. */
	onOpenAttachment?: AttachmentOpenHandler;
	/** Open the right-side skill detail panel for a sent skill bubble. */
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
	/** Switch to a referenced historical conversation when its bubble is clicked. */
	onOpenSession?: (sessionId: string) => void;
	/** Open MCP settings when a sent MCP bubble is clicked. */
	onOpenMcp?: (serverName: string) => void;
	onInspectSubagent?: SubagentCardProps["onInspect"];
	subagentOverview?: SubagentSessionOverview | null;
	/** Restore a persisted Web user message and branch from that turn. */
	onEdit?: (message: ChatMessage) => void;
	/** Show the retry action in this message's action row. */
	showRetry?: boolean;
	/** Hide actions for assistant fragments that are not the last message in a turn. */
	showActions?: boolean;
	restoredQuestionContext?: boolean;
	resumedQuestionTurn?: boolean;
	/** Hide preloaded skill counts ("已预载 N 个技能") on non-first turns of a conversation. */
	hidePreloadedSkills?: boolean;
	/** Preceding interruption timestamp when merged from a cold-start question turn. */
	interruptedAt?: string | number;
	/** Preceding trace steps merged from an interrupted question turn. */
	prependedTraceSteps?: ChatTraceStep[];
	cancelledQuestions?: CancelledQuestion[];
	/** Optional whole-turn questionnaire views when a trace represents several assistant records. */
	answeredQuestionnaires?: AnsweredQuestionnaireView[];
	/** Play the bubble entrance fade. Disabled only for the assistant record
	 *  that mounts the instant a live stream finishes. */
	animateEntry?: boolean;
	animateStreamingText?: boolean;
	/** Keep the live stream's markdown DOM shape for text bodies so the
	 *  finalize swap does not relayout the content. */
	liveBodies?: boolean;
	/** Play the live-to-settled collapse animation when mounting directly into settled state. */
	animateSettleOnMount?: boolean;
	/** Render steered user bubbles inside AgentTraceTimeline for shared-element collapse/expand glide. */
	renderSettledSteers?: boolean;
	/** Active streaming turn rendered in place; settles into the canonical
	 *  assistant bubble without unmounting the prose DOM tree. */
	isStreaming?: boolean;
	isQueued?: boolean;
	/** Live interactive question card anchored inside the active trace timeline. */
	pendingQuestion?: {
		questionId: string;
		restored?: boolean;
		card: ReactNode;
	};
	/** Extra trailing card (e.g. permission approval) rendered at the end of a live turn. */
	trailingCard?: ReactNode;
	/** Final assistant deliverables, above the message's time and actions. */
	resultContent?: ReactNode;
	onRetry?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
	const { copied, copyText } = useCopyText();
	const answeredQuestionnaires = useMemo(() => {
		if (suppliedQuestionnaires) return suppliedQuestionnaires;
		if (!message.tools?.length) return EMPTY_QUESTIONNAIRES;
		const derived = message.tools.flatMap((tool): AnsweredQuestionnaireView[] => {
			const questionnaire = answeredQuestionnaireFromTool(tool);
			return questionnaire ? [{ tool, questionnaire }] : [];
		});
		return derived.length ? derived : EMPTY_QUESTIONNAIRES;
	}, [message.tools, suppliedQuestionnaires]);
	const terminalState = useMemo(
		() => traceTerminalState(message.traceEvents, message.stopReason, message.error),
		[message.error, message.stopReason, message.traceEvents],
	);
	const traceSteps = useMemo(() => {
		if (message.role === "user") return [];
		let baseSteps: ChatTraceStep[];
		if (message.trace?.length) baseSteps = message.trace;
		else if (message.traceEvents?.length) {
			const steps = traceStepsFromEvents(message.traceEvents);
			baseSteps = terminalState?.status === "unknown" ? steps : finalizeTraceSteps(steps);
		} else {
			const recordedStream = traceStepsFromRecordedStream(message);
			baseSteps = recordedStream?.length
				? recordedStream
				: traceStepsFromLegacy(message.content, message.thinking, message.tools);
		}
		const combined = prependedTraceSteps?.length ? [...prependedTraceSteps, ...baseSteps] : baseSteps;
		return hidePreloadedSkills
			? combined.filter((step) => !(step.kind === "skill" && step.skillState === "loaded"))
			: combined;
	}, [hidePreloadedSkills, message.role, message.content, message.thinking, message.tools, message.trace, message.traceEvents, prependedTraceSteps, terminalState]);
	const hasTraceError = traceSteps.some((step) => step.kind === "error");
	const messageTime = formatMessageTime(message.timestamp, t, i18n?.language);

	if (message.role === "user") {
		const restoredQuestion = readRestoredQuestionPrompt(message.content);
		if (restoredQuestion) return <AnsweredQuestionCard questionnaire={restoredQuestion.questionnaire} restored createdAt={restoredQuestion.createdAt} collapsible />;
		const hasAttachments = hasAnyAttachments(message.attachments);
		const collapseContent = collapseUserToFirstLine || message.channel === "scheduler";
		const canEdit = Boolean(
			onEdit
			&& message.entryId
			&& (message.content.trim() || hasAttachments)
			&& !message.images?.length
			&& (!message.channel || message.channel === "web"),
		);
		const userBubble = (
			<motion.div
				className="flex justify-end"
				initial={animateEntry ? { opacity: 0 } : false}
				animate={{ opacity: 1 }}
				transition={{ duration: 0.25, ease: "easeOut" }}
			>
				<div className="inno-message-wrap group/msg relative w-fit max-w-[min(70%,38rem)] @max-[42rem]/conversation-stage:max-w-[88%] [@media(pointer:coarse)]:mb-6">
					<div className="inno-message inno-user-message whitespace-pre-wrap break-words rounded-[20px_20px_6px_20px] bg-[var(--inno-user-bubble-bg)] px-4 py-3 text-sm leading-[1.75] text-[var(--inno-text)] shadow-none">
						{showChannel && message.channel ? (
							<div className="mb-1 flex justify-end"><ChannelBadge channel={message.channel} /></div>
						) : null}
						{message.images?.length ? (
							<div className="mb-2 flex flex-wrap gap-1.5">
								{message.images.map((img, i) => (
									<img
										key={i}
										src={img.previewUrl}
										alt="attached"
										className="max-h-48 max-w-full cursor-zoom-in rounded object-contain"
										onClick={() => setLightboxSrc(img.previewUrl)}
									/>
								))}
							</div>
						) : null}
						{lightboxSrc ? <ImageLightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} /> : null}
						<UserMessageContent
							content={message.content}
							attachments={message.attachments}
							resolveUrl={resolveAttachmentUrl}
							onOpenFile={onOpenAttachment}
							onOpenSkill={onOpenSkill}
							resolveSkillLabel={resolveSkillLabel}
							onOpenSession={onOpenSession}
							onOpenMcp={onOpenMcp}
							collapseToFirstLine={collapseContent}
						/>
					</div>
					<div className={USER_MESSAGE_ACTIONS_CLASS}>
						{messageTime ? (
							<time dateTime={new Date(message.timestamp).toISOString()}>{messageTime}</time>
						) : null}
						{canEdit ? (
							<IconButton
								size="xs"
								className={`${MESSAGE_ACTION_BUTTON_CLASS} inno-message-action--edit [[data-edit-disabled=true]_&]:hidden`}
								title={t("chat.editAndResend")}
								aria-label={t("chat.editAndResend")}
								onClick={() => onEdit?.(message)}
							>
								<Pencil size={13} />
							</IconButton>
						) : null}
						<IconButton
							size="xs"
							className={MESSAGE_ACTION_BUTTON_CLASS}
							title={copied ? t("common.copied") : t("common.copy")}
							aria-label={copied ? t("common.copied") : t("common.copy")}
							onClick={() => { void copyText(message.content); }}
						>
							{copied ? <Check size={14} /> : <Copy size={14} />}
						</IconButton>
						{showRetry && onRetry ? (
							<IconButton
								size="xs"
								className={MESSAGE_ACTION_BUTTON_CLASS}
								title={t("chat.retryLast")}
								aria-label={t("chat.retryLast")}
								onClick={onRetry}
							>
								<RotateCcw size={14} />
							</IconButton>
						) : null}
					</div>
				</div>
			</motion.div>
		);
		if (!message.modelSwitch) return userBubble;
		return (
			<div className="flex flex-col gap-3">
				<ModelSwitchDivider notice={message.modelSwitch} models={availableModels} animateEntry={animateEntry} />
				{userBubble}
			</div>
		);
	}

	// Let assistant messages span the full conversation lane (100% width) so
	// plain-text replies match live streaming and trace-backed replies without
	// width reflow on completion.
	const hasCancelledQuestions = Boolean(cancelledQuestions?.length);
	// A non-streaming turn that stopped at `stopReason: "toolUse"` with no explicit
	// `done` event, no prose reply, and no steer/question continuation was interrupted
	// mid-tool-call (e.g. server restart) rather than completed.
	const normalizedStop = message.stopReason?.trim().toLowerCase().replace(/[\s-]+/g, "_");
	const hasExplicitDone = Boolean(message.traceEvents?.some((record) => record.event?.type === "done"));
	const isUnfinishedToolUseTurn = !isStreaming
		&& (normalizedStop === "tool_use" || normalizedStop === "tooluse")
		&& !hasExplicitDone
		&& !message.content.trim()
		&& !renderSettledSteers
		&& !restoredQuestionContext;
	const isInterruptedToolTurn = isUnfinishedToolUseTurn && !hasCancelledQuestions;
	const effectiveTerminalState = isUnfinishedToolUseTurn
		? UNKNOWN_TERMINAL_STATE
		: terminalState;
	const effectiveInterruptedAt = interruptedAt
		?? (pendingQuestion?.restored || isInterruptedToolTurn ? (message.traceFinishedAt ?? message.timestamp) : undefined);
	const foldOriginalQuestionStatus = !isStreaming && (!effectiveTerminalState || effectiveTerminalState.status === "unknown")
		&& (restoredQuestionContext || hasCancelledQuestions || Boolean(pendingQuestion?.restored));
	// Live messages always use the trace renderer, so only scan settled
	// messages for interleaved process records.
	const useTraceRenderer = isStreaming || liveBodies || resumedQuestionTurn
		|| effectiveTerminalState?.status === "aborted"
		|| Boolean(pendingQuestion || foldOriginalQuestionStatus || isInterruptedToolTurn)
		|| hasVisibleTraceSteps(traceSteps.filter((step) => step.kind !== "progress" && step.kind !== "answer"));
	// Live turns usually reserve room for the settled action row. A dismissed
	// question leaves its trace step but no answer card, so keep the space
	// collapsed while the reply continues, just as when the question was open.
	const showAssistantActions = showActions && !pendingQuestion;
	const reserveLiveActions = isStreaming && !message.trace?.some((step) =>
		step.questionId && !answeredQuestionnaires.some(({ tool }) => tool.toolCallId === step.toolCallId));
	const reserveAssistantActions = !pendingQuestion && (showActions || reserveLiveActions);
	const assistantActions = showAssistantActions ? (
		<>
			{(message.content.trim() || !hasCancelledQuestions) ? (
				<IconButton
					size="xs"
					className={MESSAGE_ACTION_BUTTON_CLASS}
					title={copied ? t("common.copied") : t("common.copy")}
					aria-label={copied ? t("common.copied") : t("common.copy")}
					onClick={() => { void copyText(message.content); }}
				>
					{copied ? <Check size={14} /> : <Copy size={14} />}
				</IconButton>
			) : null}
			{showRetry && onRetry ? (
				<IconButton
					size="xs"
					className={MESSAGE_ACTION_BUTTON_CLASS}
					title={t("chat.retryLast")}
					aria-label={t("chat.retryLast")}
					onClick={onRetry}
				>
					<RotateCcw size={14} />
				</IconButton>
			) : null}
		</>
	) : null;
	if (!isStreaming && !message.error && !hasCancelledQuestions && (message.notificationKind === "btw" || message.content.startsWith("📌 旁注问答"))) {
		return <BtwBroughtBackRecord content={message.content} time={messageTime} animateEntry={animateEntry} />;
	}
	// Render completed compaction receipts as a centered divider pill even when
	// legacy traces.json still attaches a trace sidecar to the message (matching btw).
	if (!isStreaming && !message.error && !hasCancelledQuestions && message.notificationKind === "compaction") {
		let compactionText = message.content;
		if (!compactionText.includes(" · ")) {
			const startedMs = parseTraceTime(message.traceStartedAt);
			const finishedMs = parseTraceTime(message.traceFinishedAt);
			if (startedMs !== undefined && finishedMs !== undefined && finishedMs >= startedMs) {
				const durationLabel = formatDuration(finishedMs - startedMs, t);
				if (durationLabel) {
					compactionText = `${compactionText.replace(/。$/, "")} · ${durationLabel}`;
				}
			}
		}
		return (
			<motion.div
				className="flex justify-center"
				initial={animateEntry ? { opacity: 0 } : false}
				animate={{ opacity: 1 }}
				transition={{ duration: 0.22, ease: "easeOut" }}
			>
				<div className="inno-compaction-divider flex items-center gap-2.5 w-full my-1 text-xs text-inno-text-subtle before:content-[''] before:flex-1 before:h-px before:bg-inno-border after:content-[''] after:flex-1 after:h-px after:bg-inno-border" role="status">
					<span className="text-center">{compactionText}</span>
				</div>
			</motion.div>
		);
	}
	// In-app scheduled reminders now render exclusively in the global NoticeHost
	// banner rather than inside chat transcripts; hide legacy persisted cards.
	if (message.notificationKind === "scheduler") {
		return null;
	}
	return (
		<motion.div
			className="flex justify-start"
			initial={animateEntry ? { opacity: 0 } : false}
			animate={{ opacity: 1 }}
			transition={{ duration: 0.25, ease: "easeOut" }}
		>
			<div className={`inno-message inno-assistant-message group/msg relative min-w-0 [@media(pointer:coarse)]:mb-7 ${useTraceRenderer ? "inno-trace-assistant-message w-full max-w-none! p-0!" : "w-full max-w-full"} ${reserveAssistantActions ? "" : "inno-assistant-message--no-actions mb-0"} overflow-visible px-0 py-0 text-sm leading-[25px] text-[var(--inno-text)] [html[data-ui-scale=compact]_&]:leading-[23px]`}>
				{showChannel && message.channel ? (
					<div className="mb-1"><ChannelBadge channel={message.channel} /></div>
				) : null}
				{useTraceRenderer ? (
					<div className="inno-trace-shell w-full min-w-0">
						<AgentTraceTimeline
							steps={traceSteps}
							isSending={isStreaming}
							isQueued={isQueued}
							startedAt={message.traceStartedAt}
							finishedAt={message.traceFinishedAt}
							error={message.error}
							terminalState={isStreaming ? undefined : effectiveTerminalState ?? (foldOriginalQuestionStatus ? { status: "unknown" } : undefined)}
							foldOriginalQuestionStatus={foldOriginalQuestionStatus}
							resumedQuestionTurn={resumedQuestionTurn}
							questionCancelled={hasCancelledQuestions}
							interruptedAt={effectiveInterruptedAt}
							showText
							liveBodies={liveBodies}
							animateSettleOnMount={animateSettleOnMount}
							renderSettledSteers={renderSettledSteers}
							animateStreamingText={animateStreamingText}
							fallbackText={message.content}
							answeredQuestionnaires={answeredQuestionnaires}
							pendingQuestion={pendingQuestion}
							trailingCard={trailingCard}
							resolveAttachmentUrl={resolveAttachmentUrl}
							onOpenAttachment={onOpenAttachment}
							onOpenSkill={onOpenSkill}
							resolveSkillLabel={resolveSkillLabel}
							onOpenSession={onOpenSession}
							onOpenMcp={onOpenMcp}
							onInspectSubagent={onInspectSubagent}
							subagentOverview={subagentOverview}
							taskProcessDisplay={taskProcessDisplay}
							onCancelPendingSteer={onCancelPendingSteer}
						/>
					</div>
				) : (
					<AssistantTimelineContent content={message.content} questionnaires={answeredQuestionnaires} />
				)}
				{message.error && !hasTraceError && !useTraceRenderer ? (
					<div className={message.content.trim() ? "mt-2" : ""}>
						<ErrorBlock error={message.error} />
					</div>
				) : null}
				{cancelledQuestions?.length ? (
					<div className={`mt-2 space-y-2 ${resultContent ? "" : "pb-3"}`}>
						{cancelledQuestions.map((question) => <CancelledQuestionCard key={question.questionId} question={question} />)}
					</div>
				) : null}
				{/* The action row is positioned at this bubble's bottom; cards outside
				    the bubble previously appeared below its time instead of above it. */}
				{resultContent}
				{showAssistantActions ? <div className={ASSISTANT_MESSAGE_ACTIONS_CLASS}>
					{assistantActions}
					{messageTime ? (
						<time dateTime={new Date(message.timestamp).toISOString()}>{messageTime}</time>
					) : null}
				</div> : null}
			</div>
		</motion.div>
	);
});
