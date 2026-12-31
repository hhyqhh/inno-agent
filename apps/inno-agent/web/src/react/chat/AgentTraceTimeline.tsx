import { Fragment, memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useReducedMotion } from "motion/react";
import { ChevronRight } from "lucide-react";
import type { ChatTraceStep } from "../../types/chat.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import type { TaskProcessDisplay } from "../../types/settings.js";
import { pushNotice } from "../ui/index.js";
import { AnsweredQuestionCard } from "./AnsweredQuestionCard.js";
import type { SubagentSessionOverview } from "../../types/subagent.js";
import { renderSubagentStepCard, type SubagentCardProps } from "./SubagentCard.js";
import type { AttachmentOpenHandler, AttachmentUrlResolver } from "./UserMessageContent.js";
import {
	formatInterruptTime,
	liveDuration,
	pendingQuestionTraceStep,
	workStatusText,
} from "./trace-format.js";
import { TraceCollapsible, useContinuousGroupKeys } from "./trace-motion.js";
import {
	LiveTraceBody,
	PendingSteerBar,
	SteerBubbleCard,
	TraceBody,
	TraceLiveFooter,
	TraceRow,
	TraceRunRow,
} from "./TraceTimelinePrimitives.js";
import { useTraceSteerFlip } from "./useTraceSteerFlip.js";
import {
	isOpenStatus,
	isTextKind,
	parseTraceTime,
	visibleTraceSteps,
	type ChatTraceTerminalState,
} from "../../utils/chat-trace.js";
import { foldTraceFlow, formatCompactDuration } from "../../utils/trace-summary.js";
import { hasOpenUiFence } from "../markdown/openui/streaming-signal.js";

export interface AgentTraceTimelineProps {
	steps: ChatTraceStep[];
	isSending?: boolean;
	isQueued?: boolean;
	/** Enables the live "思考中 · 构思交互界面…" hint when OpenUI is active. */
	openUiEnabled?: boolean;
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
	onOpenSkill?: (skillName: string) => void; resolveSkillLabel?: (skillName: string) => string;
	onOpenSession?: (sessionId: string) => void;
	onOpenMcp?: (serverName: string) => void;
	onInspectSubagent?: SubagentCardProps["onInspect"];
	subagentOverview?: SubagentSessionOverview | null;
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
	/** Controls whether settled process timelines default to summary collapse or stay expanded. */
	taskProcessDisplay?: TaskProcessDisplay;
	/** Optional callback for cancelling an unconsumed pending steer. */
	onCancelPendingSteer?: (steerId: string) => Promise<boolean> | boolean;
}

const NOOP_TOGGLE = () => undefined;

// Live-to-settled pacing: after a live turn finishes streaming, hold a brief
// breathing pause before simultaneously collapsing process rows and revealing
// the "已完成" header so the total height changes monotonically in one smooth
// transition instead of pulling prose up and then pushing it back down.
const SETTLE_BREATHING_MS = 240;

const EMPTY_QUESTIONNAIRES: AnsweredQuestionnaireView[] = [];

type SettlePhase = "idle" | "breathing" | "header";

export const AgentTraceTimeline = memo(function AgentTraceTimeline({
	steps,
	isSending = false,
	isQueued = false,
	openUiEnabled = false,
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
	onOpenSkill, resolveSkillLabel,
	onOpenSession,
	onOpenMcp,
	onInspectSubagent,
	subagentOverview,
	showText = false,
	liveBodies = false,
	animateSettleOnMount = false,
	renderSettledSteers = false,
	animateStreamingText = true,
	fallbackText,
	answeredQuestionnaires = EMPTY_QUESTIONNAIRES,
	pendingQuestion,
	trailingCard,
	taskProcessDisplay = "summary",
	onCancelPendingSteer,
}: AgentTraceTimelineProps) {
	const reducedMotion = useReducedMotion();
	const { t, i18n } = useTranslation();
	const locale = i18n?.language;
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const [cancellingSteerIds, setCancellingSteerIds] = useState<Set<string>>(() => new Set());
	const [processExpansionOverride, setProcessExpansionOverride] = useState<boolean | null>(null);
	const wasLiveRef = useRef(isSending || animateSettleOnMount);
	if (isSending) wasLiveRef.current = true;
	const [settlePhase, setSettlePhase] = useState<SettlePhase>(() => (isSending ? "idle" : animateSettleOnMount ? "breathing" : "header"));
	const processListId = useId();
	const timelineRef = useRef<HTMLDivElement | null>(null);
	const settleCaptureFlipRef = useRef<(willCollapse: boolean) => void>(() => undefined);

	const toggle = useCallback((id: string) => {
		setExpanded((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);

	const handleCancelPendingSteer = useCallback((steerId: string) => {
		if (!steerId || !onCancelPendingSteer || cancellingSteerIds.has(steerId)) return;
		setCancellingSteerIds((current) => {
			const next = new Set(current);
			next.add(steerId);
			return next;
		});
		void Promise.resolve(onCancelPendingSteer(steerId))
			.catch(() => false)
			.then((ok) => {
				if (!ok) {
					pushNotice({
						id: "chat-toast:steer-cancel-late",
						scope: "chat",
						tone: "neutral",
						title: t("chat.followUp.steerCancelTooLate", "该指令已进入当前步骤，无法撤回"),
						duration: 2600,
					});
				}
			})
			.finally(() => {
				setCancellingSteerIds((current) => {
					if (!current.has(steerId)) return current;
					const next = new Set(current);
					next.delete(steerId);
					return next;
				});
			});
	}, [cancellingSteerIds, onCancelPendingSteer, t]);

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
	const lastPendingSteerStep = useMemo(() => {
		for (let i = steerSteps.length - 1; i >= 0; i -= 1) {
			if (steerSteps[i]!.status === "waiting") return steerSteps[i]!;
		}
		return null;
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
	const collapseLiveProcess = taskProcessDisplay === "collapsed";
	const isPinnedErrorStep = (step: ChatTraceStep) =>
		collapseLiveProcess && (step.kind === "error" || step.status === "error" || Boolean(step.isError));
	const collapsibleProcessCount = collapseLiveProcess
		? processSteps.filter((step) => !isPinnedErrorStep(step)).length
		: processSteps.length;
	const canCollapseProcess = collapsibleProcessCount >= 1;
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
			settleCaptureFlipRef.current(true);
			setSettlePhase("header");
		}, SETTLE_BREATHING_MS);
		return () => {
			clearTimeout(settleTimer);
		};
	}, [settled, reducedMotion]);

	// ZCode model:
	// - While running (waiting for first token, thinking, streaming prose, or
	//   running/buffering tools), hide the top header and keep the live
	//   indicator visible at the bottom of the flow (suppressed only when a
	//   blocking interactive card owns feedback).
	// - Once settled, show the top status header; any process steps (>=1) fold
	//   under it with a smooth collapse animation. Live-to-settled transitions
	//   wait for the staggered settlePhase so the header does not pop in abruptly.
	const showLiveFooter = isSending && !hasBlockingInteraction;
	const showLiveCollapsedHeader = isSending && collapseLiveProcess && canCollapseProcess;
	const canShowSettledHeader = showLiveCollapsedHeader
		|| (!isSending && (Boolean(error) || processSteps.length > 0 || foldOriginalQuestionStatus || terminalState?.status === "aborted"));
	const showSettledHeader = canShowSettledHeader && (showLiveCollapsedHeader || collapseLiveProcess || !wasLiveRef.current || settlePhase === "header");
	const prepareSettledHeader = canShowSettledHeader && !showLiveCollapsedHeader && !collapseLiveProcess && wasLiveRef.current && !reducedMotion;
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

	// Keep process rows wrapped in TraceCollapsible once there is >=1 process
	// step (even while live) so settling transitions the same collapsible from
	// open=true to open=false and plays the smooth collapse animation instead of
	// abruptly unmounting the rows above the prose.
	const autoCollapseProcess = taskProcessDisplay !== "expanded";
	const hasCollapsibleProcess = foldOriginalQuestionStatus || (canCollapseProcess && (settled || collapseLiveProcess));
	const collapseSettledProcess = foldOriginalQuestionStatus || (hasCollapsibleProcess
		&& autoCollapseProcess
		&& (collapseLiveProcess || !wasLiveRef.current || settlePhase === "header"));
	const autoCollapseQuestions = !isSending && (!wasLiveRef.current || settlePhase === "header");
	// Skip receipt pop/draw animations when mounting settled history or resuming
	// an already-running conversation after a switch.
	const canAnimateReceipt = isSending && animateStreamingText;
	const processExpanded = !hasCollapsibleProcess
		? true
		: processExpansionOverride !== null
			? processExpansionOverride
			: !collapseSettledProcess;
	const hasCollapsibleSteers = steerSteps.length > 0 && hasCollapsibleProcess;
	const { exitingProcessGroups, captureSteerFlipRef, latestProcessGroupsRef } = useTraceSteerFlip({
		timelineRef,
		reducedMotion: Boolean(reducedMotion),
		hasSteers: steerSteps.length > 0,
		canCollapseProcess,
		hasCollapsibleSteers,
		processExpanded,
		processExpansionOverride,
		autoCollapseProcess,
	});
	settleCaptureFlipRef.current = captureSteerFlipRef.current;

	if (!canShowSettledHeader && !showLiveFooter && !flowSteps.length && !showFallbackText && !hasUnmatchedQuestionnaires && !pendingQuestion && !trailingCard) {
		return null;
	}
	const interruptedLabel = formatInterruptTime(interruptedAt);
	const hasReplyText = hasTextPayload || Boolean(fallbackText?.trim());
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
		hasReplyText,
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
		const isLastPending = isPending && step === lastPendingSteerStep;
		// Use a plain <div> instead of <motion.div animate={{ y: 0 }}> so
		// Framer Motion never overwrites our WAAPI FLIP `transform` on mount.
		const liveEntryClass = isSending && !reducedMotion
			? " inno-steer-live-enter [animation:inno-steer-live-enter_var(--inno-dur-modal)_var(--inno-ease-out)_both]"
			: "";
		const steerOrdinal = steerOrdinalByStep.get(step);
		const spacingClass = compactSpacing
			? ""
			: isPending
				? (isLastPending ? "mt-3 mb-4" : "mt-2.5 mb-2")
				: "mt-3 mb-7";
		return (
			<div
				key={key}
				className={`flex w-full flex-col items-end ${spacingClass}${liveEntryClass}`}
				data-trace-kind="steer"
				data-steer-status={step.status}
				data-flip-id={steerOrdinal !== undefined ? `steer:${steerOrdinal}` : undefined}
			>
				<SteerBubbleCard
					step={step}
					isPending={isPending}
					resolveAttachmentUrl={resolveAttachmentUrl}
					onOpenAttachment={onOpenAttachment}
					onOpenSkill={onOpenSkill} resolveSkillLabel={resolveSkillLabel}
					onOpenSession={onOpenSession}
					onOpenMcp={onOpenMcp}
				/>
				<TraceCollapsible open={isPending}>
					<PendingSteerBar
						content={step.text || step.title}
						steerId={step.steerId}
						isLastPending={isLastPending}
						isCancelling={Boolean(step.steerId && cancellingSteerIds.has(step.steerId))}
						reducedMotion={Boolean(reducedMotion)}
						onCancel={isSending && onCancelPendingSteer ? handleCancelPendingSteer : undefined}
					/>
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
		const hasTrailingOpenUiFence = Boolean(
			openUiEnabled
			&& isSending
			&& (
				(showFallbackText && hasOpenUiFence(fallbackText ?? ""))
				|| flowSteps.slice(index + 1).some((later) => isTextKind(later.kind) && hasOpenUiFence(later.text ?? ""))
			),
		);
		const allowOpenUiThinkingHint = Boolean(
			openUiEnabled
			&& isSending
			&& step === currentLiveStep
			&& step.kind === "thinking"
			&& !hasTrailingOpenUiFence,
		);
		const rowNode = (
			<TraceRow
				rowId={rowId}
				step={step}
				isCurrentLiveStep={step === currentLiveStep}
				openUiThinkingHint={allowOpenUiThinkingHint}
				expanded={expanded.has(rowId)}
				onToggleId={toggle}
				t={t} onOpenSkill={onOpenSkill} resolveSkillLabel={resolveSkillLabel}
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
								animateReceipt={canAnimateReceipt}
							/>
						</div>
					) : null}
					{renderSubagentStepCard(step, showText, onInspectSubagent, subagentOverview)}
				</Fragment>
			);
		}
		return rowNode;
	};

	// Split steer timelines into independent process stages separated by prose
	// / questionnaire anchors (`stage:0` at top, `stage:1..n` between bodies).
	// Each stage animates its own height smoothly while prose stays in normal
	// document flow with zero translateY (razor sharp, zero remounts).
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
					currentLiveStep={hasBlockingInteraction ? undefined : currentLiveStep}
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
		if (isPinnedErrorStep(step)) {
			closeCurrentStage();
			renderedFlow.push(<Fragment key={rowId}>{renderStepRow(step, index)}</Fragment>);
			return;
		}
		const questionnaire = showText && step.kind === "tool" && step.toolCallId
			? questionnaireByToolCallId.get(step.toolCallId)
			: undefined;
		const subagentCard = renderSubagentStepCard(step, showText, onInspectSubagent, subagentOverview);
		pushCollapsible(rowId, <Fragment key={rowId}>{renderStepRow(step, index)}</Fragment>);
		if (subagentCard) {
			closeCurrentStage();
			renderedFlow.push(<Fragment key={`${rowId}:subagent`}>{subagentCard}</Fragment>);
		}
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
						animateReceipt={canAnimateReceipt}
					/>
				</div>,
			);
		}
	});
	closeCurrentStage();
	latestProcessGroupsRef.current = currentProcessGroups;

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
								? t("chat.trace.process.collapse", "收起工作过程（{{count}} 个步骤）", { count: collapsibleProcessCount })
								: t("chat.trace.process.expand", "展开工作过程（{{count}} 个步骤）", { count: collapsibleProcessCount })}
							onClick={handleToggleProcessExpanded}
						>
							{workStatusContent}
							<ChevronRight size={14} className={`inno-trace-chevron inline-flex items-center justify-center flex-none -ml-0.5 text-inno-text-faint transition-transform duration-[var(--inno-dur-fast)] ease-inno-out ${processExpanded ? "is-open rotate-90" : ""}`} aria-hidden="true" />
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
							t={t} onOpenSkill={onOpenSkill} resolveSkillLabel={resolveSkillLabel}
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
							animateReceipt={canAnimateReceipt}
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
