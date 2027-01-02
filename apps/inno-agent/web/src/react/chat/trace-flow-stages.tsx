import { Fragment, type ReactNode } from "react";
import type { TFunction } from "i18next";
import type { ChatTraceStep } from "../../types/chat.js";
import type { SubagentSessionOverview } from "../../types/subagent.js";
import { isOpenStatus, isTextKind } from "../../utils/chat-trace.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import type { IndexedTraceStep, TraceFlowItem } from "../../utils/trace-summary.js";
import { OpenUiToolCard } from "../markdown/openui/OpenUiToolCard.js";
import { AnsweredQuestionCard } from "./AnsweredQuestionCard.js";
import { renderSubagentStepCard, type SubagentCardProps } from "./SubagentCard.js";
import { TraceCollapsible } from "./trace-motion.js";
import {
	LiveTraceBody,
	PendingSteerBar,
	SteerBubbleCard,
	TraceBody,
	TraceRow,
	TraceRunRow,
} from "./TraceTimelinePrimitives.js";
import type { AttachmentOpenHandler, AttachmentUrlResolver } from "./UserMessageContent.js";

interface TraceSteerRenderContext {
	isSending: boolean;
	reducedMotion: boolean;
	lastPendingSteerStep: ChatTraceStep | null;
	steerOrdinalByStep: ReadonlyMap<ChatTraceStep, number>;
	cancellingSteerIds: ReadonlySet<string>;
	resolveAttachmentUrl?: AttachmentUrlResolver;
	onOpenAttachment?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
	onOpenSession?: (sessionId: string) => void;
	onOpenMcp?: (serverName: string) => void;
	onCancelPendingSteer?: (steerId: string) => Promise<boolean> | boolean;
	onHandleCancelPendingSteer: (steerId: string) => void;
}

interface BuildTraceFlowStagesParams {
	steerContext: TraceSteerRenderContext;
	foldedFlow: readonly TraceFlowItem[];
	flowItemKeys: readonly string[];
	textOrdinalByIndex: ReadonlyMap<number, number>;
	isSending: boolean;
	liveBodies: boolean;
	animateStreamingText: boolean;
	showText: boolean;
	currentLiveStep?: ChatTraceStep;
	hasBlockingInteraction: boolean;
	expanded: ReadonlySet<string>;
	onToggleId: (id: string) => void;
	questionnaireByToolCallId: ReadonlyMap<string, AnsweredQuestionnaireView>;
	pendingQuestion?: {
		questionId: string;
		card: ReactNode;
	};
	pendingQuestionIndex: number;
	autoCollapseQuestions: boolean;
	canAnimateReceipt: boolean;
	onInspectSubagent?: SubagentCardProps["onInspect"];
	subagentOverview?: SubagentSessionOverview | null;
	canCollapseProcess: boolean;
	hasCollapsibleSteers: boolean;
	processExpanded: boolean;
	isPinnedErrorStep: (step: ChatTraceStep) => boolean;
	t: TFunction;
}

export function renderTraceSteerBubble(
	step: ChatTraceStep,
	key: string,
	ctx: TraceSteerRenderContext,
	compactSpacing = false,
): ReactNode {
	const isPending = step.status === "waiting";
	const isLastPending = isPending && step === ctx.lastPendingSteerStep;
	// Use a plain <div> instead of <motion.div animate={{ y: 0 }}> so
	// Framer Motion never overwrites our WAAPI FLIP `transform` on mount.
	const liveEntryClass = ctx.isSending && !ctx.reducedMotion
		? " inno-steer-live-enter [animation:inno-steer-live-enter_var(--inno-dur-modal)_var(--inno-ease-out)_both]"
		: "";
	const steerOrdinal = ctx.steerOrdinalByStep.get(step);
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
				resolveAttachmentUrl={ctx.resolveAttachmentUrl}
				onOpenAttachment={ctx.onOpenAttachment}
				onOpenSkill={ctx.onOpenSkill}
				resolveSkillLabel={ctx.resolveSkillLabel}
				onOpenSession={ctx.onOpenSession}
				onOpenMcp={ctx.onOpenMcp}
			/>
			<TraceCollapsible open={isPending}>
				<PendingSteerBar
					content={step.text || step.title}
					steerId={step.steerId}
					isLastPending={isLastPending}
					isCancelling={Boolean(step.steerId && ctx.cancellingSteerIds.has(step.steerId))}
					reducedMotion={ctx.reducedMotion}
					onCancel={ctx.isSending && ctx.onCancelPendingSteer ? ctx.onHandleCancelPendingSteer : undefined}
				/>
			</TraceCollapsible>
		</div>
	);
}

// Build member JSX only while Collapsible mounts its children. Checking
// `expanded` here would remove the rows before their closing transition.
function TraceRunMembers({ members, renderStepRow }: {
	members: readonly IndexedTraceStep[];
	renderStepRow: (step: ChatTraceStep, index: number, insideRun: boolean) => ReactNode;
}) {
	return members.map(({ step, index }) => renderStepRow(step, index, true));
}

/**
 * Split steer timelines into independent process stages separated by prose
 * / questionnaire anchors (`stage:0` at top, `stage:1..n` between bodies).
 * Each stage animates its own height smoothly while prose stays in normal
 * document flow with zero translateY (razor sharp, zero remounts).
 */
export function buildTraceFlowStages({
	steerContext,
	foldedFlow,
	flowItemKeys,
	textOrdinalByIndex,
	isSending,
	liveBodies,
	animateStreamingText,
	showText,
	currentLiveStep,
	hasBlockingInteraction,
	expanded,
	onToggleId,
	questionnaireByToolCallId,
	pendingQuestion,
	pendingQuestionIndex,
	autoCollapseQuestions,
	canAnimateReceipt,
	onInspectSubagent,
	subagentOverview,
	canCollapseProcess,
	hasCollapsibleSteers,
	processExpanded,
	isPinnedErrorStep,
	t,
}: BuildTraceFlowStagesParams): {
	headStageNodes: ReactNode[];
	renderedFlow: ReactNode[];
	currentProcessGroups: Array<{ key: string; nodes: ReactNode[] }>;
} {
	const renderStepRow = (step: ChatTraceStep, index: number, insideRun = false): ReactNode => {
		if (isTextKind(step.kind)) {
			if (step.toolName === "render_openui") {
				return <OpenUiToolCard key={`openui:${step.toolCallId}:${step.attempt ?? 1}`} step={step} />;
			}
			const bodyKey = `trace-body:${textOrdinalByIndex.get(index) ?? index}`;
			if (isSending || liveBodies) {
				return (
					<LiveTraceBody
						key={bodyKey}
						content={step.text ?? ""}
						streaming={isSending && isOpenStatus(step.status)}
						animate={isSending && animateStreamingText}
					/>
				);
			}
			return <TraceBody key={bodyKey} content={step.text ?? ""} />;
		}
		if (step.kind === "steer") {
			// Withdrawing an earlier steer shifts indexes. Keep the remaining
			// bubbles mounted so their entry animation and focus do not restart.
			const steerKey = step.steerId ? `steer:${step.steerId}` : `trace-steer:${index}:${step.id}`;
			return renderTraceSteerBubble(step, steerKey, steerContext);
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
				onToggleId={onToggleId}
				t={t}
				onOpenSkill={steerContext.onOpenSkill}
				resolveSkillLabel={steerContext.resolveSkillLabel}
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
					onToggleId={onToggleId}
					t={t}
				>
					<TraceRunMembers members={item.members} renderStepRow={renderStepRow} />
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
				// A group starting with steers belongs to its slot between prose blocks.
				pushCollapsible(`steer-slot:${renderedFlow.length}`, renderStepRow(step, index));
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
	return { headStageNodes, renderedFlow, currentProcessGroups };
}
