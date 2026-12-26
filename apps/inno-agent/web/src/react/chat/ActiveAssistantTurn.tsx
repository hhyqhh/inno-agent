import { memo, useMemo, useRef } from "react";
import { chatStore } from "../../stores/chat-store.js";
import type { CancelledQuestion, ChatMessage, ChatTraceStep, PendingQuestion } from "../../types/chat.js";
import type { OfficeDeliverable } from "../../utils/office-deliverables.js";
import { answeredQuestionnaireFromTool, type AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { useStoreSnapshot } from "../hooks.js";
import { PermissionDialog } from "../PermissionDialog.js";
import { QuestionDialog } from "../QuestionDialog.js";
import { MessageBubble, type AttachmentOpenHandler, type AttachmentUrlResolver } from "./MessageBubble.js";
import { OfficeDocumentCards } from "./OfficeDocumentCards.js";

const EMPTY_QUESTIONNAIRES: AnsweredQuestionnaireView[] = [];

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
	onOpenSession?: (sessionId: string) => void;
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
	onOpenSession,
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
	const stream = useStoreSnapshot(chatStore, () => ({
		text: chatStore.streamingText,
		trace: chatStore.streamingTrace,
		completedTools: chatStore.completedTools,
		isSending: chatStore.isSending,
		isQueued: chatStore.isCurrentTurnQueued,
		isResumedStream: chatStore.isResumedStream,
		streamingError: chatStore.streamingError,
		streamingStartedAt: chatStore.streamingStartedAt,
		streamingFinishedAt: chatStore.streamingFinishedAt,
		pendingQuestion: chatStore.pendingQuestion,
		pendingPermission: chatStore.pendingPermission,
	}), isLive);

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
			className="inno-active-assistant-turn"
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
				showChannel={!isLive && showChannel}
				resolveAttachmentUrl={resolveAttachmentUrl}
				onOpenAttachment={onOpenAttachment}
				onOpenSkill={onOpenSkill}
				onOpenSession={onOpenSession}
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
