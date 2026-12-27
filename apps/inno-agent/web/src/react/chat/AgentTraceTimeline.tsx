import { Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { motion, useReducedMotion } from "motion/react";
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
	Wrench,
	Zap,
	type LucideIcon,
} from "lucide-react";
import type { ChatTraceStep } from "../../types/chat.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { IconButton, Tooltip, useUITransition, WorkingLogo } from "../ui/index.js";
import { AnsweredQuestionCard } from "./AnsweredQuestionCard.js";
import { UserMessageContent, type AttachmentOpenHandler, type AttachmentUrlResolver } from "./UserMessageContent.js";
import { TraceDetails } from "./TraceDetails.js";
import {
	formatInterruptTime,
	liveDuration,
	pendingQuestionTraceStep,
	rowSummary,
	shimmerTitleFor,
	statusLabel,
	stepDuration,
	workStatusText,
} from "./trace-format.js";
import {
	QueuedSummaryRoll,
	StreamingSummaryLine,
	TraceCollapsible,
	resolveThinkingStreamingSummary,
	useBottomFollowingScroll,
	useContinuousGroupKeys,
} from "./trace-motion.js";
import {
	isOpenStatus,
	isTextKind,
	parseTraceTime,
	visibleTraceSteps,
	type ChatTraceTerminalState,
} from "../../utils/chat-trace.js";
import {
	foldTraceFlow,
	formatCompactDuration,
	summarizeTraceRun,
	traceIconKind,
	type IndexedTraceStep,
	type TraceIconKind,
} from "../../utils/trace-summary.js";

export interface AgentTraceTimelineProps {
	steps: ChatTraceStep[];
	isSending?: boolean;
	isQueued?: boolean;
	startedAt?: string | null;
	finishedAt?: string | null;
	error?: string;
	terminalState?: ChatTraceTerminalState;
	foldOriginalQuestionStatus?: boolean;
	resumedQuestionTurn?: boolean;
	questionCancelled?: boolean;
	interruptedAt?: string | number;
	headerActions?: ReactNode;
	resolveAttachmentUrl?: AttachmentUrlResolver;
	onOpenAttachment?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	onOpenSession?: (sessionId: string) => void;
	/** Render text records in their original position among process records. */
	showText?: boolean;
	/** Keep the streaming DOM shape (per-block wrappers, animation off) for
	 *  text bodies. Used by the turn that just finished so replacing the live
	 *  trace with the persisted bubble is geometry-neutral. */
	liveBodies?: boolean;
	/** Play the live-to-settled collapse animation even if this turn mounted directly in settled state (e.g. after a mid-turn steer split). */
	animateSettleOnMount?: boolean;
	/** Render steered user bubbles inside this timeline even in settled state (when ChatConversation delegates the steered user message here for shared-element collapse/expand transitions). */
	renderSettledSteers?: boolean;
	animateStreamingText?: boolean;
	/** Fallback for legacy messages whose trace has no text records. */
	fallbackText?: string;
	/** Completed question cards to anchor after their ask_user_question row. */
	answeredQuestionnaires?: AnsweredQuestionnaireView[];
	/** Live question card anchored after the trace row that represents the tool call. */
	pendingQuestion?: {
		questionId: string;
		card: ReactNode;
	};
	/** Extra card rendered at the end of the flow (e.g. a permission approval
	 *  card — the gate parks before the tool row exists, so there is nothing
	 *  to anchor to). */
	trailingCard?: ReactNode;
}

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

function TraceIcon({ kind }: { kind: TraceIconKind }) {
	const Icon = TRACE_ICONS[kind];
	return <Icon size={14} strokeWidth={1.7} aria-hidden="true" />;
}

function iconFor(step: ChatTraceStep) {
	if (step.kind === "system") return <Settings2 size={14} strokeWidth={1.7} aria-hidden="true" />;
	if (step.kind === "error") return <CircleAlert size={14} strokeWidth={1.7} aria-hidden="true" />;
	if (step.kind === "thinking" || step.kind === "tool" || step.kind === "skill") return <TraceIcon kind={traceIconKind(step)} />;
	return <FileText size={14} strokeWidth={1.7} aria-hidden="true" />;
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
			className={`inno-trace-title-shimmer-target relative ${fullLine ? "is-full-line block max-w-full overflow-hidden text-ellipsis [white-space:inherit] [overflow-wrap:inherit] [word-break:inherit]" : "inline-block align-top"}`}
		>
			{text}
			<span
				className="inno-trace-title-shimmer block absolute inset-0 overflow-hidden text-ellipsis pointer-events-none text-[color-mix(in_srgb,var(--inno-background)_78%,transparent)] dark:text-[color-mix(in_srgb,var(--inno-text)_85%,transparent)] [font:inherit] [line-height:inherit] [white-space:inherit] [overflow-wrap:inherit] [word-break:inherit] will-change-[opacity] [animation:inno-trace-shimmer_1.8s_ease-in-out_infinite]"
				aria-hidden="true"
			>
				{text}
			</span>
		</span>
	);
}

/** Shared summary content for both standalone TraceRow and live TraceRunRow preview header. */
function TraceRowSummaryContent({
	step,
	isCurrentLiveStep,
	expanded,
	inPreview = false,
	t,
}: {
	step: ChatTraceStep;
	isCurrentLiveStep: boolean;
	expanded: boolean;
	inPreview?: boolean;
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
	const summary = rowSummary(step, durationMs, t);
	const streamingThinkingSummary = isThinking && isLive && !expanded
		? resolveThinkingStreamingSummary(step.text)
		: null;
	const shimmerTitle = isCurrentLiveStep || inPreview
		? (step.kind === "tool" ? summary : shimmerTitleFor(step, t) ?? (inPreview ? summary : undefined))
		: undefined;
	const shimmerStart = shimmerTitle ? summary.indexOf(shimmerTitle) : -1;
	const isShimmering = shimmerStart >= 0;
	const isFullLineShimmer = isShimmering && (step.kind === "tool" || (inPreview && !isThinking));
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
				className={`inno-trace-icon inline-flex items-center justify-center flex-none w-3.5 ${isError ? "text-inno-danger" : "text-current"}`}
				data-trace-leading-icon="true"
			>
				{iconFor(step)}
			</span>
			<span
				className={`inno-trace-row-title relative min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [overflow-wrap:normal] break-normal ${inPreview ? "max-w-[520px]" : ""} ${isShimmering ? "is-shimmering text-inno-text-muted [-webkit-text-fill-color:currentColor]" : ""} ${streamingThinkingSummary ? "is-fixed-label flex-none" : "flex-[0_1_auto]"}`}
			>
				{isFullLineShimmer ? (
					<ShimmerText text={summary} fullLine />
				) : isShimmering ? (
					<>
						{summary.slice(0, shimmerStart)}
						<ShimmerText text={shimmerTitle!} />
						{summary.slice(shimmerStart + shimmerTitle!.length)}
					</>
				) : summary}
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

const TraceRow = memo(function TraceRow({
	rowId,
	step,
	isCurrentLiveStep,
	expanded,
	onToggleId,
	t,
	onOpenSkill,
}: {
	rowId: string;
	step: ChatTraceStep;
	isCurrentLiveStep: boolean;
	expanded: boolean;
	onToggleId: (id: string) => void;
	t: TFunction;
	onOpenSkill?: (skillName: string) => void;
}) {
	const durationMs = step.kind === "thinking" && isOpenStatus(step.status) && !expanded
		? undefined
		: step.durationMs;
	const summary = rowSummary(step, durationMs, t);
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
				className="inno-trace-row-toggle"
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
					expanded={expanded}
					t={t}
				/>
				<ChevronRight size={12} className={`inno-trace-chevron inline-flex items-center justify-center flex-none text-inno-text-subtle transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${expanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
			</button>
			<TraceCollapsible open={expanded} id={detailsId}>
				<div className="inno-trace-row-details">
					<TraceDetails step={step} expanded={expanded} onOpenSkill={onOpenSkill} t={t} />
				</div>
			</TraceCollapsible>
		</div>
	);
});

const TraceBody = memo(function TraceBody({ content }: { content: string }) {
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
const LiveTraceBody = memo(function LiveTraceBody({ content, stabilizeHeight, animate }: { content: string; stabilizeHeight: boolean; animate: boolean }) {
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
const TraceRunRow = memo(function TraceRunRow({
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
	const { text, icon } = useMemo(
		() => summarizeTraceRun(members.map((member) => member.step), t),
		[members, t],
	);
	const contentId = useId();
	const activeMember = useMemo(
		() => [...members].reverse().find((member) => isOpenStatus(member.step.status)) ?? members.at(-1)!,
		[members],
	);
	const hasActiveMember = isOpenStatus(activeMember.step.status);
	const showLivePreview = isLiveTail && !expanded;
	// Only auto-scroll to the bottom for an active trailing group; settled runs open at the top.
	const scroll = useBottomFollowingScroll(
		expanded,
		`${members.length}:${activeMember.step.id}:${activeMember.step.text?.length ?? 0}`,
		isLiveTail,
	);

	return (
		<div className="inno-trace-run flow-root min-w-0 py-px" data-run-live={isLiveTail ? "true" : "false"}>
			<button
				type="button"
				className="inno-trace-row-toggle"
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
						<span className="inno-trace-run-preview-line inline-flex items-center gap-2 h-[var(--inno-trace-row-line-height,20px)] min-w-0 max-w-full">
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
						<span className="inno-trace-icon inline-flex items-center justify-center flex-none w-3.5 text-current"><TraceIcon kind={icon} /></span>
						<span className={`inno-trace-row-title relative flex-[0_1_auto] min-w-0 max-w-[520px] overflow-hidden text-ellipsis whitespace-nowrap [overflow-wrap:normal] break-normal ${isLiveTail && !hasActiveMember ? "is-shimmering text-inno-text-muted [-webkit-text-fill-color:currentColor]" : ""}`}>
							{isLiveTail && !hasActiveMember ? <ShimmerText text={text} fullLine /> : text}
						</span>
					</>
				)}
				<ChevronRight size={12} className={`inno-trace-chevron inline-flex items-center justify-center flex-none text-inno-text-subtle transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${expanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
			</button>
			<TraceCollapsible open={expanded} id={contentId}>
				<div
					ref={scroll.scrollRef}
					className="inno-trace-run-scroll max-h-[280px] overflow-y-auto min-w-0 pt-1"
					data-scroll-mask={scroll.maskData}
					onScroll={scroll.onScroll}
					style={scroll.maskStyle}
				>
					<div ref={scroll.contentRef} className="inno-trace-run-members relative flex flex-col gap-0.5 min-w-0 ml-[7px] pt-0.5 pb-1 pl-3.5 before:content-[''] before:absolute before:inset-y-0.5 before:left-0 before:border-l before:border-inno-border">
						{children}
					</div>
				</div>
			</TraceCollapsible>
		</div>
	);
});

/** Bottom running indicator (ZCode ChatLoading slot) with isolated 1s timer. */
const TraceLiveFooter = memo(function TraceLiveFooter({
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
			className="inno-trace-live-footer flex w-fit items-center gap-1.5 min-w-0 mt-2 py-[3px] text-inno-text-subtle text-sm leading-5 tabular-nums"
			role="status"
			initial={{ opacity: 0 }}
			animate={{ opacity: 1 }}
			transition={transition}
		>
			<WorkingLogo />
			<span className="inno-trace-live-label is-shimmering inline-flex items-center min-w-0 leading-5 whitespace-nowrap text-inno-text-muted [-webkit-text-fill-color:currentColor]">
				<ShimmerText text={label} />
			</span>
			{durationMs !== undefined ? (
				<span className="inno-trace-work-duration text-inherit">{formatCompactDuration(durationMs, locale)}</span>
			) : null}
		</motion.div>
	);
});

const NOOP_TOGGLE = () => undefined;

// Live-to-settled pacing: after a live turn finishes streaming, hold a brief
// breathing pause before simultaneously collapsing process rows and revealing
// the "已完成" header so the total height changes monotonically in one smooth
// transition instead of pulling prose up and then pushing it back down.
const SETTLE_BREATHING_MS = 240;

const EMPTY_QUESTIONNAIRES: AnsweredQuestionnaireView[] = [];

const STEER_FLIP_DURATION_MS = 220;
const STEER_FLIP_EASING = "cubic-bezier(0.23, 1, 0.32, 1)";
const STEER_EXIT_FADE_MS = 65;

interface SteerFlipSnapshot {
	stageHeights: Map<string, number>;
	positions: Map<string, number>;
}

interface ExitingProcessGroup {
	key: string;
	top: number;
	nodes: ReactNode[];
}

const SteerBubbleCard = memo(function SteerBubbleCard({
	step,
	isPending,
	resolveAttachmentUrl,
	onOpenAttachment,
	onOpenSkill,
	onOpenSession,
}: {
	step: ChatTraceStep;
	isPending: boolean;
	resolveAttachmentUrl?: AttachmentUrlResolver;
	onOpenAttachment?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	onOpenSession?: (sessionId: string) => void;
}) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const copyResetTimerRef = useRef<number | null>(null);
	const content = step.text || step.title;
	const steerTime = formatInterruptTime(step.startedAt);

	useEffect(() => () => {
		if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
	}, []);

	const copySteer = async () => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
		try {
			await navigator.clipboard.writeText(content);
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

	return (
		<div className="inno-steer-message-wrap group relative w-fit max-w-[min(70%,38rem)] max-md:max-w-[88%]">
			<div className="inno-message inno-user-message whitespace-pre-wrap break-words rounded-[20px_20px_6px_20px] bg-[var(--inno-user-bubble-bg)] px-[17px] py-[11px] text-sm leading-[1.65] text-[var(--inno-text)] shadow-none">
				<UserMessageContent
					content={content}
					attachments={step.attachments}
					resolveUrl={resolveAttachmentUrl}
					onOpenFile={onOpenAttachment}
					onOpenSkill={onOpenSkill}
					onOpenSession={onOpenSession}
				/>
			</div>
			{!isPending ? (
				<div className="inno-steer-message-actions">
					<div className="inno-steer-message-actions-pill">
						{steerTime && step.startedAt !== undefined ? (
							<time dateTime={new Date(step.startedAt).toISOString()}>{steerTime}</time>
						) : null}
						<IconButton
							size="xs"
							className="inno-message-action inno-steer-message-action"
							title={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
							aria-label={copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
							onClick={() => { void copySteer(); }}
						>
							{copied ? <Check size={13} /> : <Copy size={13} />}
						</IconButton>
					</div>
				</div>
			) : null}
		</div>
	);
});

type SettlePhase = "idle" | "breathing" | "header";

export const AgentTraceTimeline = memo(function AgentTraceTimeline({
	steps,
	isSending = false,
	isQueued = false,
	startedAt,
	finishedAt,
	error,
	terminalState,
	foldOriginalQuestionStatus = false,
	resumedQuestionTurn = false,
	questionCancelled = false,
	interruptedAt,
	headerActions,
	resolveAttachmentUrl,
	onOpenAttachment,
	onOpenSkill,
	onOpenSession,
	showText = false,
	liveBodies = false,
	animateSettleOnMount = false,
	renderSettledSteers = false,
	animateStreamingText = true,
	fallbackText,
	answeredQuestionnaires = EMPTY_QUESTIONNAIRES,
	pendingQuestion,
	trailingCard,
}: AgentTraceTimelineProps) {
	const reducedMotion = useReducedMotion();
	const { t, i18n } = useTranslation();
	const locale = i18n?.language;
	const taskProcessDisplay = useSettingsStore(
		(s) => s.settings?.ui?.taskProcessDisplay ?? "summary",
	);
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const [processExpansionOverride, setProcessExpansionOverride] = useState<boolean | null>(null);
	const wasLiveRef = useRef(isSending || animateSettleOnMount);
	if (isSending) wasLiveRef.current = true;
	const [settlePhase, setSettlePhase] = useState<SettlePhase>(() => (isSending ? "idle" : animateSettleOnMount ? "breathing" : "header"));
	const processListId = useId();
	const timelineRef = useRef<HTMLDivElement | null>(null);
	const pendingFlipRef = useRef<SteerFlipSnapshot | null>(null);
	const activeFlipAnimsRef = useRef<Animation[]>([]);
	const [exitingProcessGroups, setExitingProcessGroups] = useState<ExitingProcessGroup[]>([]);
	const hasExitingGroupsRef = useRef(false);
	const exitCleanupTimerRef = useRef<number | null>(null);
	const latestProcessGroupsRef = useRef<Array<{ key: string; nodes: ReactNode[] }>>([]);
	const captureSteerFlipRef = useRef<(willCollapse: boolean) => void>(() => undefined);

	useEffect(() => () => {
		if (exitCleanupTimerRef.current !== null) window.clearTimeout(exitCleanupTimerRef.current);
		for (const anim of activeFlipAnimsRef.current) anim.cancel();
		activeFlipAnimsRef.current = [];
	}, []);

	const toggle = useCallback((id: string) => {
		setExpanded((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

	const visibleSteps = useMemo(() => {
		const nextSteps = visibleTraceSteps(steps);
		const normalizedError = error?.trim().toLowerCase();
		const hasMatchingError = normalizedError
			? nextSteps.some((step) => [step.text, step.title, step.summary, step.eventType]
				.filter(Boolean)
				.some((value) => value!.trim().toLowerCase().includes(normalizedError)))
			: false;
		if (error && !hasMatchingError) {
			return [...nextSteps, {
				id: "stream-error",
				kind: "error",
				status: "error",
				title: "请求失败",
				titleKey: "chat.trace.steps.requestFailed",
				text: error,
			} satisfies ChatTraceStep];
		}
		return nextSteps;
	}, [error, steps]);
	// Show steer bubbles while live, or in settled state when ChatConversation
	// delegated the steered user message to this timeline (so it can glide
	// smoothly between the collapsed top slot and its chronological trace slot).
	const showSteerBubbles = isSending || renderSettledSteers;
	const effectiveVisibleSteps = useMemo(
		() => (showSteerBubbles ? visibleSteps : visibleSteps.filter((step) => step.kind !== "steer")),
		[showSteerBubbles, visibleSteps],
	);
	const processSteps = useMemo(
		() => effectiveVisibleSteps.filter((step) => !isTextKind(step.kind) && step.kind !== "steer"),
		[effectiveVisibleSteps],
	);
	const steerSteps = useMemo(
		() => effectiveVisibleSteps.filter((step) => step.kind === "steer"),
		[effectiveVisibleSteps],
	);
	const steerOrdinalByStep = useMemo(() => {
		const map = new Map<ChatTraceStep, number>();
		steerSteps.forEach((step, idx) => map.set(step, idx));
		return map;
	}, [steerSteps]);
	const flowSteps = showText ? effectiveVisibleSteps : processSteps;
	const hasTextPayload = flowSteps.some((step) => isTextKind(step.kind) && Boolean(step.text?.trim()));
	const showFallbackText = showText && !hasTextPayload && Boolean(fallbackText?.trim());
	const pendingQuestionIndex = pendingQuestion
		? flowSteps.findIndex((step) => !isTextKind(step.kind) && step.questionId === pendingQuestion.questionId)
		: -1;
	const questionnaireByToolCallId = useMemo(
		() => new Map(answeredQuestionnaires.map((view) => [view.tool.toolCallId, view])),
		[answeredQuestionnaires],
	);
	const matchedQuestionnaireIds = useMemo(
		() => new Set(flowSteps.flatMap((step) => step.kind === "tool" && step.toolCallId ? [step.toolCallId] : [])),
		[flowSteps],
	);

	const started = parseTraceTime(startedAt);
	const finished = parseTraceTime(finishedAt);
	const settledDurationMs = !isSending ? liveDuration(started, finished, finished ?? Date.now()) : undefined;

	// The step status is the source of truth for the live indicator. During a
	// question pause or a reconnect, `isSending` can briefly be false while the
	// trace still correctly reports a running/waiting step.
	const currentLiveStep = useMemo(
		() => [...processSteps].reverse().find((step) => isOpenStatus(step.status)),
		[processSteps],
	);
	const hasBlockingInteraction = Boolean(pendingQuestion || trailingCard);
	const settled = !isSending && !currentLiveStep && !hasBlockingInteraction;
	// Any turn with at least one process step gets the clickable "已完成"
	// header + divider and folds by default once settled, so single-step turns
	// (e.g. skill preload only) stay visually and interactively consistent with
	// multi-step turns.
	const canCollapseProcess = processSteps.length >= 1;
	useEffect(() => {
		if (!settled) {
			setSettlePhase("idle");
			return;
		}
		if (!wasLiveRef.current || reducedMotion) {
			setSettlePhase("header");
			return;
		}
		setSettlePhase("breathing");
		const settleTimer = setTimeout(() => {
			captureSteerFlipRef.current(true);
			setSettlePhase("header");
		}, SETTLE_BREATHING_MS);
		return () => {
			clearTimeout(settleTimer);
		};
	}, [settled, reducedMotion]);

	// When prose is actively streaming (and no thinking/tool step is open), the
	// live Markdown stream itself is the progress indicator. Hiding the bottom
	// footer avoids jarring line-wrap jumps below the text and saves SMIL/timer
	// work during high-frequency prose streaming.
	const lastFlowStep = flowSteps.at(-1);
	const isStreamingProse = isSending
		&& !currentLiveStep
		&& ((lastFlowStep !== undefined && isTextKind(lastFlowStep.kind) && Boolean(lastFlowStep.text?.trim())) || showFallbackText);
	// ZCode model:
	// - While running (waiting for first token, thinking, or running tools), hide
	//   the top header and render the live indicator at the bottom of the flow
	//   (suppressed during active prose streaming or blocking interactive cards).
	// - Once settled, show the top status header; any process steps (>=1) fold
	//   under it with a smooth collapse animation. Live-to-settled transitions
	//   wait for the staggered settlePhase so the header does not pop in abruptly.
	const showLiveFooter = isSending && !hasBlockingInteraction && !isStreamingProse;
	const canShowSettledHeader = !isSending
		&& (Boolean(error) || processSteps.length > 0 || foldOriginalQuestionStatus
			|| terminalState?.status === "aborted");
	const showSettledHeader = canShowSettledHeader && (!wasLiveRef.current || settlePhase === "header");
	// Give the header a closed layout during the pause so it can open on the
	// same commit as the process rows close, without waiting for a mount frame.
	const prepareSettledHeader = canShowSettledHeader && wasLiveRef.current && !reducedMotion;
	const hasUnmatchedQuestionnaires = answeredQuestionnaires.some((view) => !matchedQuestionnaireIds.has(view.tool.toolCallId));

	const hasTrailingContent = Boolean(trailingCard || (pendingQuestion && pendingQuestionIndex < 0)
		|| showFallbackText || (showText && hasUnmatchedQuestionnaires));
	const foldedFlow = useMemo(
		() => foldTraceFlow(flowSteps.map((step, index) => ({ step, index })), isSending, hasTrailingContent),
		[flowSteps, isSending, hasTrailingContent],
	);
	// Key prose blocks by their ordinal position among text steps rather than
	// step.id/raw index so streaming-to-canonical handoff keeps the exact same
	// LiveTraceBody / Streamdown instance mounted even if step IDs normalize.
	const textOrdinalByIndex = useMemo(() => {
		const map = new Map<number, number>();
		let ordinal = 0;
		for (let i = 0; i < flowSteps.length; i += 1) {
			if (isTextKind(flowSteps[i]!.kind)) {
				map.set(i, ordinal);
				ordinal += 1;
			}
		}
		return map;
	}, [flowSteps]);
	const flowItemKeys = useContinuousGroupKeys(foldedFlow, (item) =>
		item.type === "step"
			? {
				kind: item.step.kind,
				memberKeys: [`${item.index}:${item.step.id}`],
				fixedKey: isTextKind(item.step.kind)
					? `trace-body:${textOrdinalByIndex.get(item.index) ?? item.index}`
					: `trace-row:${item.index}:${item.step.id}`,
			}
			: {
				kind: "run",
				memberKeys: item.members.map((member) => `${member.index}:${member.step.id}`),
			},
	);

	if (!canShowSettledHeader && !showLiveFooter && !flowSteps.length && !showFallbackText && !hasUnmatchedQuestionnaires && !pendingQuestion && !trailingCard) {
		return null;
	}

	// Keep process rows wrapped in TraceCollapsible once there is >=1 process
	// step (even while live) so settling transitions the same collapsible from
	// open=true to open=false and plays the smooth collapse animation instead of
	// abruptly unmounting the rows above the prose.
	const autoCollapseProcess = taskProcessDisplay !== "expanded";
	const hasCollapsibleProcess = foldOriginalQuestionStatus || (settled && canCollapseProcess);
	const collapseSettledProcess = foldOriginalQuestionStatus || (hasCollapsibleProcess
		&& autoCollapseProcess
		&& (!wasLiveRef.current || settlePhase === "header"));
	const autoCollapseQuestions = !isSending && (!wasLiveRef.current || settlePhase === "header");
	const processExpanded = !hasCollapsibleProcess
		? true
		: processExpansionOverride !== null
			? processExpansionOverride
			: !collapseSettledProcess;
	const interruptedLabel = formatInterruptTime(interruptedAt);
	const workStatus = workStatusText(
		isSending,
		terminalState,
		visibleSteps,
		t,
		error,
		resumedQuestionTurn,
		questionCancelled,
		Boolean(pendingQuestion),
		Boolean(interruptedLabel),
	);
	const workStatusContent = (
		<>
			<span>{workStatus}</span>
			{!foldOriginalQuestionStatus && settledDurationMs !== undefined ? <span className="inno-trace-work-duration text-inherit">{formatCompactDuration(settledDurationMs, locale)}</span> : null}
			{interruptedLabel ? (
				<span className="inno-trace-work-duration text-inherit">
					· {t("chat.trace.workStatus.interruptedAt", "{{time}} 曾中断", { time: interruptedLabel })}
				</span>
			) : null}
		</>
	);

	const renderSteerBubble = (step: ChatTraceStep, key: string, compactSpacing = false): ReactNode => {
		const isPending = step.status === "waiting";
		// Use a plain <div> instead of <motion.div animate={{ y: 0 }}> so
		// Framer Motion never overwrites our WAAPI FLIP `transform` on mount.
		const liveEntryClass = isSending && !reducedMotion
			? " inno-steer-live-enter [animation:inno-steer-live-enter_var(--inno-dur-modal)_var(--inno-ease-out)_both]"
			: "";
		const steerOrdinal = steerOrdinalByStep.get(step);
		return (
			<div
				key={key}
				className={`flex w-full flex-col items-end ${compactSpacing ? "" : "mt-3 mb-7"}${liveEntryClass}`}
				data-trace-kind="steer"
				data-steer-status={step.status}
				data-flip-id={steerOrdinal !== undefined ? `steer:${steerOrdinal}` : undefined}
			>
				<SteerBubbleCard
					step={step}
					isPending={isPending}
					resolveAttachmentUrl={resolveAttachmentUrl}
					onOpenAttachment={onOpenAttachment}
					onOpenSkill={onOpenSkill}
					onOpenSession={onOpenSession}
				/>
				<TraceCollapsible open={isPending}>
					<div className="mt-1 inline-flex items-center gap-1 pr-1 text-xs leading-tight text-[var(--inno-text-muted)]">
						<Zap size={11} strokeWidth={1.8} className="shrink-0" aria-hidden="true" />
						<span>{t("chat.followUp.steerPending", "待当前步骤结束生效")}</span>
					</div>
				</TraceCollapsible>
			</div>
		);
	};

	const renderStepRow = (step: ChatTraceStep, index: number, insideRun = false): ReactNode => {
		if (isTextKind(step.kind)) {
			const bodyKey = `trace-body:${textOrdinalByIndex.get(index) ?? index}`;
			if (isSending || liveBodies) {
				return <LiveTraceBody key={bodyKey} content={step.text ?? ""} stabilizeHeight={isSending && isOpenStatus(step.status)} animate={isSending && animateStreamingText} />;
			}
			return <TraceBody key={bodyKey} content={step.text ?? ""} />;
		}
		if (step.kind === "steer") {
			const steerKey = `trace-steer:${index}:${step.id}`;
			return renderSteerBubble(step, steerKey);
		}
		const rowId = `trace-row:${index}:${step.id}`;
		const questionnaire = showText && step.kind === "tool" && step.toolCallId
			? questionnaireByToolCallId.get(step.toolCallId)
			: undefined;
		const rowNode = (
			<TraceRow
				rowId={rowId}
				step={step}
				isCurrentLiveStep={step === currentLiveStep}
				expanded={expanded.has(rowId)}
				onToggleId={toggle}
				t={t}
				onOpenSkill={onOpenSkill}
			/>
		);
		if (insideRun) {
			return (
				<Fragment key={rowId}>
					{rowNode}
					{pendingQuestionIndex === index ? (
						<div className="inno-trace-questionnaire inno-trace-questionnaire--pending min-w-0 mt-2 mb-0">
							{pendingQuestion!.card}
						</div>
					) : null}
					{questionnaire ? (
						<div className="inno-trace-questionnaire min-w-0 mt-2 mb-4">
							<AnsweredQuestionCard
								questionnaire={questionnaire.questionnaire}
								restored={questionnaire.restored}
								createdAt={questionnaire.createdAt}
								collapsible
								autoCollapse={autoCollapseQuestions}
							/>
						</div>
					) : null}
				</Fragment>
			);
		}
		return rowNode;
	};

	// Split steer timelines into independent process stages separated by prose
	// / questionnaire anchors (`stage:0` at top, `stage:1..n` between bodies).
	// Each stage animates its own height smoothly while prose stays in normal
	// document flow with zero translateY (razor sharp, zero remounts).
	const hasCollapsibleSteers = steerSteps.length > 0 && hasCollapsibleProcess;
	const headStageNodes: ReactNode[] = [];
	const renderedFlow: ReactNode[] = [];
	const currentProcessGroups: Array<{ key: string; nodes: ReactNode[] }> = [];
	let pendingCollapsibleNodes: ReactNode[] = [];
	let pendingCollapsibleKey: string | null = null;
	let activeStageIndex = 0;
	let activeStageNodes: ReactNode[] = [];
	let activeStageHasContent = false;

	const flushPendingCollapsible = () => {
		if (!pendingCollapsibleNodes.length) return;
		const groupKey = `group:${pendingCollapsibleKey}`;
		if (hasCollapsibleSteers) {
			currentProcessGroups.push({ key: groupKey, nodes: pendingCollapsibleNodes });
			activeStageHasContent = true;
			if (processExpanded) {
				const groupNode = (
					<div key={groupKey} data-flip-process-group={groupKey}>
						{pendingCollapsibleNodes}
					</div>
				);
				if (activeStageIndex === 0) headStageNodes.push(groupNode);
				else activeStageNodes.push(groupNode);
			}
		} else {
			renderedFlow.push(
				<TraceCollapsible key={`collapsible-${groupKey}`} open={processExpanded}>
					{pendingCollapsibleNodes}
				</TraceCollapsible>,
			);
		}
		pendingCollapsibleNodes = [];
		pendingCollapsibleKey = null;
	};

	const closeCurrentStage = () => {
		flushPendingCollapsible();
		if (!hasCollapsibleSteers) return;
		if (activeStageIndex > 0 && activeStageHasContent) {
			const stageKey = `stage:${activeStageIndex}`;
			renderedFlow.push(
				<div key={stageKey} className="inno-trace-process-stage relative flow-root min-w-0 [contain:style]" data-flip-stage={stageKey}>
					{activeStageNodes.length > 0 ? (
						<div className="inno-trace-flow flex flex-col min-w-0" role="list">
							{activeStageNodes}
						</div>
					) : null}
				</div>,
			);
		}
		activeStageIndex += 1;
		activeStageNodes = [];
		activeStageHasContent = false;
	};

	const pushCollapsible = (key: string, node: ReactNode) => {
		if (!canCollapseProcess) {
			renderedFlow.push(node);
			return;
		}
		if (pendingCollapsibleKey === null) pendingCollapsibleKey = key;
		pendingCollapsibleNodes.push(node);
	};

	foldedFlow.forEach((item, itemIndex) => {
		const itemKey = flowItemKeys[itemIndex]!;
		if (item.type === "run") {
			const runNode = (
				<TraceRunRow
					key={itemKey}
					runId={itemKey}
					members={item.members}
					isLiveTail={item.isLiveTail}
					currentLiveStep={currentLiveStep}
					expanded={expanded.has(itemKey)}
					onToggleId={toggle}
					t={t}
				>
					{item.members.map(({ step, index }) => renderStepRow(step, index, true))}
				</TraceRunRow>
			);
			pushCollapsible(itemKey, runNode);
			return;
		}

		const { step, index } = item;
		if (isTextKind(step.kind)) {
			closeCurrentStage();
			// Keep prose bodies directly in the normal flow outside process stages so
			// Markdown/code/chart fibers stay mounted and razor sharp during toggles.
			renderedFlow.push(renderStepRow(step, index));
			return;
		}
		if (step.kind === "steer") {
			if (hasCollapsibleSteers) {
				flushPendingCollapsible();
				activeStageHasContent = true;
				if (processExpanded) {
					const steerNode = renderStepRow(step, index);
					if (activeStageIndex === 0) headStageNodes.push(steerNode);
					else activeStageNodes.push(steerNode);
				}
			} else {
				pushCollapsible(`trace-steer:${index}:${step.id}`, renderStepRow(step, index));
			}
			return;
		}

		const rowId = `trace-row:${index}:${step.id}`;
		const questionnaire = showText && step.kind === "tool" && step.toolCallId
			? questionnaireByToolCallId.get(step.toolCallId)
			: undefined;
		pushCollapsible(rowId, <Fragment key={rowId}>{renderStepRow(step, index)}</Fragment>);
		if (pendingQuestionIndex === index) {
			closeCurrentStage();
			renderedFlow.push(
				<div
					key={`${rowId}:pending-q`}
					className="inno-trace-questionnaire inno-trace-questionnaire--pending min-w-0 mt-2 mb-0"
				>
					{pendingQuestion!.card}
				</div>,
			);
		}
		if (questionnaire) {
			closeCurrentStage();
			renderedFlow.push(
				<div
					key={`${rowId}:q`}
					className="inno-trace-questionnaire min-w-0 mt-2 mb-4"
				>
					<AnsweredQuestionCard
						questionnaire={questionnaire.questionnaire}
						restored={questionnaire.restored}
						createdAt={questionnaire.createdAt}
						collapsible
						autoCollapse={autoCollapseQuestions}
					/>
				</div>,
			);
		}
	});
	closeCurrentStage();
	latestProcessGroupsRef.current = currentProcessGroups;

	// Capture a single read-only pre-commit layout snapshot across all stages,
	// header, and steer bubbles before expanding/collapsing.
	captureSteerFlipRef.current = (willCollapse: boolean) => {
		const timelineEl = timelineRef.current;
		if (!timelineEl || reducedMotion || steerSteps.length === 0 || !canCollapseProcess) return;
		if (willCollapse && !processExpanded) return;
		if (!willCollapse && processExpanded) return;
		if (willCollapse && processExpansionOverride === null && !autoCollapseProcess) return;

		// Read phase (strictly batched before any state/DOM writes).
		const timelineRect = timelineEl.getBoundingClientRect();
		const stageHeights = new Map<string, number>();
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-stage]").forEach((stageEl) => {
			const stageId = stageEl.dataset.flipStage;
			if (stageId) stageHeights.set(stageId, stageEl.getBoundingClientRect().height);
		});
		const positions = new Map<string, number>();
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((node) => {
			const id = node.dataset.flipId;
			if (id) positions.set(id, node.getBoundingClientRect().top - timelineRect.top);
		});
		const exiting: ExitingProcessGroup[] = [];
		if (willCollapse) {
			const groupNodesByKey = new Map(latestProcessGroupsRef.current.map((group) => [group.key, group.nodes]));
			timelineEl.querySelectorAll<HTMLElement>("[data-flip-process-group]").forEach((groupEl) => {
				const key = groupEl.dataset.flipProcessGroup;
				const nodes = key ? groupNodesByKey.get(key) : undefined;
				if (key && nodes?.length) {
					exiting.push({
						key,
						top: groupEl.getBoundingClientRect().top - timelineRect.top,
						nodes,
					});
				}
			});
		}

		// Write phase.
		if (exitCleanupTimerRef.current !== null) {
			window.clearTimeout(exitCleanupTimerRef.current);
			exitCleanupTimerRef.current = null;
		}
		if (willCollapse && exiting.length) {
			hasExitingGroupsRef.current = true;
			setExitingProcessGroups(exiting);
			// Unmount the invisible exiting overlay only AFTER the full FLIP
			// animation settles so React never triggers a mid-flight re-render.
			exitCleanupTimerRef.current = window.setTimeout(() => {
				exitCleanupTimerRef.current = null;
				hasExitingGroupsRef.current = false;
				setExitingProcessGroups([]);
			}, STEER_FLIP_DURATION_MS + 30);
		} else if (hasExitingGroupsRef.current) {
			hasExitingGroupsRef.current = false;
			setExitingProcessGroups([]);
		}

		pendingFlipRef.current = {
			stageHeights,
			positions,
		};
	};

	useLayoutEffect(() => {
		const snap = pendingFlipRef.current;
		if (!snap) return;
		pendingFlipRef.current = null;

		const timelineEl = timelineRef.current;
		if (!timelineEl || !hasCollapsibleSteers || reducedMotion || typeof timelineEl.animate !== "function") {
			for (const anim of activeFlipAnimsRef.current) anim.cancel();
			activeFlipAnimsRef.current = [];
			return;
		}

		// Cancel any in-flight WAAPI animations before measuring final layout so
		// target coordinates reflect the true settled geometry.
		for (const anim of activeFlipAnimsRef.current) anim.cancel();
		activeFlipAnimsRef.current = [];

		// Strict Read Phase: measure every stage height and element coordinate in
		// one uninterrupted pass to prevent layout thrashing.
		const targetTimelineRect = timelineEl.getBoundingClientRect();
		const stageShiftById = new Map<string, number>();
		const stageHeightTransitions: Array<{ el: HTMLElement; fromH: number; toH: number }> = [];
		let cumulativeShift = 0;
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-stage]").forEach((stageEl) => {
			const stageId = stageEl.dataset.flipStage;
			if (!stageId) return;
			stageShiftById.set(stageId, cumulativeShift);
			const prevH = snap.stageHeights.get(stageId);
			let nextH = stageEl.getBoundingClientRect().height;
			// A pre-mounted collapsible inside stage:0 (e.g. settledHeaderNode on
			// live-to-settled) is still at 0fr during useLayoutEffect while its
			// 0fr -> 1fr CSS transition begins. Include its settled inner height
			// (including child vertical margins trapped by flow-root) so stage:0
			// animates to its true final height instead of snapping when WAAPI ends.
			stageEl.querySelectorAll<HTMLElement>('.inno-ui-collapsible[data-state="open"]').forEach((collEl) => {
				const innerEl = collEl.firstElementChild as HTMLElement | null;
				if (!innerEl) return;
				const currentCollH = collEl.getBoundingClientRect().height;
				let targetCollH = innerEl.scrollHeight;
				if (innerEl.children.length > 0 && typeof window.getComputedStyle === "function") {
					let childrenHeight = 0;
					for (const child of Array.from(innerEl.children)) {
						if (!(child instanceof HTMLElement)) continue;
						const cs = window.getComputedStyle(child);
						const mt = Number.parseFloat(cs.marginTop) || 0;
						const mb = Number.parseFloat(cs.marginBottom) || 0;
						childrenHeight += child.getBoundingClientRect().height + mt + mb;
					}
					if (childrenHeight > targetCollH) targetCollH = childrenHeight;
				}
				if (targetCollH > currentCollH + 0.5) {
					nextH += targetCollH - currentCollH;
				}
			});
			if (prevH !== undefined) {
				cumulativeShift += prevH - nextH;
				if (Math.abs(prevH - nextH) > 0.5) {
					stageHeightTransitions.push({
						el: stageEl,
						fromH: Number(prevH.toFixed(3)),
						toH: Number(nextH.toFixed(3)),
					});
				}
			}
		});

		const flips: Array<{ node: HTMLElement; dy: number }> = [];
		timelineEl.querySelectorAll<HTMLElement>("[data-flip-id]").forEach((node) => {
			const id = node.dataset.flipId;
			if (!id) return;
			const prevTop = snap.positions.get(id);
			if (prevTop === undefined) return;
			const nextTop = node.getBoundingClientRect().top - targetTimelineRect.top;
			// Compensate for the t=0 offset caused by preceding stages animating
			// their heights so cross-stage steer bubbles glide linearly from exact
			// start to exact end with zero offset jump.
			const owningStageId = node.closest<HTMLElement>("[data-flip-stage]")?.dataset.flipStage;
			const stageShift = owningStageId ? (stageShiftById.get(owningStageId) ?? 0) : 0;
			const roundedDy = Math.round((prevTop - nextTop) - stageShift);
			if (roundedDy !== 0) {
				flips.push({ node, dy: roundedDy });
			}
		});

		const processGroupEls = processExpanded
			? Array.from(timelineEl.querySelectorAll<HTMLElement>("[data-flip-process-group]"))
			: [];
		const exitingGroupEls = !processExpanded
			? Array.from(timelineEl.querySelectorAll<HTMLElement>("[data-flip-exiting-group]"))
			: [];

		// Strict Write Phase: kick off all WAAPI animations on the same timeline frame.
		const nextAnims: Animation[] = [];
		const timing: KeyframeAnimationOptions = {
			duration: STEER_FLIP_DURATION_MS,
			easing: STEER_FLIP_EASING,
		};

		for (const { el, fromH, toH } of stageHeightTransitions) {
			nextAnims.push(el.animate([{ height: `${fromH}px` }, { height: `${toH}px` }], timing));
		}

		for (const { node, dy } of flips) {
			nextAnims.push(
				node.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], timing),
			);
		}

		for (const groupEl of processGroupEls) {
			nextAnims.push(
				groupEl.animate(
					[
						{ opacity: 0, transform: "translateY(-4px)" },
						{ opacity: 0, transform: "translateY(-4px)", offset: 0.48 },
						{ opacity: 1, transform: "translateY(0)" },
					],
					timing,
				),
			);
		}

		for (const exitEl of exitingGroupEls) {
			nextAnims.push(
				exitEl.animate(
					[
						{ opacity: 1, transform: "translateY(0)" },
						{ opacity: 0, transform: "translateY(-4px)" },
					],
					{ duration: STEER_EXIT_FADE_MS, easing: STEER_FLIP_EASING, fill: "forwards" },
				),
			);
		}

		activeFlipAnimsRef.current = nextAnims;
	}, [processExpanded, hasCollapsibleSteers, reducedMotion]);

	const handleToggleProcessExpanded = () => {
		const nextExpanded = !processExpanded;
		captureSteerFlipRef.current(!nextExpanded);
		setProcessExpansionOverride(nextExpanded);
	};

	const settledHeaderNode = (
		<div data-flip-id={hasCollapsibleSteers && showSettledHeader ? "settled-header" : undefined}>
			<TraceCollapsible open={showSettledHeader} keepMounted={prepareSettledHeader}>
				{hasCollapsibleProcess ? (
					<div className={foldOriginalQuestionStatus ? "inno-trace-settled-header flex items-center gap-1" : "inno-trace-settled-header"}>
						<button
							type="button"
							className="inno-trace-work-status inno-trace-process-toggle flex items-center gap-1.5 min-w-0 w-fit max-w-full m-0 mb-1 p-0 border-0 bg-transparent text-inno-text-subtle text-sm leading-5 normal-nums [font-family:inherit] text-left cursor-pointer select-none transition-colors duration-[var(--inno-dur-fast)] ease-inno-out hover:text-inno-text focus-visible:outline-none focus-visible:rounded focus-visible:shadow-inno-ring"
							aria-expanded={processExpanded}
							aria-controls={processListId}
							aria-label={processExpanded
								? t("chat.trace.process.collapse", "收起工作过程（{{count}} 个步骤）", { count: processSteps.length })
								: t("chat.trace.process.expand", "展开工作过程（{{count}} 个步骤）", { count: processSteps.length })}
							onClick={handleToggleProcessExpanded}
						>
							{workStatusContent}
							<ChevronRight size={12} className={`inno-trace-chevron inline-flex items-center justify-center flex-none -ml-0.5 text-current transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${processExpanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
						</button>
						{headerActions}
					</div>
				) : (
					<div className="inno-trace-work-status flex items-center gap-1.5 min-w-0 py-[3px] text-inno-text-subtle text-sm leading-5 normal-nums">{workStatusContent}</div>
				)}
			</TraceCollapsible>
		</div>
	);

	return (
		<div
			ref={timelineRef}
			className={hasCollapsibleSteers ? "inno-trace-timeline inno-trace-timeline--has-steer" : "inno-trace-timeline"}
			aria-label={t("chat.trace.timeline", "工作过程")}
		>
			{hasCollapsibleSteers ? (
				<div className="inno-trace-process-stage relative flow-root min-w-0 [contain:style]" data-flip-stage="stage:0">
					{!processExpanded ? (
						<div className="mb-7 flex w-full flex-col items-end gap-7" data-steer-slot="collapsed-top">
							{steerSteps.map((step, idx) => renderSteerBubble(step, `collapsed-steer:${idx}:${step.id}`, true))}
						</div>
					) : null}
					{settledHeaderNode}
					{headStageNodes.length > 0 ? (
						<div className="inno-trace-flow flex flex-col min-w-0" role="list">
							{headStageNodes}
						</div>
					) : null}
				</div>
			) : settledHeaderNode}
			{exitingProcessGroups.map((group) => (
				<div
					key={`exiting:${group.key}`}
					data-flip-exiting-group={group.key}
					aria-hidden="true"
					className="pointer-events-none absolute inset-x-0"
					style={{ top: `${group.top}px` }}
				>
					{group.nodes}
				</div>
			))}
			<div id={processListId} className={showText ? "inno-trace-flow flex flex-col min-w-0" : "inno-trace-list flex flex-col min-w-0"} role="list">
				{renderedFlow}
				{pendingQuestion && pendingQuestionIndex < 0 ? (
					<>
						<TraceRow
							rowId={`pending-question:${pendingQuestion.questionId}`}
							step={pendingQuestionTraceStep(pendingQuestion.questionId)}
							isCurrentLiveStep
							expanded={false}
							onToggleId={NOOP_TOGGLE}
							t={t}
							onOpenSkill={onOpenSkill}
						/>
						<div className="inno-trace-questionnaire inno-trace-questionnaire--pending min-w-0 mt-2 mb-0">
							{pendingQuestion.card}
						</div>
					</>
				) : null}
				{showFallbackText ? (
					isSending || liveBodies ? (
						<LiveTraceBody key="trace-body:0" content={fallbackText ?? ""} stabilizeHeight={isSending} animate={isSending && animateStreamingText} />
					) : (
						<div className="inno-trace-fallback-body contents">
							<TraceBody content={fallbackText ?? ""} />
						</div>
					)
				) : null}
				{showText ? answeredQuestionnaires.filter((view) => !matchedQuestionnaireIds.has(view.tool.toolCallId)).map((view) => (
					<div
						className="inno-trace-questionnaire min-w-0 mt-2 mb-4"
						key={`questionnaire:${view.tool.toolCallId}`}
					>
						<AnsweredQuestionCard
							questionnaire={view.questionnaire}
							restored={view.restored}
							createdAt={view.createdAt}
							collapsible
							autoCollapse={autoCollapseQuestions}
						/>
					</div>
				)) : null}
				{trailingCard ? (
					<div className="inno-trace-questionnaire min-w-0 mt-2 mb-4">
						{trailingCard}
					</div>
				) : null}
			</div>
			<TraceCollapsible open={showLiveFooter}>
				<TraceLiveFooter
					label={isQueued ? t("common.queueItemQueued", "排队中") : t("chat.trace.processed", "处理中")}
					startedAtMs={isQueued ? undefined : started}
					locale={locale}
				/>
			</TraceCollapsible>
		</div>
	);
});
