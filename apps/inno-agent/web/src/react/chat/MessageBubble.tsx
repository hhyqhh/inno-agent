import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { localizedRequestError } from "./trace-format.js";
import type { TFunction } from "i18next";
import { AlertTriangle, BellRing, ChevronRight, FileCode2, History, BookmarkPlus, BookOpen, Check, Copy, MessageCircleQuestion, Pencil, RotateCcw, TerminalSquare } from "lucide-react";
import type { AttachmentBinding, AttachmentRef, CancelledQuestion, ChatMessage, ChatToolRecord, ChatTraceStep } from "../../types/chat.js";
import { splitContentByBindings } from "../../utils/attachment-render.js";
import { answeredQuestionnaireFromTool, buildAnsweredQuestionnaireTimeline, readRestoredQuestionPrompt } from "../../utils/questionnaire.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { KIND_LABEL_KEYS } from "./smart-input/kinds.js";
import { computeSmartPanelPosition } from "./smart-input/drag-utils.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { MarkdownFullscreenDialog } from "../markdown/shared.js";
import { AnsweredQuestionCard, CancelledQuestionCard } from "./AnsweredQuestionCard.js";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { skillMessageFromContent } from "./skill-message-collapse.js";
import { parseAgentCommandMessage, type AgentCommandMessage } from "./agent-command-message.js";
import { PopoverSurface } from "../ui/PopoverSurface.js";
import { IconButton, Popover, PopoverContent, PopoverTrigger, Tooltip } from "../ui/index.js";
import { AgentTraceTimeline } from "./AgentTraceTimeline.js";
import { finalizeTraceSteps, hasVisibleTraceSteps, traceStepsFromEvents, traceStepsFromLegacy, traceTerminalState } from "../../utils/chat-trace.js";

// Pure, props-driven chat rendering components. This module must NOT import
// stores or the api/ layer — apps/showcase reuses it to replay recorded
// sessions, so everything here renders from props alone.

const LONG_ASSISTANT_CHARS = 6000;
const LONG_ASSISTANT_LINES = 140;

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
	qq: "bg-cyan-50 text-cyan-500",
	wechat: "bg-lime-50 text-lime-500",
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
		<span className={`inline-block rounded px-1.5 py-0.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-tight ring-1 ring-black/5 ${CHANNEL_BADGE_CLASS[channel] ?? "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]"}`}>
			{label}
		</span>
	);
}

function AgentCommandIcon({ command }: { command: string }) {	if (command.startsWith("skill:")) {
		return (
			<svg className="inno-smart-agent-mark" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<path d="m13 2-10 12h9l-1 8 10-12h-9z" />
			</svg>
		);
	}
	if (command === "recall") return <History size={12} aria-hidden="true" />;
	if (command === "remember") return <BookmarkPlus size={12} aria-hidden="true" />;
	if (command === "wiki") return <BookOpen size={12} aria-hidden="true" />;
	return <TerminalSquare size={12} aria-hidden="true" />;
}

function AgentCommandMessageContent({ command, args, onOpenSkill }: AgentCommandMessage & { onOpenSkill?: (skillName: string) => void }) {
	const { t } = useTranslation();
	const displayName = command.startsWith("skill:")
		? command.slice("skill:".length)
		: command === "recall"
			? t("chat.smartInput.agentCommandRecall", "回顾对话")
				: command === "remember"
					? t("chat.smartInput.agentCommandRemember", "记忆信息")
					: command === "wiki"
						? t("chat.smartInput.agentCommandWiki", "查阅知识库")
						: command;
	const hint = command === "recall"
		? t("chat.smartInput.agentCommandRecallHint", "查找并回顾以前的对话")
		: command === "remember"
			? t("chat.smartInput.agentCommandRememberHint", "将关于你的信息保存到记忆中")
			: command === "wiki"
				? t("chat.smartInput.agentCommandWikiHint", "在知识库中查找相关资料")
				: "";

	const skillName = command.startsWith("skill:") ? command.slice("skill:".length) : "";
	const bubbleClassName = "inno-smart-ref-word inno-smart-agent-ref-bubble inno-smart-agent-surface";
	const chipContent = (
		<>
			<AgentCommandIcon command={command} />
			<span className="inno-smart-agent-ref-name">{displayName}</span>
		</>
	);

	return (
		<span className="inno-smart-ref-inline inno-smart-agent-ref-content">
			{skillName && onOpenSkill ? (
				<button type="button" className={bubbleClassName} onClick={() => onOpenSkill(skillName)}>
					{chipContent}
				</button>
			) : skillName ? (
				<span className={bubbleClassName}>{chipContent}</span>
			) : (
				<Tooltip label={hint || displayName} tier="passive"><span className={bubbleClassName}>{chipContent}</span></Tooltip>
			)}
			{args ? <span className="inno-smart-agent-ref-args">{args}</span> : null}
		</span>
	);
}

function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
	const { t } = useTranslation();
	// Use the same titlebar reservation as the other fullscreen viewers; the
	// previous top-4 close button overlapped native macOS window chrome.
	return (
		<MarkdownFullscreenDialog open title={t("markdown.imagePreview", "图片预览")} closeLabel={t("markdown.exitFullscreen", "退出全屏")} onClose={onClose}>
			<div className="inno-fullscreen-image" onClick={onClose}>
				<img
					src={src}
					alt={t("markdown.imagePreview", "图片预览")}
					onClick={(e) => e.stopPropagation()}
				/>
			</div>
		</MarkdownFullscreenDialog>
	);
}

/**
 * Collapsible red-tinted block for surfacing backend / model API errors
 * (e.g. HTTP 413 when the context is too long). Shows a short headline by
 * default and reveals the full backend message when expanded, so users know
 * something failed instead of seeing a silent dead end.
 */
export type AttachmentUrlResolver = (file: AttachmentRef) => string | undefined;
export type AttachmentOpenHandler = (file: AttachmentRef) => void;

function AttachmentFileChip({ file, resolveUrl, onOpenFile }: {
	file: AttachmentRef;
	resolveUrl?: AttachmentUrlResolver;
	onOpenFile?: AttachmentOpenHandler;
}) {
	const url = resolveUrl?.(file);
	const inner = (
		<>
			<FileTypeIcon kind={file.kind} size={14} />
			<FileName name={file.path} className="min-w-0 flex-1" />
		</>
	);
	const className = "inno-smart-ref-chip";
	if (onOpenFile) {
		return <Tooltip label={file.path} tier="passive"><button type="button" className={className} onClick={() => onOpenFile(file)}>{inner}</button></Tooltip>;
	}
	return url
		? <Tooltip label={file.path} tier="passive"><a className={className} href={url} target="_blank" rel="noreferrer">{inner}</a></Tooltip>
		: <Tooltip label={file.path} tier="passive"><span className={className}>{inner}</span></Tooltip>;
}

/** Read-only hover panel for a sent bubble: bound files with source + path.
 *  Mirrors the composer status panel's look, but every action is removed. */
function SentBindingPanel({ binding, anchor, onOpenFile }: { binding: AttachmentBinding; anchor: HTMLElement | null; onOpenFile?: AttachmentOpenHandler }) {
	const { t } = useTranslation();
	const panelRef = useRef<HTMLDivElement | null>(null);

	// Reposition on layout/scroll/resize events instead of spinning an idle
	// 60fps requestAnimationFrame loop while the panel is stationary.
	useLayoutEffect(() => {
		if (!anchor) return;
		const width = 260;
		const position = () => {
			const el = panelRef.current;
			if (!el) return;
			if (!anchor.isConnected) {
				el.style.display = "none";
				return;
			}
			const rect = anchor.getBoundingClientRect();
			const pos = computeSmartPanelPosition(
				rect,
				{ width, height: el.offsetHeight },
				{ width: window.innerWidth, height: window.innerHeight },
				6,
				8,
			);
			el.style.left = `${pos.left}px`;
			el.style.top = `${pos.top}px`;
		};
		position();
		const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
		const observed = new Set<Element>();
		const conversationContent = anchor.closest<HTMLElement>("[data-conversation-content]");
		const scrollContainer = anchor.closest<HTMLElement>(".inno-chat-scroll");
		for (const target of [panelRef.current, anchor, conversationContent, scrollContainer]) {
			if (!target || observed.has(target)) continue;
			observed.add(target);
			resizeObserver?.observe(target);
		}
		window.addEventListener("resize", position);
		document.addEventListener("scroll", position, true);
		return () => {
			resizeObserver?.disconnect();
			window.removeEventListener("resize", position);
			document.removeEventListener("scroll", position, true);
		};
	}, [anchor]);

	if (!anchor) return null;
	const initialRect = anchor.getBoundingClientRect();
	const width = 260;
	const initialPos = computeSmartPanelPosition(
		initialRect,
		{ width, height: 180 },
		{ width: window.innerWidth, height: window.innerHeight },
		6,
		8,
	);

	return createPortal(
		<PopoverSurface
			ref={panelRef}
			className="inno-smart-panel inno-smart-panel--readonly"
			style={{
				left: initialPos.left,
				top: initialPos.top,
				width,
			}}
			role="tooltip"
		>
			<div className="inno-smart-panel-title">
				{t("chat.smartInput.boundFilesTitle", "「{{word}}」绑定的文件（{{count}}）", { word: binding.word, count: binding.files.length })}
			</div>
			<div className="inno-smart-panel-list">
				{binding.files.map((file) => {
					const row = (
						<>
							<FileTypeIcon kind={file.kind} size={14} />
							<FileName name={file.path} className="inno-smart-panel-name" title={file.path} />
							<span className="inno-smart-src-tag">
								{file.source === "workspace" ? t("chat.smartInput.sourceWorkspace", "工作区") : t("chat.smartInput.sourceUpload", "本地")}
							</span>
						</>
					);
					return onOpenFile
						? <button key={file.path} type="button" className="inno-smart-panel-row w-full text-left" onClick={() => onOpenFile(file)}>{row}</button>
						: <div key={file.path} className="inno-smart-panel-row">{row}</div>;
				})}
			</div>
			<div className="inno-smart-panel-caption">
				{t("chat.smartInput.kindLabel", "类型")}: {t(KIND_LABEL_KEYS[binding.files[0]?.kind ?? "file"])}
				{" · "}
				{t("chat.smartInput.sentReadonly", "已随消息发送 · 只读")}
			</div>
		</PopoverSurface>,
		document.body,
	);
}

/**
 * Renders a sent user message with inline binding bubbles: the recorded word
 * occurrence is replaced by a word pill, loose attachments render as a chip
 * row, and bound files remain available from the read-only hover panel.
 */
function UserAttachmentContent({ content, attachments, resolveUrl, onOpenFile }: {
	content: string;
	attachments: NonNullable<ChatMessage["attachments"]>;
	resolveUrl?: AttachmentUrlResolver;
	onOpenFile?: AttachmentOpenHandler;
}) {
	const { t } = useTranslation();
	const { segments, unplaced } = useMemo(
		() => splitContentByBindings(content, attachments.bindings),
		[content, attachments.bindings],
	);
	const [hovered, setHovered] = useState<{ binding: AttachmentBinding; anchor: HTMLElement } | null>(null);
	const openTimer = useRef<number | null>(null);
	const closeTimer = useRef<number | null>(null);

	useEffect(() => () => {
		if (openTimer.current) window.clearTimeout(openTimer.current);
		if (closeTimer.current) window.clearTimeout(closeTimer.current);
	}, []);

	const showBinding = (binding: AttachmentBinding, event: React.MouseEvent) => {
		if (closeTimer.current) window.clearTimeout(closeTimer.current);
		const anchor = event.currentTarget as HTMLElement;
		if (hovered?.binding === binding) return;
		if (openTimer.current) window.clearTimeout(openTimer.current);
		openTimer.current = window.setTimeout(() => setHovered({ binding, anchor }), 300);
	};
	const scheduleHide = () => {
		if (openTimer.current) window.clearTimeout(openTimer.current);
		if (closeTimer.current) window.clearTimeout(closeTimer.current);
		closeTimer.current = window.setTimeout(() => setHovered(null), 260);
	};

	const renderBinding = (binding: AttachmentBinding) => (
		<span
			key={`${binding.word}-${binding.wordIndex}`}
			className="inno-smart-ref-inline"
			onMouseEnter={(event) => showBinding(binding, event)}
			onMouseLeave={scheduleHide}
		>
			<span className="inno-smart-ref-word inno-smart-file-ref-bubble">
					<FileTypeIcon kind={binding.files[0]?.kind ?? "file"} size={13} />
				{binding.word}
			</span>
		</span>
	);

	const looseRow = attachments.loose.length > 0 ? (
		<div className="mt-1.5 flex flex-wrap gap-1.5">
			{attachments.loose.map((file) => <AttachmentFileChip key={file.path} file={file} resolveUrl={resolveUrl} onOpenFile={onOpenFile} />)}
		</div>
	) : null;

	const trailingBindings = unplaced.length > 0 ? (
		<div className="mt-1.5 flex flex-wrap gap-1.5">
			{unplaced.map(renderBinding)}
		</div>
	) : null;

	return (
		<>
			{segments.map((segment, index) =>
				segment.kind === "text"
					? <Fragment key={index}>{segment.text}</Fragment>
					: renderBinding(segment.binding),
			)}
			{looseRow}
			{trailingBindings}
			{hovered ? (
				<span onMouseEnter={() => { if (closeTimer.current) window.clearTimeout(closeTimer.current); }} onMouseLeave={scheduleHide}>
					<SentBindingPanel binding={hovered.binding} anchor={hovered.anchor} onOpenFile={onOpenFile} />
				</span>
			) : null}
		</>
	);
}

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
	if (date >= startOfWeek) return `${formatWeekday(date, language)} ${time}`;
	const withYear = date.getFullYear() !== now.getFullYear();
	return `${formatDayLabel(date, language, withYear)} ${time}`;
}

function formatWeekday(date: Date, language?: string): string {
	return new Intl.DateTimeFormat(language || undefined, { weekday: "short" }).format(date);
}

function formatDayLabel(date: Date, language: string | undefined, withYear: boolean): string {
	return new Intl.DateTimeFormat(language || undefined, {
		year: withYear ? "numeric" : undefined,
		month: (language ?? "").toLowerCase().startsWith("zh") ? "long" : "short",
		day: "numeric",
	}).format(date);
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

export function ToolRecordDetails({ tool, className }: { tool: ChatToolRecord; className: string }) {	const [open, setOpen] = useState(false);
	const detail = useMemo(() => {
		if (!open) return "";
		return JSON.stringify({
			args: tool.args,
			result: tool.result,
		}, null, 2);
	}, [open, tool.args, tool.result]);

	return (
		<details className={className} onToggle={(e) => setOpen(e.currentTarget.open)}>
			<summary className={tool.isError ? "cursor-pointer break-words text-[var(--inno-danger)] [overflow-wrap:anywhere]" : "cursor-pointer break-words text-[var(--inno-text-muted)] [overflow-wrap:anywhere]"}>
				{tool.toolName}
			</summary>
			{open ? (
				<pre className="mt-1 max-h-40 max-w-full overflow-auto whitespace-pre-wrap break-words font-mono text-[length:var(--inno-font-size-micro)] [overflow-wrap:anywhere]">{detail}</pre>
			) : null}
		</details>
	);
}

export const MessageBubble = memo(function MessageBubble({ message, showChannel, collapseUserToFirstLine = false, resolveAttachmentUrl, onOpenAttachment, onOpenSkill, onEdit, showRetry, showActions = true, restoredQuestionContext = false, resumedQuestionTurn = false, interruptedAt, prependedTraceSteps, cancelledQuestions, answeredQuestionnaires: suppliedQuestionnaires, animateEntry = true, animateStreamingText = true, liveBodies = false, isStreaming = false, isQueued = false, pendingQuestion, trailingCard, resultContent, onRetry }: {
	message: ChatMessage;
	showChannel?: boolean;
	/** Render user messages as their first line only (job-prompt turns in
	 *  scheduler-born conversations). Full text stays on hover. */
	collapseUserToFirstLine?: boolean;
	/** Optional URL resolver for attachment chips (workspace raw link). Kept as
	 *  a prop so this module stays store/api-free for showcase replay. */
	resolveAttachmentUrl?: AttachmentUrlResolver;
	/** Prefer the host app's workspace preview when available. */
	onOpenAttachment?: AttachmentOpenHandler;
	/** Open the right-side skill detail panel for a sent skill bubble. */
	onOpenSkill?: (skillName: string) => void;
	/** Restore a persisted Web user message and branch from that turn. */
	onEdit?: (message: ChatMessage) => void;
	/** Show the retry action in this message's action row. */
	showRetry?: boolean;
	/** Hide actions for assistant fragments that are not the last message in a turn. */
	showActions?: boolean;
	restoredQuestionContext?: boolean;
	resumedQuestionTurn?: boolean;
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
	const [copied, setCopied] = useState(false);
	const copyResetTimerRef = useRef<number | null>(null);
	const answeredQuestionnaires = useMemo(() => {
		if (suppliedQuestionnaires) return suppliedQuestionnaires;
		if (!message.tools?.length) return EMPTY_QUESTIONNAIRES;
		const derived = message.tools.flatMap((tool): AnsweredQuestionnaireView[] => {
			const questionnaire = answeredQuestionnaireFromTool(tool);
			return questionnaire ? [{ tool, questionnaire }] : [];
		});
		return derived.length ? derived : EMPTY_QUESTIONNAIRES;
	}, [message.tools, suppliedQuestionnaires]);
	const hasAnsweredQuestionnaire = answeredQuestionnaires.length > 0;
	const terminalState = useMemo(
		() => traceTerminalState(message.traceEvents, message.stopReason, message.error),
		[message.error, message.stopReason, message.traceEvents],
	);
	const traceSteps = useMemo(() => {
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
		return prependedTraceSteps?.length ? [...prependedTraceSteps, ...baseSteps] : baseSteps;
	}, [message.content, message.thinking, message.tools, message.trace, message.traceEvents, prependedTraceSteps, terminalState]);
	// When process records exist, the trace renderer owns the whole assistant
	// flow so text stays at its original position among thinking/tool rows.
	const hasTraceTimeline = hasVisibleTraceSteps(traceSteps.filter((step) => step.kind !== "progress" && step.kind !== "answer"));
	const hasTraceError = traceSteps.some((step) => step.kind === "error");
	const messageTime = formatMessageTime(message.timestamp, t, i18n?.language);

	useEffect(() => () => {
		if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
	}, []);

	const copyMessage = async () => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
		try {
			await navigator.clipboard.writeText(message.content);
			setCopied(true);
			if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
			copyResetTimerRef.current = window.setTimeout(() => {
				copyResetTimerRef.current = null;
				setCopied(false);
			}, 1600);
		} catch {
			// Clipboard access can be denied by the browser; leave the action quiet.
		}
	};

	if (message.role === "user") {
		const restoredQuestion = readRestoredQuestionPrompt(message.content);
		if (restoredQuestion) return <AnsweredQuestionCard questionnaire={restoredQuestion.questionnaire} restored createdAt={restoredQuestion.createdAt} collapsible />;
		const skillMessage = skillMessageFromContent(message.content);
		const agentCommandMessage = skillMessage
			? { command: `skill:${skillMessage.skillName}`, args: skillMessage.args }
			: parseAgentCommandMessage(message.content);
		const hasAttachments = Boolean(message.attachments && (message.attachments.bindings.length > 0 || message.attachments.loose.length > 0));
		const fullUserContent = message.content.trim();
		const collapseContent = (collapseUserToFirstLine || message.channel === "scheduler") && !skillMessage && !agentCommandMessage && !hasAttachments;
		const displayContent = collapseContent
			? (fullUserContent.split("\n", 1)[0] ?? fullUserContent)
			: fullUserContent;
		const canEdit = Boolean(
			onEdit
			&& message.entryId
			&& (message.content.trim() || hasAttachments)
			&& !message.images?.length
			&& (!message.channel || message.channel === "web"),
		);
		return (
			<motion.div
				className="flex justify-end"
				initial={animateEntry ? { opacity: 0 } : false}
				animate={{ opacity: 1 }}
				transition={{ duration: 0.25, ease: "easeOut" }}
			>
				<div className="inno-message-wrap group relative w-fit max-w-[min(70%,38rem)] max-md:max-w-[88%]">
					<div className="inno-message inno-user-message whitespace-pre-wrap break-words rounded-[20px_20px_6px_20px] bg-[var(--inno-user-bubble-bg)] px-[17px] py-[11px] text-sm leading-[1.65] text-[var(--inno-text)] shadow-none">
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
						{message.attachments && (message.attachments.bindings.length > 0 || message.attachments.loose.length > 0) ? (
							<UserAttachmentContent
								content={message.content.trim()}
								attachments={message.attachments}
								resolveUrl={resolveAttachmentUrl}
								onOpenFile={onOpenAttachment}
							/>
						) : agentCommandMessage ? (
							<AgentCommandMessageContent {...agentCommandMessage} onOpenSkill={onOpenSkill} />
						) : (
							<span title={displayContent !== fullUserContent ? message.content : undefined}>{displayContent}</span>
						)}
					</div>
					<div className="inno-message-actions">
						{messageTime ? (
							<time dateTime={new Date(message.timestamp).toISOString()}>{messageTime}</time>
						) : null}
						{canEdit ? (
							<IconButton
								size="xs"
								className="inno-message-action inno-message-action--edit"
								title={t("chat.editAndResend")}
								aria-label={t("chat.editAndResend")}
								onClick={() => onEdit?.(message)}
							>
								<Pencil size={13} />
							</IconButton>
						) : null}
						<IconButton
							size="xs"
							className="inno-message-action"
							title={copied ? t("common.copied") : t("common.copy")}
							aria-label={copied ? t("common.copied") : t("common.copy")}
							onClick={() => { void copyMessage(); }}
						>
							{copied ? <Check size={14} /> : <Copy size={14} />}
						</IconButton>
						{showRetry && onRetry ? (
							<IconButton
								size="xs"
								className="inno-message-action"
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
	}

	// Let assistant messages span the full conversation lane (100% width) so
	// plain-text replies match live streaming and trace-backed replies without
	// width reflow on completion.
	const hasCancelledQuestions = Boolean(cancelledQuestions?.length);
	const effectiveInterruptedAt = interruptedAt
		?? (pendingQuestion?.restored ? (message.traceFinishedAt ?? message.timestamp) : undefined);
	const foldOriginalQuestionStatus = !isStreaming && (!terminalState || terminalState.status === "unknown")
		&& (restoredQuestionContext || hasCancelledQuestions || Boolean(pendingQuestion?.restored));
	const useTraceRenderer = hasTraceTimeline || isStreaming || liveBodies || resumedQuestionTurn
		|| terminalState?.status === "aborted"
		|| Boolean(pendingQuestion || foldOriginalQuestionStatus);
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
					className="inno-message-action"
					title={copied ? t("common.copied") : t("common.copy")}
					aria-label={copied ? t("common.copied") : t("common.copy")}
					onClick={() => { void copyMessage(); }}
				>
					{copied ? <Check size={14} /> : <Copy size={14} />}
				</IconButton>
			) : null}
			{showRetry && onRetry ? (
				<IconButton
					size="xs"
					className="inno-message-action"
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
	if (!isStreaming && !useTraceRenderer && !message.error && !hasCancelledQuestions && message.notificationKind === "compaction") {
		return (
			<motion.div
				className="flex justify-center"
				initial={animateEntry ? { opacity: 0 } : false}
				animate={{ opacity: 1 }}
				transition={{ duration: 0.22, ease: "easeOut" }}
			>
				<div className="inno-compaction-divider" role="status">
					<span className="inno-compaction-pill">
						<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-success)]" aria-hidden="true" />
						<span>{message.content}</span>
					</span>
				</div>
			</motion.div>
		);
	}
	if (!isStreaming && !useTraceRenderer && !message.error && !hasCancelledQuestions && message.notificationKind === "scheduler") {
		return (
			<motion.div
				className="flex justify-start"
				initial={animateEntry ? { opacity: 0, y: 6 } : false}
				animate={{ opacity: 1, y: 0 }}
				transition={{ duration: 0.22, ease: "easeOut" }}
			>
				<div className="inno-reminder-card" role="status">
					<div className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]">
						<BellRing size={15} aria-hidden="true" />
					</div>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs font-semibold text-[var(--inno-text)]">
								{t("notice.scheduledReminderTitle", "站内定时提醒")}
							</span>
							{messageTime ? (
								<time className="text-xs text-[var(--inno-text-subtle)]" dateTime={new Date(message.timestamp).toISOString()}>
									{messageTime}
								</time>
							) : null}
						</div>
						<div className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-[var(--inno-text-muted)]">
							{message.content}
						</div>
					</div>
				</div>
			</motion.div>
		);
	}
	return (
		<motion.div
			className="flex justify-start"
			initial={animateEntry ? { opacity: 0 } : false}
			animate={{ opacity: 1 }}
			transition={{ duration: 0.25, ease: "easeOut" }}
		>
			<div className={`inno-message inno-assistant-message group relative min-w-0 ${useTraceRenderer ? "inno-trace-assistant-message" : "w-full max-w-full"} max-md:max-w-full ${reserveAssistantActions ? "" : "inno-assistant-message--no-actions"} overflow-visible px-0 py-0 text-sm leading-[1.75] text-[var(--inno-text)]`}>
				{showChannel && message.channel ? (
					<div className="mb-1"><ChannelBadge channel={message.channel} /></div>
				) : null}
				{useTraceRenderer ? (
					<div className="inno-trace-shell">
						<AgentTraceTimeline
							steps={traceSteps}
							isSending={isStreaming}
							isQueued={isQueued}
							startedAt={message.traceStartedAt}
							finishedAt={message.traceFinishedAt}
							error={message.error}
							terminalState={isStreaming ? undefined : terminalState ?? (foldOriginalQuestionStatus ? { status: "unknown" } : undefined)}
							foldOriginalQuestionStatus={foldOriginalQuestionStatus}
							resumedQuestionTurn={resumedQuestionTurn}
							questionCancelled={hasCancelledQuestions}
							interruptedAt={effectiveInterruptedAt}
							showText
							liveBodies={liveBodies}
							animateStreamingText={animateStreamingText}
							fallbackText={message.content}
							answeredQuestionnaires={answeredQuestionnaires}
							pendingQuestion={pendingQuestion}
							trailingCard={trailingCard}
							onOpenSkill={onOpenSkill}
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
				{showAssistantActions ? <div className="inno-message-actions">
					{assistantActions}
					{messageTime ? (
						<time dateTime={new Date(message.timestamp).toISOString()}>{messageTime}</time>
					) : null}
				</div> : null}
			</div>
		</motion.div>
	);
});
