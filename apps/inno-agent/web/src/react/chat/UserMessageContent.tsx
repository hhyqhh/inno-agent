import { observePanelPosition, observeSharedResize } from "../hooks.js";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { BookmarkPlus, BookOpen, ChevronDown, History, MessageSquare, Plug, TerminalSquare } from "lucide-react";
import type { AttachmentBinding, AttachmentRef, ChatAttachments, McpReference, SessionReference } from "../../types/chat.js";
import { parseUserMessageSegments } from "../../utils/user-message-segments.js";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { PopoverSurface } from "../ui/PopoverSurface.js";
import { Button, Tooltip } from "../ui/index.js";
import { computeSmartPanelPosition } from "./smart-input/drag-utils.js";
import { KIND_LABEL_KEYS } from "./smart-input/kinds.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";

export type AttachmentUrlResolver = (file: AttachmentRef) => string | undefined;
export type AttachmentOpenHandler = (file: AttachmentRef) => void;

function AgentCommandIcon({ command }: { command: string }) {
	if (command.startsWith("skill:")) {
		return (
			<svg className="inno-smart-agent-mark shrink-0 text-inno-2xs leading-none block" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<path d="m13 2-10 12h9l-1 8 10-12h-9z" />
			</svg>
		);
	}
	if (command === "recall") return <History size={12} aria-hidden="true" />;
	if (command === "remember") return <BookmarkPlus size={12} aria-hidden="true" />;
	if (command === "wiki") return <BookOpen size={12} aria-hidden="true" />;
	return <TerminalSquare size={12} aria-hidden="true" />;
}

function AgentCommandBubbleChip({ command, onOpenSkill, resolveSkillLabel }: { command: string; onOpenSkill?: (skillName: string) => void; resolveSkillLabel?: (skillName: string) => string }) {
	const { t, i18n } = useTranslation();
	const skillName = command.startsWith("skill:") ? command.slice("skill:".length) : "";
	const displayName = skillName
		? (resolveSkillLabel ? resolveSkillLabel(skillName) : resolveSkillDisplayLabel(skillName, undefined, i18n?.language ?? "zh-CN"))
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

	const bubbleClassName = "inno-smart-ref-word inno-smart-agent-ref-bubble inno-smart-agent-surface inline-flex items-center align-middle mx-px box-border h-5 gap-[3px] pl-1.5 pr-[7px] rounded-full border border-[color-mix(in_srgb,var(--smart-bc,var(--inno-smart-agent-bc,#8b5cf6))_60%,transparent)] bg-[color-mix(in_srgb,var(--smart-bc,var(--inno-smart-agent-bc,#8b5cf6))_12%,var(--inno-surface))] text-inno-micro font-medium leading-[18px] whitespace-nowrap text-[color-mix(in_srgb,var(--smart-bc,var(--inno-smart-agent-bc,#8b5cf6))_78%,var(--inno-text))] shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] max-w-[min(100%,38rem)] transition-[background,border-color] duration-[var(--inno-dur-fast)] ease-inno-out [&>svg]:shrink-0 [&>svg]:w-[11px] [&>svg]:h-[11px] hover:bg-[color-mix(in_srgb,var(--smart-bc,var(--inno-smart-agent-bc,#8b5cf6))_18%,var(--inno-surface))] hover:border-[var(--smart-bc,var(--inno-smart-agent-bc,#8b5cf6))]";
	const chipContent = (
		<>
			<AgentCommandIcon command={command} />
			<span className="inno-smart-agent-ref-name min-w-0 max-w-full overflow-hidden text-ellipsis [overflow-wrap:anywhere]">{displayName}</span>
		</>
	);

	if (skillName && onOpenSkill) {
		return (
			<button type="button" className={`${bubbleClassName} cursor-pointer font-[inherit] text-left`} onClick={() => onOpenSkill(skillName)}>
				{chipContent}
			</button>
		);
	}
	if (skillName) {
		return <span className={`${bubbleClassName} cursor-default`}>{chipContent}</span>;
	}
	return (
		<Tooltip label={hint || displayName} tier="passive">
			<span className={`${bubbleClassName} cursor-default`}>{chipContent}</span>
		</Tooltip>
	);
}

function truncateSessionBubbleLabel(name: string): string {
	const chars = Array.from(name.trim());
	return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : chars.join("");
}

function SessionRefBubble({
	sessionRef,
	onOpenSession,
}: {
	sessionRef: SessionReference;
	onOpenSession?: (sessionId: string) => void;
}) {
	const fullName = sessionRef.name.trim() || sessionRef.word;
	const displayName = truncateSessionBubbleLabel(fullName);
	const bubbleClassName = "inno-smart-ref-word inno-smart-session-ref-bubble inno-smart-session-surface inline-flex items-center align-middle mx-px box-border h-5 gap-[3px] pl-1.5 pr-[7px] rounded-full border border-[color-mix(in_srgb,var(--inno-smart-session-bc,#0ea5e9)_60%,transparent)] bg-[color-mix(in_srgb,var(--inno-smart-session-bc,#0ea5e9)_12%,var(--inno-surface))] text-inno-micro font-medium leading-[18px] whitespace-nowrap text-[color-mix(in_srgb,var(--inno-smart-session-bc,#0ea5e9)_78%,var(--inno-text))] shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] max-w-[min(100%,24rem)] transition-[background,border-color] duration-[var(--inno-dur-fast)] ease-inno-out [&>svg]:shrink-0 [&>svg]:w-[11px] [&>svg]:h-[11px] hover:bg-[color-mix(in_srgb,var(--inno-smart-session-bc,#0ea5e9)_18%,var(--inno-surface))] hover:border-[var(--inno-smart-session-bc,#0ea5e9)]";
	const inner = (
		<>
			<MessageSquare size={11} strokeWidth={1.85} aria-hidden="true" />
			<span className="inno-smart-session-ref-name overflow-hidden text-ellipsis">{displayName}</span>
		</>
	);

	if (onOpenSession) {
		return (
			<Tooltip label={fullName} tier="passive">
				<button
					type="button"
					className={`${bubbleClassName} cursor-pointer font-[inherit] text-left`}
					aria-label={fullName}
					onClick={() => onOpenSession(sessionRef.sessionId)}
				>
					{inner}
				</button>
			</Tooltip>
		);
	}
	return (
		<Tooltip label={fullName} tier="passive">
			<span className={`${bubbleClassName} cursor-default`} aria-label={fullName}>
				{inner}
			</span>
		</Tooltip>
	);
}

function McpRefBubble({
	mcpRef,
	onOpenMcp,
}: {
	mcpRef: McpReference;
	onOpenMcp?: (serverName: string) => void;
}) {
	const fullName = mcpRef.serverName.trim() || mcpRef.word;
	const displayName = truncateSessionBubbleLabel(fullName);
	const bubbleClassName = "inno-smart-ref-word inno-smart-mcp-ref-bubble inno-smart-mcp-surface inline-flex items-center align-middle mx-px box-border h-5 gap-[3px] pl-1.5 pr-[7px] rounded-full border border-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_60%,transparent)] bg-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_12%,var(--inno-surface))] text-inno-micro font-medium leading-[18px] whitespace-nowrap text-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_78%,var(--inno-text))] shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] max-w-[min(100%,24rem)] transition-[background,border-color] duration-[var(--inno-dur-fast)] ease-inno-out [&>svg]:shrink-0 [&>svg]:w-[11px] [&>svg]:h-[11px] hover:bg-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_18%,var(--inno-surface))] hover:border-[var(--inno-smart-mcp-bc)]";
	const inner = (
		<>
			<Plug size={11} strokeWidth={1.85} aria-hidden="true" />
			<span className="inno-smart-mcp-ref-name overflow-hidden text-ellipsis">{displayName}</span>
		</>
	);
	if (onOpenMcp) {
		return (
			<Tooltip label={fullName} tier="passive">
				<Button
					type="button"
					variant="ghost"
					size="compact"
					shape="pill"
					className={`${bubbleClassName} min-h-0 [html[data-ui-scale=compact]_&]:min-h-0 font-[inherit] text-left enabled:hover:bg-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_18%,var(--inno-surface))] enabled:hover:text-[color-mix(in_srgb,var(--inno-smart-mcp-bc)_78%,var(--inno-text))]`}
					aria-label={fullName}
					onClick={() => onOpenMcp(mcpRef.serverName)}
				>
					{inner}
				</Button>
			</Tooltip>
		);
	}
	return (
		<Tooltip label={fullName} tier="passive">
			<span className={`${bubbleClassName} cursor-default`} aria-label={fullName}>
				{inner}
			</span>
		</Tooltip>
	);
}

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
	const className = "inno-smart-ref-chip inline-flex items-center gap-[5px] align-baseline max-w-[180px] px-2 py-px mx-px rounded-full border border-inno-border bg-inno-surface-muted text-inno-micro leading-[18px] text-inno-text no-underline transition-[border-color,background] duration-[var(--inno-dur-fast)] ease-inno-out";
	const interactiveClassName = `${className} cursor-pointer hover:border-[color-mix(in_srgb,var(--inno-accent)_45%,transparent)] hover:bg-inno-surface`;
	if (onOpenFile) {
		return <Tooltip label={file.path} tier="passive"><button type="button" className={`${interactiveClassName} font-[inherit] text-left`} onClick={() => onOpenFile(file)}>{inner}</button></Tooltip>;
	}
	return url
		? <Tooltip label={file.path} tier="passive"><a className={interactiveClassName} href={url} target="_blank" rel="noreferrer">{inner}</a></Tooltip>
		: <Tooltip label={file.path} tier="passive"><span className={className}>{inner}</span></Tooltip>;
}

/** Read-only hover panel for a sent file bubble: bound files with source + path. */
function SentBindingPanel({ binding, anchor, onOpenFile }: { binding: AttachmentBinding; anchor: HTMLElement | null; onOpenFile?: AttachmentOpenHandler }) {
	const { t } = useTranslation();
	const panelRef = useRef<HTMLDivElement | null>(null);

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
		return observePanelPosition(position, [
			panelRef.current, anchor, anchor.closest("[data-conversation-content]"), anchor.closest(".inno-chat-scroll"),
		], true);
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
			className="inno-smart-panel inno-smart-panel--readonly fixed z-[60] p-2 transition-[opacity,translate] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none"
			style={{
				left: initialPos.left,
				top: initialPos.top,
				width,
			}}
			role="tooltip"
		>
			<div className="inno-smart-panel-title px-1 pt-0.5 pb-1.5 text-xs font-semibold text-inno-text">
				{t("chat.smartInput.boundFilesTitle", "「{{word}}」绑定的文件（{{count}}）", { word: binding.word, count: binding.files.length })}
			</div>
			<div className="inno-smart-panel-list grid max-h-[212px] gap-0.5 overflow-y-auto overscroll-contain">
				{binding.files.map((file) => {
					const row = (
						<>
							<FileTypeIcon kind={file.kind} size={14} />
							<FileName name={file.path} className="inno-smart-panel-name min-w-0 flex-1 overflow-hidden whitespace-nowrap text-ellipsis" title={file.path} />
							<span className="inno-smart-src-tag shrink-0 rounded bg-[color-mix(in_srgb,var(--inno-text-subtle)_12%,transparent)] px-1 text-inno-micro text-inno-text-muted">
								{file.source === "workspace" ? t("chat.smartInput.sourceWorkspace", "工作区") : t("chat.smartInput.sourceUpload", "本地")}
							</span>
						</>
					);
					const rowClass = "inno-smart-panel-row flex min-w-0 items-center gap-1.5 rounded-md bg-inno-surface-muted px-1.5 py-1 text-xs text-inno-text hover:bg-[color-mix(in_srgb,var(--inno-accent-soft)_60%,var(--inno-surface-muted))]";
					return onOpenFile
						? <button key={file.path} type="button" className={`${rowClass} w-full text-left`} onClick={() => onOpenFile(file)}>{row}</button>
						: <div key={file.path} className={rowClass}>{row}</div>;
				})}
			</div>
			<div className="inno-smart-panel-caption mt-1.5 px-1 text-inno-micro leading-[1.45] text-inno-text-subtle [overflow-wrap:anywhere]">
				{t("chat.smartInput.kindLabel", "类型")}: {t(KIND_LABEL_KEYS[binding.files[0]?.kind ?? "file"])}
				{" · "}
				{t("chat.smartInput.sentReadonly", "已随消息发送 · 只读")}
			</div>
		</PopoverSurface>,
		document.body,
	);
}

interface UserTextExpansion {
	expanded: boolean;
	onToggle: () => void;
	expandLabel: string;
}

function UserTextPreview({ text, expansion, children }: {
	text: string;
	expansion?: UserTextExpansion;
	children: ReactNode;
}) {
	const { t } = useTranslation();
	const id = useId();
	const body = useRef<HTMLDivElement>(null);
	const [open, setOpen] = useState(false);
	const expanded = expansion?.expanded ?? open;
	// Start with the delegated-task estimate, then use actual line wrapping as
	// the conversation changes width. A paste threshold misses long single lines.
	const [overflowing, setOverflowing] = useState(() => text.length > 100 || text.split(/\r\n|\r|\n/, 4).length > 3);
	useLayoutEffect(() => {
		const el = body.current;
		if (!el || expanded) return;
		return observeSharedResize(el, () => {
			if (el.clientHeight) setOverflowing(el.scrollHeight > el.clientHeight + 1);
		});
	}, [expanded, text]);

	return (
		<>
			<div ref={body} id={id} className={expanded ? undefined : "line-clamp-3 max-h-[3lh]"}>
				{children}
			</div>
			{(overflowing || expanded) && (
				<Button variant="ghost" size="xs" aria-expanded={expanded} aria-controls={id}
					className="ml-auto mt-1 flex px-0" onClick={expansion?.onToggle ?? (() => setOpen(!open))}>
					{expanded ? t("common.collapse", "收起") : expansion?.expandLabel ?? t("common.more", "更多")}
					<ChevronDown size={13} aria-hidden="true" className={expanded ? "rotate-180" : undefined} />
				</Button>
			)}
		</>
	);
}

/**
 * Unified user-message renderer supporting file binding bubbles, conversation
 * reference bubbles, leading/mid-sentence Agent/skill command bubbles, and
 * loose attachment chips simultaneously without mutual exclusion.
 */
export function UserMessageContent({
	content,
	attachments,
	resolveUrl,
	onOpenFile,
	onOpenSkill,
	resolveSkillLabel,
	onOpenSession,
	onOpenMcp,
	collapseToFirstLine = false,
	expansion,
}: {
	content: string;
	attachments?: ChatAttachments;
	resolveUrl?: AttachmentUrlResolver;
	onOpenFile?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
	onOpenSession?: (sessionId: string) => void;
	onOpenMcp?: (serverName: string) => void;
	collapseToFirstLine?: boolean;
	expansion?: UserTextExpansion;
}) {
	const parsed = useMemo(
		() => parseUserMessageSegments(content, attachments),
		[content, attachments],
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

	const looseFiles = attachments?.loose ?? [];
	const hasStructured = parsed.hasInlineBubbles || looseFiles.length > 0;
	const previewText = (body: ReactNode) => collapseToFirstLine || !parsed.normalizedText
		? body
		: <UserTextPreview text={parsed.normalizedText} expansion={expansion}>{body}</UserTextPreview>;

	if (!hasStructured) {
		const fullContent = content.trim();
		const displayContent = collapseToFirstLine
			? (fullContent.split("\n", 1)[0] ?? fullContent)
			: fullContent;
		return previewText(<span title={displayContent !== fullContent ? content : undefined}>{displayContent}</span>);
	}

	// Preserve the legacy `.inno-smart-agent-ref-content` + `.inno-smart-agent-ref-args`
	// layout when the message is a single leading Agent command with plain text args.
	const isPureLeadingAgentCommand = looseFiles.length === 0
		&& parsed.unplacedBindings.length === 0
		&& parsed.unplacedSessionRefs.length === 0
		&& parsed.unplacedMcpRefs.length === 0
		&& parsed.segments.length >= 1
		&& parsed.segments.length <= 2
		&& parsed.segments[0]?.kind === "agent"
		&& (parsed.segments.length === 1 || parsed.segments[1]?.kind === "text");

	if (isPureLeadingAgentCommand && parsed.segments[0]?.kind === "agent") {
		const args = parsed.segments[1]?.kind === "text" ? parsed.segments[1].text.trim() : "";
		return previewText(
			<span className="inno-smart-ref-inline inno-smart-agent-ref-content inline-flex max-w-full items-center gap-1.5 flex-wrap align-middle whitespace-normal">
				<AgentCommandBubbleChip command={parsed.segments[0].command} onOpenSkill={onOpenSkill} resolveSkillLabel={resolveSkillLabel} />
				{args ? <span className="inno-smart-agent-ref-args min-w-0 max-w-full [overflow-wrap:anywhere] whitespace-pre-wrap">{args}</span> : null}
			</span>
		);
	}

	const renderBinding = (binding: AttachmentBinding) => (
		<span
			key={`binding-${binding.word}-${binding.wordIndex}`}
			className="inno-smart-ref-inline group/ref inline whitespace-normal"
			onMouseEnter={(event) => showBinding(binding, event)}
			onMouseLeave={scheduleHide}
		>
			<span className="inno-smart-ref-word inno-smart-file-ref-bubble inline-flex items-center gap-1 align-middle [transform:translateY(-1px)] px-1.5 mx-px rounded-full border border-[color-mix(in_srgb,currentColor_22%,transparent)] bg-[color-mix(in_srgb,var(--inno-accent-soft)_82%,var(--inno-surface))] font-medium text-inno-micro leading-[18px] transition-[background,border-color] duration-[var(--inno-dur-fast)] ease-inno-out cursor-default group-hover/ref:bg-[color-mix(in_srgb,var(--inno-accent-soft)_100%,var(--inno-surface))] group-hover/ref:border-[color-mix(in_srgb,currentColor_40%,transparent)]">
				<FileTypeIcon kind={binding.files[0]?.kind ?? "file"} size={13} />
				{binding.word}
			</span>
		</span>
	);

	const looseRow = looseFiles.length > 0 ? (
		<div className="mt-1.5 flex flex-wrap gap-1.5">
			{looseFiles.map((file) => <AttachmentFileChip key={file.path} file={file} resolveUrl={resolveUrl} onOpenFile={onOpenFile} />)}
		</div>
	) : null;

	const trailingBubbles = (parsed.unplacedBindings.length > 0 || parsed.unplacedSessionRefs.length > 0 || parsed.unplacedMcpRefs.length > 0) ? (
		<div className="mt-1.5 flex flex-wrap gap-1.5">
			{parsed.unplacedBindings.map(renderBinding)}
			{parsed.unplacedSessionRefs.map((sessionRef) => (
				<span key={`session-${sessionRef.sessionId}-${sessionRef.wordIndex}`} className="inno-smart-ref-inline inline whitespace-normal">
					<SessionRefBubble sessionRef={sessionRef} onOpenSession={onOpenSession} />
				</span>
			))}
			{parsed.unplacedMcpRefs.map((mcpRef) => (
				<span key={`mcp-${mcpRef.serverName}-${mcpRef.wordIndex}`} className="inno-smart-ref-inline inline whitespace-normal">
					<McpRefBubble mcpRef={mcpRef} onOpenMcp={onOpenMcp} />
				</span>
			))}
		</div>
	) : null;

	return (
		<>
			{previewText(parsed.segments.map((segment, index) => {
				if (segment.kind === "text") return <Fragment key={`text-${index}`}>{segment.text}</Fragment>;
				if (segment.kind === "binding") return renderBinding(segment.binding);
				if (segment.kind === "sessionRef") {
					return (
						<span key={`session-${segment.sessionRef.sessionId}-${index}`} className="inno-smart-ref-inline inline whitespace-normal">
							<SessionRefBubble sessionRef={segment.sessionRef} onOpenSession={onOpenSession} />
						</span>
					);
				}
				if (segment.kind === "mcpRef") {
					return (
						<span key={`mcp-${segment.mcpRef.serverName}-${index}`} className="inno-smart-ref-inline inline whitespace-normal">
							<McpRefBubble mcpRef={segment.mcpRef} onOpenMcp={onOpenMcp} />
						</span>
					);
				}
				return (
					<span key={`agent-${segment.command}-${index}`} className="inno-smart-ref-inline inline whitespace-normal">
						<AgentCommandBubbleChip command={segment.command} onOpenSkill={onOpenSkill} resolveSkillLabel={resolveSkillLabel} />
					</span>
				);
			}))}
			{looseRow}
			{trailingBubbles}
			{hovered ? (
				<span onMouseEnter={() => { if (closeTimer.current) window.clearTimeout(closeTimer.current); }} onMouseLeave={scheduleHide}>
					<SentBindingPanel binding={hovered.binding} anchor={hovered.anchor} onOpenFile={onOpenFile} />
				</span>
			) : null}
		</>
	);
}
