import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { motion } from "motion/react";
import {
	Brain,
	Check,
	ChevronRight,
	CircleAlert,
	ClipboardList,
	Copy,
	Eye,
	FileText,
	Folder,
	Globe,
	LoaderCircle,
	Pencil,
	Puzzle,
	Search,
	Send,
	Settings2,
	TerminalSquare,
	Trash2,
	Wrench,
	Zap,
	type LucideIcon,
} from "lucide-react";
import type { ChatTraceStep } from "../../types/chat.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { isThinkingPlanningOpenUi } from "../markdown/openui/streaming-signal.js";
import { IconButton, Tooltip, useUITransition, WorkingLogo } from "../ui/index.js";
import { extensionOf, kindFromName } from "./smart-input/kinds.js";
import { UserMessageContent, type AttachmentOpenHandler, type AttachmentUrlResolver } from "./UserMessageContent.js";
import { TraceDetails } from "./TraceDetails.js";
import {
	describeTraceRow,
	formatInterruptTime,
	liveDuration,
	rowSummary,
	shimmerTitleFor,
	statusLabel,
	stepDuration,
} from "./trace-format.js";
import {
	QueuedSummaryRoll,
	StreamingSummaryLine,
	TraceCollapsible,
	resolveThinkingStreamingSummary,
	useBottomFollowingScroll,
} from "./trace-motion.js";
import { isOpenStatus } from "../../utils/chat-trace.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";
import {
	formatCompactDuration,
	summarizeExpandedTraceRun,
	traceIconKind,
	type IndexedTraceStep,
	type TraceIconKind,
} from "../../utils/trace-summary.js";

const TRACE_ICONS: Record<TraceIconKind, LucideIcon> = {
	read: Eye,
	modify: Pencil,
	command: TerminalSquare,
	search: Search,
	folder: Folder,
	web: Globe,
	plan: ClipboardList,
	collab: Send,
	skill: Puzzle,
	thinking: Brain,
	wrench: Wrench,
};

export function TraceIcon({ kind }: { kind: TraceIconKind }) {
	const Icon = TRACE_ICONS[kind];
	return <Icon size={16} strokeWidth={1.65} aria-hidden="true" />;
}

function iconFor(step: ChatTraceStep) {
	if (step.kind === "system") return <Settings2 size={16} strokeWidth={1.65} aria-hidden="true" />;
	if (step.kind === "error") return <CircleAlert size={16} strokeWidth={1.65} aria-hidden="true" />;
	if (step.kind === "thinking" || step.kind === "tool" || step.kind === "skill") return <TraceIcon kind={traceIconKind(step)} />;
	return <FileText size={16} strokeWidth={1.65} aria-hidden="true" />;
}

/**
 * ZCode-aligned status icon policy:
 * - Thinking stays active across long streams, so omit a spinning loader to
 *   avoid continuous compositor churn and rely on static Brain + text shimmer.
 * - Live tools and failed steps keep explicit status marks.
 */
function statusIcon(step: ChatTraceStep) {
	if (step.status === "error" || step.isError) return <CircleAlert size={13} strokeWidth={2} aria-hidden="true" />;
	if (step.kind === "thinking") return null;
	if (step.status === "active" || step.status === "preparing" || step.status === "running" || step.status === "waiting") {
		return <LoaderCircle size={13} className="inno-trace-spinner [animation:inno-trace-spin_1s_linear_infinite]" aria-hidden="true" />;
	}
	return null;
}

/** Scoped 1s clock so timer ticks never re-render the entire timeline or Markdown bodies. */
function useLiveTickNow(enabled: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!enabled) return;
		setNow(Date.now());
		const timer = window.setInterval(() => setNow(Date.now()), 1_000);
		return () => window.clearInterval(timer);
	}, [enabled]);
	return now;
}

function ShimmerText({ text, fullLine = false }: { text: string; fullLine?: boolean }) {
	return (
		<span
			className={`inno-trace-title-shimmer-target relative ${fullLine ? "is-full-line block max-w-full overflow-hidden text-ellipsis [white-space:inherit] [overflow-wrap:inherit] [word-break:inherit]" : "inline-block max-w-full align-top"}`}
		>
			{text}
			<span
				className="inno-trace-title-shimmer block absolute inset-0 overflow-hidden pointer-events-none select-none [font:inherit] [line-height:inherit] [white-space:inherit] [overflow-wrap:inherit] [word-break:inherit]"
				aria-hidden="true"
			>
				<span
					className="inno-trace-title-shimmer-mask block w-full h-full will-change-transform [mask-image:linear-gradient(105deg,transparent_18%,rgba(0,0,0,0.45)_36%,black_50%,rgba(0,0,0,0.45)_64%,transparent_82%)] [mask-size:100%_100%] [mask-repeat:no-repeat] [animation:inno-trace-shimmer_2.2s_linear_infinite]"
				>
					<span
						className="inno-trace-title-shimmer-text block w-full h-full overflow-hidden text-ellipsis text-[color-mix(in_srgb,var(--inno-background)_78%,transparent)] dark:text-[color-mix(in_srgb,var(--inno-text)_85%,transparent)] [font:inherit] [line-height:inherit] [white-space:inherit] [overflow-wrap:inherit] [word-break:inherit] will-change-transform [animation:inno-trace-shimmer-counter_2.2s_linear_infinite]"
					>
						{text}
					</span>
				</span>
			</span>
		</span>
	);
}

/** Shared summary content for both standalone TraceRow and live TraceRunRow preview header. */
function TraceRowSummaryContent({
	step,
	isCurrentLiveStep,
	openUiThinkingHint = false,
	expanded,
	inPreview = false,
	skillLabel,
	t,
}: {
	step: ChatTraceStep;
	isCurrentLiveStep: boolean;
	openUiThinkingHint?: boolean;
	expanded: boolean;
	inPreview?: boolean;
	skillLabel?: string;
	t: TFunction;
}) {
	const isLive = isOpenStatus(step.status);
	const isThinking = step.kind === "thinking";
	// Only tick live duration when expanded thinking actually displays it.
	const needsLiveDuration = isThinking && isLive && expanded && step.durationMs === undefined && step.startedAt !== undefined;
	const now = useLiveTickNow(needsLiveDuration);
	// Collapsed live thinking omits live duration ticks and shows the rolling
	// streaming line instead (matching ZCode's ReasoningTrigger).
	const durationMs = isThinking && isLive && !expanded ? undefined : stepDuration(step, now);
	const display = describeTraceRow(step, durationMs, t, skillLabel);
	const isPlanningOpenUi = Boolean(
		openUiThinkingHint
		&& isThinking
		&& isLive
		&& isThinkingPlanningOpenUi(step.text ?? ""),
	);
	const verbLabel = isPlanningOpenUi
		? t("chat.trace.thinking.planningOpenUi", "思考中 · 构思交互界面…")
		: display.verb;
	const streamingThinkingSummary = isThinking && isLive && !expanded
		? resolveThinkingStreamingSummary(step.text)
		: null;
	const shimmerTitle = isCurrentLiveStep || inPreview
		? (shimmerTitleFor(step, t) ?? (inPreview ? display.verb : undefined))
		: undefined;
	const isShimmering = Boolean(shimmerTitle);
	const iconStatus = statusIcon(step);
	const isError = step.kind === "error" || step.status === "error" || step.isError;
	const statusToneClass = isError
		? "text-inno-danger"
		: (step.status === "preparing" || step.status === "running" || step.status === "waiting" || step.status === "active")
			? "text-inno-accent"
			: "text-inno-success";

	return (
		<>
			<span
				className={`inno-trace-icon inline-flex items-center justify-center flex-none w-4 ${isError ? "text-inno-danger" : "text-current"}`}
				data-trace-leading-icon="true"
			>
				{iconFor(step)}
			</span>
			<span
				className={`inno-trace-row-title relative inline-flex items-center gap-2 min-w-0 overflow-hidden whitespace-nowrap [overflow-wrap:normal] break-normal ${inPreview ? "max-w-[520px]" : ""} ${isShimmering ? "is-shimmering text-inno-text-muted" : ""} ${streamingThinkingSummary ? "is-fixed-label flex-none" : "flex-[0_1_auto]"}`}
			>
				<span
					className={`inno-trace-row-verb flex-none transition-colors duration-[var(--inno-dur-fast)] ${
						isError
							? "text-inno-danger"
							: isShimmering
								? "text-inno-text-muted"
								: "text-inno-text-subtle group-hover/trace-row:text-inno-text"
					}`}
				>
					{isShimmering ? <ShimmerText text={verbLabel} /> : verbLabel}
				</span>
				{display.target ? (
					<span
						className={`inno-trace-row-target inline-flex items-center gap-1.5 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap ${
							display.emphasizeTarget
								? "text-inno-text"
								: "text-inno-text-faint"
						}`}
					>
						{display.fileTarget ? (
							<FileTypeIcon
								variant="badge"
								kind={kindFromName(display.fileTarget)}
								ext={extensionOf(display.fileTarget)}
								size={15}
							/>
						) : null}
						<span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{display.target}</span>
					</span>
				) : null}
				{display.liveOutput ? (
					<span className="inno-trace-row-live-output min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-inno-text-faint">
						{display.liveOutput}
					</span>
				) : null}
			</span>
			{streamingThinkingSummary ? (
				<StreamingSummaryLine
					summaryKey={streamingThinkingSummary.key}
					summaryText={streamingThinkingSummary.text}
					enabled={!inPreview}
				/>
			) : null}
			{!inPreview && iconStatus ? (
				<Tooltip label={statusLabel(step.status, t)} tier="passive">
					<span className={`inno-trace-status ${step.status} inline-flex items-center justify-center flex-none ml-0.5 ${statusToneClass}`}>{iconStatus}</span>
				</Tooltip>
			) : null}
		</>
	);
}

export const TraceRow = memo(function TraceRow({
	rowId,
	step,
	isCurrentLiveStep,
	openUiThinkingHint = false,
	expanded,
	onToggleId,
	t,
	onOpenSkill,
	resolveSkillLabel,
}: {
	rowId: string;
	step: ChatTraceStep;
	isCurrentLiveStep: boolean;
	openUiThinkingHint?: boolean;
	expanded: boolean;
	onToggleId: (id: string) => void;
	t: TFunction;
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
}) {
	const { i18n } = useTranslation();
	const skillSlug = step.kind === "skill" ? step.skillName : undefined;
	const skillLabel = skillSlug
		? (resolveSkillLabel ? resolveSkillLabel(skillSlug) : resolveSkillDisplayLabel(skillSlug, undefined, i18n?.language ?? "zh-CN"))
		: undefined;
	const durationMs = step.kind === "thinking" && isOpenStatus(step.status) && !expanded
		? undefined
		: step.durationMs;
	const summary = rowSummary(step, durationMs, t, skillLabel);
	const isSystem = step.kind === "system";
	const isLive = isOpenStatus(step.status);
	// Failed tools retain kind="tool"; checking kind alone painted their
	// error icon with the success color even though the row said “失败”.
	const isError = step.kind === "error" || step.status === "error" || step.isError;
	const isBreakpoint = step.eventType === "session_interrupted_resumed" && !step.text && !step.eventDetail;
	const detailsId = useId();
	if (isBreakpoint) {
		return (
			<div className="inno-trace-row is-system flow-root min-w-0 py-px" data-trace-kind={step.kind}>
				<div className="inno-trace-row-toggle cursor-default">
					<TraceRowSummaryContent
						step={step}
						isCurrentLiveStep={false}
						expanded={false}
						t={t}
					/>
				</div>
			</div>
		);
	}
	return (
		<div
			className={`inno-trace-row flow-root min-w-0 py-px ${isSystem ? "is-system" : ""} ${isError ? "is-error text-inno-danger" : ""} ${isLive ? "is-live" : ""}`}
			data-trace-kind={step.kind}
		>
			<button
				type="button"
				className="inno-trace-row-toggle group/trace-row"
				aria-expanded={expanded}
				aria-controls={detailsId}
				aria-label={expanded
					? t("chat.trace.row.collapse", "收起{{summary}}", { summary })
					: t("chat.trace.row.expand", "展开{{summary}}", { summary })}
				onClick={() => onToggleId(rowId)}
			>
				<TraceRowSummaryContent
					step={step}
					isCurrentLiveStep={isCurrentLiveStep}
					openUiThinkingHint={openUiThinkingHint}
					expanded={expanded}
					skillLabel={skillLabel}
					t={t}
				/>
				<ChevronRight size={14} className={`inno-trace-chevron inline-flex items-center justify-center flex-none text-inno-text-faint transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${expanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
			</button>
			<TraceCollapsible open={expanded} id={detailsId}>
				<div className="inno-trace-row-details">
					<TraceDetails step={step} expanded={expanded} onOpenSkill={onOpenSkill} skillLabel={skillLabel} t={t} />
				</div>
			</TraceCollapsible>
		</div>
	);
});

export const TraceBody = memo(function TraceBody({ content }: { content: string }) {
	const trimmed = content.trim();
	if (!trimmed) return null;
	return (
		<div className="inno-trace-body">
			<MarkdownArtifact content={trimmed} />
		</div>
	);
});

/** Streamdown repairs incomplete Markdown and memoizes settled blocks while
 * streaming. What it does not guard is the row height: mid-stream swaps (the
 * Mermaid lazy fallback, the 64KB animation flip, async renderer fallbacks)
 * can momentarily render shorter and bounce the timeline. Pin the container
 * only while this block is receiving text. A finished block can reflow while
 * the turn waits for a questionnaire or continues with more work. */
export const LiveTraceBody = memo(function LiveTraceBody({ content, stabilizeHeight, animate }: { content: string; stabilizeHeight: boolean; animate: boolean }) {
	const trimmed = content.trim();

	const bodyRef = useCallback((el: HTMLDivElement | null) => {
		if (!el || !stabilizeHeight || typeof ResizeObserver === "undefined") return;
		let tallestHeight = 0;
		let measuredWidth: number | undefined;
		let frame: number | null = null;
		const applyWatermark = () => {
			frame = null;
			const minHeight = tallestHeight > 0 ? `${tallestHeight}px` : "";
			if (el.style.minHeight !== minHeight) el.style.minHeight = minHeight;
		};
		const observer = new ResizeObserver((entries) => {
			const entry = entries[0];
			if (!entry) return;
			// The watermark only protects reparses at the same line width. A
			// narrow window's height must not become empty space after widening.
			const width = entry.contentRect?.width;
			if (typeof width === "number") {
				if (width <= 0) return;
				if (width !== measuredWidth) {
					measuredWidth = width;
					tallestHeight = 0;
					if (frame !== null && typeof cancelAnimationFrame === "function") {
						cancelAnimationFrame(frame);
					}
					frame = null;
					el.style.minHeight = "";
				}
			}
			// Prefer the observer entry's contentRect height to avoid a forced
			// synchronous offsetHeight reflow, and defer writing minHeight to rAF
			// so mutating style inside the observer never triggers a second
			// synchronous layout pass in the same frame.
			const measured = entry.contentRect?.height;
			const height = Math.ceil(typeof measured === "number" ? measured : el.offsetHeight);
			if (height <= tallestHeight) return;
			tallestHeight = height;
			if (frame !== null) return;
			if (typeof requestAnimationFrame === "function") {
				frame = requestAnimationFrame(applyWatermark);
			} else {
				applyWatermark();
			}
		});
		observer.observe(el);
		return () => {
			observer.disconnect();
			if (frame !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
			el.style.minHeight = "";
		};
	}, [stabilizeHeight]);

	if (!trimmed) return null;
	return (
		<div ref={bodyRef} className="inno-trace-body">
			<MarkdownArtifact content={trimmed} streaming animate={animate} />
		</div>
	);
});

/**
 * Consecutive process group (ZCode ConsecutiveSummaryGroup model):
 * - When `isLiveTail && !expanded`, rolls the latest/active step in place on
 *   one line via QueuedSummaryRoll so live turns stay compact.
 * - Once closed (prose follows or turn settles) or when expanded, shows the
 *   merged summary text and expands with a single shared guide rail and
 *   bottom-following scroll mask.
 */
export const TraceRunRow = memo(function TraceRunRow({
	runId,
	members,
	isLiveTail,
	currentLiveStep,
	expanded,
	onToggleId,
	t,
	children,
}: {
	runId: string;
	members: IndexedTraceStep[];
	isLiveTail: boolean;
	currentLiveStep?: ChatTraceStep;
	expanded: boolean;
	onToggleId: (id: string) => void;
	t: TFunction;
	children: ReactNode;
}) {
	const memberSteps = useMemo(() => members.map((member) => member.step), [members]);
	const contentId = useId();
	const activeMember = useMemo(
		() => [...members].reverse().find((member) => isOpenStatus(member.step.status)) ?? members.at(-1)!,
		[members],
	);
	const hasActiveMember = isOpenStatus(activeMember.step.status);
	// A run whose structural tail was broken (e.g. by a permission row or steer
	// bubble) can still hold an in-flight tool such as an approved bash command.
	// Keep ongoing tense until every member settles, and shimmer when collapsed
	// if its active member is the turn's current live step.
	const isRunClosed = !isLiveTail && !hasActiveMember;
	const { text, icon } = useMemo(
		() => summarizeExpandedTraceRun(memberSteps, t, { closed: isRunClosed }),
		[isRunClosed, memberSteps, t],
	);
	const showLivePreview = isLiveTail && !expanded;
	const shimmerSummary = (isLiveTail && !hasActiveMember)
		|| (!expanded && hasActiveMember && activeMember.step === currentLiveStep);
	// Only auto-scroll to the bottom for an active trailing group; settled runs open at the top.
	const scroll = useBottomFollowingScroll(
		expanded,
		`${members.length}:${activeMember.step.id}:${activeMember.step.text?.length ?? 0}`,
		isLiveTail,
	);

	return (
		<div className="inno-trace-run flow-root min-w-0 py-px" data-run-live={isLiveTail ? "true" : "false"}>
			<Tooltip label={text} tier="passive" disabled={showLivePreview}>
				<button
					type="button"
					className="inno-trace-row-toggle group/trace-row"
					aria-expanded={expanded}
					aria-controls={contentId}
					aria-label={expanded
						? t("chat.trace.row.collapse", "收起{{summary}}", { summary: text })
						: t("chat.trace.row.expand", "展开{{summary}}", { summary: text })}
					onClick={() => onToggleId(runId)}
				>
					{showLivePreview ? (
						<QueuedSummaryRoll
							contentKey={`run-preview:${activeMember.index}:${activeMember.step.id}`}
							refreshVersion={activeMember.step}
							enabled={isLiveTail}
							className="inno-trace-run-preview flex-[0_1_auto] min-w-0"
						>
							<span className="inno-trace-run-preview-line inline-flex items-center gap-2 h-[var(--inno-trace-row-line-height,22px)] min-w-0 max-w-full">
								<TraceRowSummaryContent
									step={activeMember.step}
									isCurrentLiveStep={activeMember.step === currentLiveStep || isLiveTail}
									expanded={false}
									inPreview
									t={t}
								/>
							</span>
						</QueuedSummaryRoll>
					) : (
						<>
							<span className="inno-trace-icon inline-flex items-center justify-center flex-none w-4 text-current"><TraceIcon kind={icon} /></span>
							<span className={`inno-trace-row-title relative flex-[0_1_auto] min-w-0 max-w-[520px] overflow-hidden text-ellipsis whitespace-nowrap [overflow-wrap:normal] break-normal ${shimmerSummary ? "is-shimmering text-inno-text-muted" : ""}`}>
								{shimmerSummary ? <ShimmerText text={text} fullLine /> : text}
							</span>
						</>
					)}
					<ChevronRight size={14} className={`inno-trace-chevron inline-flex items-center justify-center flex-none text-inno-text-faint transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${expanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
				</button>
			</Tooltip>
			<TraceCollapsible open={expanded} id={contentId}>
				<div
					ref={scroll.scrollRef}
					className="inno-trace-run-scroll sidebar-scroll max-h-[min(360px,48dvh)] overflow-y-auto min-w-0 pt-1.5 pr-2"
					data-scroll-mask={scroll.maskData}
					onScroll={scroll.onScroll}
					style={scroll.maskStyle}
				>
					<div ref={scroll.contentRef} className="inno-trace-run-members relative flex flex-col gap-1.5 min-w-0 ml-2 pt-0.5 pb-1 pl-4 before:content-[''] before:absolute before:inset-y-0.5 before:left-0 before:border-l before:border-inno-border">
						{children}
					</div>
				</div>
			</TraceCollapsible>
		</div>
	);
});

/** Bottom running indicator (ZCode ChatLoading slot) with isolated 1s timer. */
export const TraceLiveFooter = memo(function TraceLiveFooter({
	label,
	startedAtMs,
	locale,
}: {
	label: string;
	startedAtMs?: number;
	locale?: string;
}) {
	const transition = useUITransition("modal");
	const now = useLiveTickNow(startedAtMs !== undefined);
	const durationMs = liveDuration(startedAtMs, undefined, now);
	return (
		<motion.div
			className="inno-trace-live-footer flex w-fit items-center gap-2 min-w-0 mt-2 py-[3px] text-inno-text-subtle text-sm leading-[var(--inno-trace-row-line-height,22px)] tabular-nums"
			role="status"
			initial={{ opacity: 0 }}
			animate={{ opacity: 1 }}
			transition={transition}
		>
			<WorkingLogo />
			<span className="inno-trace-live-label is-shimmering inline-flex items-center min-w-0 leading-[var(--inno-trace-row-line-height,22px)] whitespace-nowrap text-inno-text-muted">
				<ShimmerText text={label} />
			</span>
			{durationMs !== undefined ? (
				<span className="inno-trace-work-duration text-inherit">{formatCompactDuration(durationMs, locale)}</span>
			) : null}
		</motion.div>
	);
});

function useQuietClipboardCopy() {
	const [copied, setCopied] = useState(false);
	const resetTimerRef = useRef<number | null>(null);

	useEffect(() => () => {
		if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
	}, []);

	const copyText = useCallback(async (text: string) => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
		try {
			await navigator.clipboard.writeText(text);
			setCopied(true);
			if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
			resetTimerRef.current = window.setTimeout(() => {
				resetTimerRef.current = null;
				setCopied(false);
			}, 1600);
		} catch {
			// Clipboard access can be denied by the browser; leave the action quiet.
		}
	}, []);

	return { copied, copyText };
}

export const SteerBubbleCard = memo(function SteerBubbleCard({
	step,
	isPending,
	resolveAttachmentUrl,
	onOpenAttachment,
	onOpenSkill,
	resolveSkillLabel,
	onOpenSession,
	onOpenMcp,
}: {
	step: ChatTraceStep;
	isPending: boolean;
	resolveAttachmentUrl?: AttachmentUrlResolver;
	onOpenAttachment?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
	onOpenSession?: (sessionId: string) => void;
	onOpenMcp?: (serverName: string) => void;
}) {
	const { t } = useTranslation();
	const { copied, copyText } = useQuietClipboardCopy();
	const content = step.text || step.title;
	const steerTime = formatInterruptTime(step.startedAt);

	return (
		<div className={`${isPending ? "" : "inno-steer-message-wrap group/steer z-[1] hover:z-10 has-[>.inno-steer-message-actions:has(:focus-visible)]:z-10 "}group relative w-fit max-w-[min(70%,38rem)] @max-[42rem]/conversation-stage:max-w-[88%]`}>
			<div className={`inno-message inno-user-message whitespace-pre-wrap break-words rounded-[20px_20px_6px_20px] bg-[var(--inno-user-bubble-bg)] px-[17px] py-[11px] text-sm leading-[1.65] text-[var(--inno-text)] shadow-none ${isPending ? "" : "transition-transform duration-[var(--inno-dur-ui)] ease-inno-out group-hover/steer:-translate-y-[6px] group-has-[>.inno-steer-message-actions:has(:focus-visible)]/steer:-translate-y-[6px] [@media(pointer:coarse)]:transform-none [[data-effective-motion=reduce]_&]:transition-none [[data-effective-motion=reduce]_&]:transform-none"}`}>
				<UserMessageContent
					content={content}
					attachments={step.attachments}
					resolveUrl={resolveAttachmentUrl}
					onOpenFile={onOpenAttachment}
					onOpenSkill={onOpenSkill}
					resolveSkillLabel={resolveSkillLabel}
					onOpenSession={onOpenSession}
					onOpenMcp={onOpenMcp}
				/>
			</div>
			{!isPending ? (
				<div className="inno-steer-message-actions absolute top-[calc(100%-6px)] right-0 pt-1 opacity-0 pointer-events-none translate-y-[2px] transition-[opacity,transform] duration-[var(--inno-dur-fast)] ease-inno-out delay-[140ms] group-hover/steer:opacity-100 group-hover/steer:pointer-events-auto group-hover/steer:translate-y-0 group-hover/steer:delay-0 has-[:focus-visible]:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:translate-y-0 has-[:focus-visible]:delay-0 [[data-effective-motion=reduce]_&]:transition-none [[data-effective-motion=reduce]_&]:transform-none">
					<div className="inno-steer-message-actions-pill inline-flex items-center gap-1 whitespace-nowrap p-0 border-0 bg-transparent shadow-none text-inno-text-muted text-[length:var(--inno-font-size-body-xs)] leading-[18px] tabular-nums">
						{steerTime && step.startedAt !== undefined ? (
							<time dateTime={new Date(step.startedAt).toISOString()}>{steerTime}</time>
						) : null}
						<IconButton
							size="xs"
							className="inno-message-action inno-steer-message-action inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)]"
							title={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
							aria-label={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
							onClick={() => { void copyText(content); }}
						>
							{copied ? <Check size={13} /> : <Copy size={13} />}
						</IconButton>
					</div>
				</div>
			) : null}
		</div>
	);
});

/** Action row under an unconsumed mid-turn steer bubble: shows the pending label
 *  only on the latest pending bubble (gliding via `layoutId` when consecutive steers
 *  arrive) while keeping copy and withdraw actions right below each pending bubble. */
export const PendingSteerBar = memo(function PendingSteerBar({
	content,
	steerId,
	isLastPending,
	isCancelling = false,
	reducedMotion = false,
	onCancel,
}: {
	content: string;
	steerId?: string;
	isLastPending: boolean;
	isCancelling?: boolean;
	reducedMotion?: boolean;
	onCancel?: (steerId: string) => void;
}) {
	const { t } = useTranslation();
	const { copied, copyText } = useQuietClipboardCopy();
	const transition = useUITransition("layout");

	return (
		<div
			className={`mt-1 inline-flex items-center pr-0.5 text-xs leading-tight text-[var(--inno-text-muted)] ${
				isLastPending
					? "gap-1.5"
					: "gap-0.5 opacity-65 transition-opacity duration-[var(--inno-dur-fast)] hover:opacity-100 focus-within:opacity-100 [@media(pointer:coarse)]:opacity-100"
			}`}
		>
			{isLastPending ? (
				<>
					<motion.span
						layoutId={reducedMotion ? undefined : "inno-steer-pending-label"}
						transition={transition}
						className="inline-flex items-center gap-1"
					>
						<Zap size={11} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
						<span>{t("chat.followUp.steerPending", "待当前步骤结束生效")}</span>
					</motion.span>
					<span className="text-[var(--inno-border-strong)]" aria-hidden="true">·</span>
				</>
			) : null}
			<IconButton
				size="xs"
				className="inno-message-action inno-steer-message-action inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)]"
				title={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
				aria-label={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
				onClick={() => { void copyText(content); }}
			>
				{copied ? <Check size={13} /> : <Copy size={13} />}
			</IconButton>
			{steerId && onCancel ? (
				<IconButton
					variant="danger"
					size="xs"
					className="inno-message-action inno-steer-message-action inline-flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent p-0 text-inherit [touch-action:manipulation] transition-[background-color] duration-[var(--inno-dur-ui)] ease-[ease] enabled:hover:bg-inno-surface-muted enabled:hover:text-inherit focus-visible:outline-none focus-visible:shadow-[var(--inno-ring)]"
					disabled={isCancelling}
					title={t("chat.followUp.cancelPendingSteer", "撤回未生效插话")}
					aria-label={t("chat.followUp.cancelPendingSteer", "撤回未生效插话")}
					onClick={() => onCancel(steerId)}
				>
					<Trash2 size={13} />
				</IconButton>
			) : null}
		</div>
	);
});
