import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../stores/chat-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { CancelledQuestion, ChatMessage, ChatToolRecord, ChatTraceStep, PendingPermission, PendingQuestion } from "../../types/chat.js";
import type { SubagentSessionOverview } from "../../types/subagent.js";
import type { TaskProcessDisplay } from "../../types/settings.js";
import type { OfficeDeliverable } from "../../utils/office-deliverables.js";
import { answeredQuestionnaireFromTool, type AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { PermissionDialog } from "../PermissionDialog.js";
import { QuestionDialog } from "../QuestionDialog.js";
import { MessageBubble, type AttachmentOpenHandler, type AttachmentUrlResolver } from "./MessageBubble.js";
import { OfficeDocumentCards } from "./OfficeDocumentCards.js";

const EMPTY_QUESTIONNAIRES: AnsweredQuestionnaireView[] = [];
const IDLE_STREAM_SNAPSHOT = {
	text: "",
	trace: [] as ChatTraceStep[],
	completedTools: [] as ChatToolRecord[],
	isSending: false,
	isQueued: false,
	isResumedStream: false,
	streamingError: "",
	streamingStartedAt: null as string | null,
	streamingFinishedAt: null as string | null,
	pendingQuestion: null as PendingQuestion | null,
	pendingPermission: null as PendingPermission | null,
};

export interface ActiveAssistantTurnProps {
	isLive: boolean;
	animateSettleOnMount?: boolean;
	renderSettledSteers?: boolean;
	message?: ChatMessage;
	turnIndex?: number;
	showChannel?: boolean;
	collapseUserToFirstLine?: boolean;
	resolveAttachmentUrl?: AttachmentUrlResolver;
	onOpenAttachment?: AttachmentOpenHandler;
	onOpenSkill?: (skillName: string) => void;
	resolveSkillLabel?: (skillName: string) => string;
	onOpenSession?: (sessionId: string) => void;
	onOpenMcp?: (serverName: string) => void;
	onInspectSubagent?: (target: { runId: string; childId?: string; index?: number; agent: string; label?: string }) => void;
	subagentOverview?: SubagentSessionOverview | null;
	taskProcessDisplay?: TaskProcessDisplay;
	onCancelPendingSteer?: (steerId: string) => Promise<boolean> | boolean;
	showRetry?: boolean;
	showActions?: boolean;
	resumedQuestionTurn?: boolean;
	hidePreloadedSkills?: boolean;
	interruptedAt?: string | number;
	prependedTraceSteps?: ChatTraceStep[];
	cancelledQuestions?: CancelledQuestion[];
	answeredQuestionnaires?: AnsweredQuestionnaireView[];
	pendingQuestion?: PendingQuestion | null;
	documents?: OfficeDeliverable[];
	onOpenDocument?: (file: OfficeDeliverable) => void;
	onRetry?: () => void;
	liveInterruptedAt?: string | number;
	livePrependedTraceSteps?: ChatTraceStep[];
	liveAnsweredQuestionnaires?: AnsweredQuestionnaireView[];
}

/**
 * Single-tree assistant slot modeled on ZCode's live-to-settled message flow:
 * - While streaming, subscribes locally to `chatStore` so high-frequency chunks
 *   only re-render this bubble and never the conversation history above it.
 * - When the turn settles, stays mounted under the same React key and switches
 *   its backing data to the canonical persisted message in place, avoiding the
 *   unmount/remount flicker across Streamdown, code blocks, charts, and trace
 *   collapse animations.
 * - Once settled (`isLive === false`), unsubscribes from `chatStore` so future
 *   turns in the same conversation neither re-render nor unmount this turn.
 */
export const ActiveAssistantTurn = memo(function ActiveAssistantTurn({
	isLive,
	animateSettleOnMount = false,
	renderSettledSteers = false,
	message: settledMessage,
	turnIndex,
	showChannel = false,
	collapseUserToFirstLine = false,
	resolveAttachmentUrl,
	onOpenAttachment,
	onOpenSkill,
	resolveSkillLabel,
	onOpenSession,
	onOpenMcp,
	onInspectSubagent,
	subagentOverview,
	taskProcessDisplay,
	onCancelPendingSteer,
	showRetry = false,
	showActions = false,
	resumedQuestionTurn,
	hidePreloadedSkills = false,
	interruptedAt,
	prependedTraceSteps,
	cancelledQuestions,
	answeredQuestionnaires,
	pendingQuestion: settledPendingQuestion,
	documents,
	onOpenDocument,
	onRetry,
	liveInterruptedAt,
	livePrependedTraceSteps,
	liveAnsweredQuestionnaires,
}: ActiveAssistantTurnProps) {
	const resolvedTaskProcessDisplay = useSettingsStore(
		(s) => taskProcessDisplay ?? s.settings?.ui?.taskProcessDisplay ?? "summary",
	);
	const hasLoadedPlugins = usePluginsStore((s) => s.hasLoaded);
	const generativeUiEnabled = usePluginsStore(
		(s) => s.plugins.find((plugin) => plugin.id === "generative-ui")?.enabled === true,
	);
	// Cold start directly into chat skips PluginsPanel, so lazily load plugin
	// descriptors on the live turn to surface the thinking-phase OpenUI hint
	// before any card renders.
	useEffect(() => {
		if (isLive && !hasLoadedPlugins) {
			void usePluginsStore.getState().load();
		}
	}, [isLive, hasLoadedPlugins]);
	const defaultCancelPendingSteer = useCallback(
		(steerId: string) => useChatStore.getState().cancelPendingSteer(steerId),
		[],
	);
	const resolvedCancelPendingSteer = onCancelPendingSteer ?? defaultCancelPendingSteer;
	const stream = useChatStore(
		useShallow((s) =>
			isLive
				? {
					text: s.streamingText,
					trace: s.streamingTrace,
					completedTools: s.completedTools,
					isSending: s.isSending,
					isQueued: s.isCurrentTurnQueued(),
					isResumedStream: s.isResumedStream,
					streamingError: s.streamingError,
					streamingStartedAt: s.streamingStartedAt,
					streamingFinishedAt: s.streamingFinishedAt,
					pendingQuestion: s.pendingQuestion,
					pendingPermission: s.pendingPermission,
				}
				: IDLE_STREAM_SNAPSHOT,
		),
	);

	const hasLivePayload = Boolean(
		isLive && (
			stream.text.trim()
			|| stream.trace.length > 0
			|| stream.completedTools.length > 0
			|| stream.pendingQuestion
			|| stream.pendingPermission
			|| stream.streamingError
			|| stream.isSending
		),
	);

	// Keep the last live snapshot across the brief gap between store reset and
	// the canonical message arriving so the tree never flickers to null.
	const lastLiveRef = useRef<typeof stream | null>(null);
	if (hasLivePayload) lastLiveRef.current = stream;

	const effectiveStream = hasLivePayload ? stream : (isLive ? lastLiveRef.current : null);
	const useLiveSource = isLive && Boolean(effectiveStream);

	const liveQuestionnaires = useMemo(() => {
		const tools = effectiveStream?.completedTools;
		if (!tools?.length) return EMPTY_QUESTIONNAIRES;
		const derived = tools.flatMap((tool): AnsweredQuestionnaireView[] => {
			const questionnaire = answeredQuestionnaireFromTool(tool);
			return questionnaire ? [{ tool, questionnaire }] : [];
		});
		return derived.length ? derived : EMPTY_QUESTIONNAIRES;
	}, [effectiveStream?.completedTools]);

	const liveMessage = useMemo<ChatMessage | null>(() => {
		if (!effectiveStream) return null;
		return {
			role: "assistant",
			content: effectiveStream.text,
			timestamp: Date.now(),
			trace: effectiveStream.trace,
			traceStartedAt: effectiveStream.streamingStartedAt ?? undefined,
			traceFinishedAt: effectiveStream.streamingFinishedAt ?? undefined,
			error: effectiveStream.streamingError || undefined,
			transient: true,
			complete: false,
		};
	}, [effectiveStream]);

	const activeQuestion = useLiveSource ? effectiveStream?.pendingQuestion : settledPendingQuestion;
	const pendingQuestion = useMemo(
		() => (activeQuestion
			? {
				questionId: activeQuestion.questionId,
				restored: activeQuestion.restored,
				card: <QuestionDialog pending={activeQuestion} />,
			}
			: undefined),
		[activeQuestion],
	);
	const permissionCard = useMemo(
		() => (useLiveSource && effectiveStream?.pendingPermission
			? <PermissionDialog pending={effectiveStream.pendingPermission} />
			: undefined),
		[useLiveSource, effectiveStream?.pendingPermission],
	);
	const resultContent = useMemo(
		() => (!isLive && onOpenDocument && documents?.length ? <OfficeDocumentCards files={documents} onOpen={onOpenDocument} /> : undefined),
		[isLive, documents, onOpenDocument],
	);

	const combinedLiveQuestionnaires = useMemo(() => {
		if (!liveAnsweredQuestionnaires?.length) return liveQuestionnaires;
		if (!liveQuestionnaires.length) return liveAnsweredQuestionnaires;
		return [...liveAnsweredQuestionnaires, ...liveQuestionnaires];
	}, [liveAnsweredQuestionnaires, liveQuestionnaires]);

	const message = useLiveSource ? liveMessage : settledMessage ?? null;
	if (!message) return null;

	// Reanimating the restored reply remounts a character-by-character DOM
	// each time the user switches back, even for text they could already read.
	const animateStreamingText = !effectiveStream?.isResumedStream;
	return (
		<div
			className="inno-active-assistant-turn [contain:layout_style]"
			data-conversation-turn={turnIndex}
			data-entry-id={useLiveSource ? undefined : settledMessage?.entryId}
		>
			<MessageBubble
				message={message}
				collapseUserToFirstLine={collapseUserToFirstLine}
				animateEntry={useLiveSource}
				animateStreamingText={animateStreamingText}
				liveBodies
				animateSettleOnMount={animateSettleOnMount}
				renderSettledSteers={renderSettledSteers}
				isStreaming={isLive}
				isQueued={useLiveSource && effectiveStream?.isQueued}
				openUiEnabled={isLive && generativeUiEnabled}
				showChannel={!isLive && showChannel}
				resolveAttachmentUrl={resolveAttachmentUrl}
				onOpenAttachment={onOpenAttachment}
				onOpenSkill={onOpenSkill}
				resolveSkillLabel={resolveSkillLabel}
				onOpenSession={onOpenSession}
				onOpenMcp={onOpenMcp}
				onInspectSubagent={onInspectSubagent}
				subagentOverview={subagentOverview}
				taskProcessDisplay={resolvedTaskProcessDisplay}
				onCancelPendingSteer={resolvedCancelPendingSteer}
				showRetry={!isLive && showRetry}
				showActions={!isLive && showActions}
				restoredQuestionContext={!isLive && Boolean(cancelledQuestions?.length)}
				resumedQuestionTurn={resumedQuestionTurn}
				hidePreloadedSkills={hidePreloadedSkills}
				interruptedAt={useLiveSource ? liveInterruptedAt : interruptedAt}
				prependedTraceSteps={useLiveSource ? livePrependedTraceSteps : prependedTraceSteps}
				cancelledQuestions={!isLive ? cancelledQuestions : undefined}
				answeredQuestionnaires={useLiveSource ? combinedLiveQuestionnaires : answeredQuestionnaires}
				pendingQuestion={pendingQuestion}
				trailingCard={permissionCard}
				resultContent={resultContent}
				onRetry={!isLive ? onRetry : undefined}
			/>
		</div>
	);
});
