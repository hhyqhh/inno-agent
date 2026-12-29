import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { ArrowDown, RotateCcw, Sparkles } from "lucide-react";
import { Ring } from "ldrs/react";
import "ldrs/react/Ring.css";
import { useTranslation } from "react-i18next";
import type { AttachmentRef, CancelledQuestion, ChatMessage, ChatToolRecord, ChatTraceStep, PendingQuestion } from "../../types/chat.js";
import type { InnoModelInfo, TaskProcessDisplay } from "../../types/settings.js";
import { workspaceFileUrl } from "../../api/workspace.js";
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../stores/chat-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useAppStore } from "../../stores/app-store.js";
import { getConversationTitle } from "./conversation-title.js";
import { buildConversationTurns, ConversationMinimap } from "../ConversationMinimap.js";
import type { ConversationSearchTarget } from "./chat-scroll.js";
import {
	Button,
	Tooltip,
	useUITransition,
	WorkingLogo,
} from "../ui/index.js";
import { ActiveAssistantTurn } from "./ActiveAssistantTurn.js";
import { QuestionDialog } from "../QuestionDialog.js";
import { MessageBubble } from "./MessageBubble.js";
import { JobStreamBubbles } from "./JobStreamBubbles.js";
import { TodoWidget, extractTodoTasks } from "./TodoWidget.js";
import { answeredQuestionnaireFromTool, readRestoredQuestionPrompt } from "../../utils/questionnaire.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { finalizeTraceSteps, traceStepsFromEvents, traceStepsFromLegacy } from "../../utils/chat-trace.js";
import { formatInterruptTime } from "./trace-format.js";
import { TerminalDrawer } from "../terminal/TerminalDrawer.js";
import { turnDeliverables, type OfficeDeliverable } from "../../utils/office-deliverables.js";
import { OfficeDocumentCards } from "./OfficeDocumentCards.js";
import { createTraceTurnArrayCache, shallowEqualRecord, stabilizeOwnerArrayMap, stabilizeTraceTurnArrays } from "./turn-presentation-cache.js";

function traceContainsAssistantText(message: ChatMessage): boolean {
	if (message.trace?.some((step) => (step.kind === "progress" || step.kind === "answer") && Boolean(step.text?.trim()))) return true;
	return Boolean(message.traceEvents?.some((record) => (
		record.event.type === "text_delta" && Boolean(record.event.delta.trim())
	)));
}

function resolveTurnInterruptTime(messages: ChatMessage[], fallbackCreatedAt?: string): string | number | undefined {
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i]!;
		if (message.traceFinishedAt) return message.traceFinishedAt;
		const lastEvent = message.traceEvents?.at(-1);
		if (lastEvent?.occurredAt) return lastEvent.occurredAt;
		if (Number.isFinite(message.timestamp)) return message.timestamp;
	}
	return fallbackCreatedAt;
}

function extractMergedPrefixSteps(
	messages: ChatMessage[],
	restoredQuestionId: string,
	turnIndex: number,
	interruptedAt: string | number | undefined,
	resumedAt: string | number | undefined,
	t: ReturnType<typeof useTranslation>["t"],
): { steps: ChatTraceStep[]; questionToolCallId: string } {
	const rawSteps: ChatTraceStep[] = [];
	for (const message of messages) {
		const steps = message.trace?.length
			? message.trace
			: message.traceEvents?.length
				? finalizeTraceSteps(traceStepsFromEvents(message.traceEvents))
				: traceStepsFromLegacy(message.content, message.thinking, message.tools);
		for (const step of steps) {
			if (step.kind === "error") continue;
			rawSteps.push({
				...step,
				id: `merged:${turnIndex}:${step.id}`,
				kind: step.kind === "answer" ? "progress" : step.kind,
				status: step.isError ? "error" : "completed",
			});
		}
	}
	let matchedToolCallId: string | undefined;
	for (let i = rawSteps.length - 1; i >= 0; i -= 1) {
		const step = rawSteps[i]!;
		if (step.kind === "tool" && (step.questionId === restoredQuestionId || step.toolName === "ask_user_question")) {
			const toolCallId = step.toolCallId || `restored:${restoredQuestionId}`;
			rawSteps[i] = { ...step, status: "completed", toolCallId };
			matchedToolCallId = toolCallId;
			break;
		}
	}
	if (!matchedToolCallId) {
		matchedToolCallId = `restored:${restoredQuestionId}`;
		rawSteps.push({
			id: `merged:${turnIndex}:tool:ask_user_question:${restoredQuestionId}`,
			kind: "tool",
			status: "completed",
			title: "ask_user_question",
			toolName: "ask_user_question",
			toolCallId: matchedToolCallId,
			questionId: restoredQuestionId,
		});
	}
	const interruptedLabel = formatInterruptTime(interruptedAt);
	if (interruptedLabel) {
		const resumedLabel = formatInterruptTime(resumedAt);
		rawSteps.push({
			id: `merged:${turnIndex}:interrupt:${restoredQuestionId}`,
			kind: "system",
			status: "completed",
			title: resumedLabel
				? t("chat.trace.steps.interruptedAndResumed", "{{interruptedAt}} 会话中断 · {{resumedAt}} 恢复续接", {
					interruptedAt: interruptedLabel,
					resumedAt: resumedLabel,
				})
				: t("chat.trace.workStatus.interruptedAt", "{{time}} 曾中断", { time: interruptedLabel }),
			eventType: "session_interrupted_resumed",
		});
	}
	return { steps: rawSteps, questionToolCallId: matchedToolCallId };
}

interface ChatConversationProps {
	chat: {
		messages: ChatMessage[];
		isSending: boolean;
		isLoadingHistory: boolean;
		isRestoringQuestionTurn?: boolean;
		/** A manual job run is streaming into this conversation — the empty
		 *  session placeholder must not cover the live job timeline. */
		jobStreaming: boolean;
		/** Whether the manual job stream belongs to this conversation. */
		jobStreamInCurrentSession: boolean;
		activeTools?: ChatToolRecord[];
		completedTools?: ChatToolRecord[];
		pendingQuestion: PendingQuestion | null;
		pendingPermission?: unknown;
	};
	/** Collapse user messages to their first line (job-prompt turns). */
	collapseUserMessages?: boolean;
	/** Floating notice rendered over the top of the conversation column. */
	topOverlay?: ReactNode;
	queuePanel?: ReactNode;
	scrollRef: RefObject<HTMLDivElement | null>;
	sessionId?: string | null;
	searchTarget?: ConversationSearchTarget | null;
	onSearchTargetHandled?: (target: ConversationSearchTarget) => void;
	onScroll: () => void;
	onPauseAutoScroll: () => void;
	showLatestButton: boolean;
	onJumpToLatest: () => void;
	busyBlocker: ReactNode;
	composer: ReactNode;
	/** "随便问问" entry icon, rendered in the conversation header. */
	btwControl?: ReactNode;
	/** "随便问问" floating panel, rendered above the composer layer. */
	btwPanel?: ReactNode;
	onOpenAttachment: (file: AttachmentRef) => void;
	onOpenDocument?: (file: OfficeDeliverable) => void;
	onOpenSkill: (skillName: string) => void;
	onOpenSession?: (sessionId: string) => void;
	onEditMessage: (message: ChatMessage) => void;
	canRetry: boolean;
	onRetry: () => void;
	wsError: string;
	/** Session topic shown in the conversation header. */
	sessionTitle?: string;
	/** True once the server has recorded a deliberate session topic. */
	sessionHasTopic?: boolean;
	/** The selected session is still loading its history. */
	sessionOpening?: boolean;
	/** Existing-workspace switcher rendered next to the title. */
	workspaceControl?: ReactNode;
	/** Electron app-level title bar mount. Undefined keeps the browser header inline. */
	desktopHeaderHost?: HTMLDivElement | null;
	/** Reserve room for the desktop chrome's workspace button when collapsed. */
	workspaceCollapsed?: boolean;
	/** When the session sidebar is collapsed its floating expand button overlaps the header's left edge. */
	sidebarCollapsed?: boolean;
}

const EMPTY_DOCUMENTS: OfficeDeliverable[] = [];
const EMPTY_MODELS: readonly InnoModelInfo[] = [];
const HISTORY_TURNS_PER_FRAME = 4;
const LIVE_HISTORY_TURNS_PER_FRAME = 2;
const LIVE_HISTORY_INITIAL_DELAY_MS = 120;
const SEARCH_HIGHLIGHT_MS = 3000;

function LiveTodoWidget({
	messages,
	activeTools,
	completedTools,
}: {
	messages: ChatMessage[];
	activeTools?: ChatToolRecord[];
	completedTools?: ChatToolRecord[];
}) {
	const storeTools = useChatStore(
		useShallow((s) => ({
			activeTools: s.activeTools,
			completedTools: s.completedTools,
		})),
	);
	const resolvedActiveTools = activeTools ?? storeTools.activeTools;
	const resolvedCompletedTools = completedTools ?? storeTools.completedTools;
	const todoTasks = useMemo(
		() => extractTodoTasks({
			messages,
			activeTools: resolvedActiveTools,
			completedTools: resolvedCompletedTools,
		}),
		[messages, resolvedActiveTools, resolvedCompletedTools],
	);
	return todoTasks ? <TodoWidget tasks={todoTasks} /> : null;
}

const SettledMessageRow = memo(function SettledMessageRow({
	turnIndex, message, collapseUserToFirstLine, availableModels, taskProcessDisplay, onCancelPendingSteer,
	animateEntry, liveBodies, renderSettledSteers, showChannel, resolveAttachmentUrl, onOpenAttachment,
	onOpenSkill, onOpenSession, onEdit, showRetry, showActions, followedByRestoredAnswer, resumedQuestionTurn,
	hidePreloadedSkills, interruptedAt, prependedTraceSteps, cancelledQuestions, answeredQuestionnaires,
	pendingQuestion, documents, onOpenDocument, onRetry,
}: {
	turnIndex?: number;
	message: ChatMessage;
	collapseUserToFirstLine: boolean;
	availableModels?: readonly InnoModelInfo[];
	taskProcessDisplay: TaskProcessDisplay;
	onCancelPendingSteer: (steerId: string) => Promise<boolean> | boolean;
	animateEntry: boolean;
	liveBodies: boolean;
	renderSettledSteers?: boolean;
	showChannel: boolean;
	resolveAttachmentUrl: (file: AttachmentRef) => string | undefined;
	onOpenAttachment: (file: AttachmentRef) => void;
	onOpenSkill: (skillName: string) => void;
	onOpenSession?: (sessionId: string) => void;
	onEdit?: (message: ChatMessage) => void;
	showRetry: boolean;
	showActions: boolean;
	followedByRestoredAnswer: boolean;
	resumedQuestionTurn: boolean;
	hidePreloadedSkills: boolean;
	interruptedAt?: string | number;
	prependedTraceSteps?: ChatTraceStep[];
	cancelledQuestions?: CancelledQuestion[];
	answeredQuestionnaires?: AnsweredQuestionnaireView[];
	pendingQuestion?: PendingQuestion | null;
	documents: OfficeDeliverable[];
	onOpenDocument?: (file: OfficeDeliverable) => void;
	onRetry: () => void;
}) {
	// Memoize the deliverable cards per row so a parent re-render does not
	// allocate a fresh JSX element and defeat MessageBubble's React.memo.
	const resultContent = useMemo(
		() => (onOpenDocument && documents.length ? <OfficeDocumentCards files={documents} onOpen={onOpenDocument} /> : undefined),
		[documents, onOpenDocument],
	);
	const questionPayload = useMemo(
		() => (pendingQuestion ? { questionId: pendingQuestion.questionId, restored: pendingQuestion.restored, card: <QuestionDialog pending={pendingQuestion} /> } : undefined),
		[pendingQuestion],
	);
	return (
		<div className="inno-history-message-row [contain:layout_style]" data-conversation-turn={turnIndex} data-entry-id={message.entryId}>
			<MessageBubble
				message={message} collapseUserToFirstLine={collapseUserToFirstLine} availableModels={availableModels}
				taskProcessDisplay={taskProcessDisplay} onCancelPendingSteer={onCancelPendingSteer}
				animateEntry={animateEntry} liveBodies={liveBodies} renderSettledSteers={renderSettledSteers}
				showChannel={showChannel} resolveAttachmentUrl={resolveAttachmentUrl} onOpenAttachment={onOpenAttachment}
				onOpenSkill={onOpenSkill} onOpenSession={onOpenSession} onEdit={onEdit} showRetry={showRetry} showActions={showActions}
				restoredQuestionContext={followedByRestoredAnswer || Boolean(cancelledQuestions?.length)}
				resumedQuestionTurn={resumedQuestionTurn} hidePreloadedSkills={hidePreloadedSkills}
				interruptedAt={interruptedAt} prependedTraceSteps={prependedTraceSteps} cancelledQuestions={cancelledQuestions}
				answeredQuestionnaires={answeredQuestionnaires} pendingQuestion={questionPayload} resultContent={resultContent} onRetry={onRetry}
			/>
		</div>
	);
});

export const ChatConversation = memo(function ChatConversation({
	chat,
	collapseUserMessages = false,
	topOverlay,
	queuePanel,
	scrollRef,
	sessionId,
	searchTarget,
	onSearchTargetHandled,
	onScroll,
	onPauseAutoScroll,
	showLatestButton,
	onJumpToLatest,
	busyBlocker,
	composer,
	btwControl,
	btwPanel,
	onOpenAttachment,
	onOpenDocument,
	onOpenSkill,
	onOpenSession,
	onEditMessage,
	canRetry,
	onRetry,
	wsError,
	sessionTitle,
	sessionHasTopic = false,
	sessionOpening = false,
	workspaceControl,
	desktopHeaderHost,
	workspaceCollapsed = false,
	sidebarCollapsed = false,
}: ChatConversationProps) {
	const { t } = useTranslation();
	const transition = useUITransition("layout");
	const mode = useAppStore((s) => s.workspaceMode);
	const titleIsTab = Boolean(desktopHeaderHost) && mode === "full";
	const [showHistoryLoading, setShowHistoryLoading] = useState(false);
	useEffect(() => {
		const shouldShow = chat.isLoadingHistory && chat.messages.length === 0;
		if (!shouldShow) {
			setShowHistoryLoading(false);
			return;
		}
		const timer = window.setTimeout(() => setShowHistoryLoading(true), 500);
		return () => window.clearTimeout(timer);
	}, [chat.isLoadingHistory, chat.messages.length]);
	const conversationTurns = useMemo(() => buildConversationTurns(chat.messages), [chat.messages]);
	const firstMessage = chat.messages[0];
	// Derive the progressive history window scope from the loaded message list
	// itself (not useSessionsStore.getState().currentSessionId, which updates one render before
	// chatStore swaps messages on session switch). Using renderKey keeps the
	// scope stable when an optimistic first user message turns canonical.
	const historyScopeKey = firstMessage
		? (firstMessage.renderKey ?? firstMessage.entryId ?? firstMessage.timestamp)
		: null;
	// Keep room for the resumed stream's own Markdown and layout work.
	const historyBatchSize = chat.isSending || chat.jobStreamInCurrentSession ? LIVE_HISTORY_TURNS_PER_FRAME : HISTORY_TURNS_PER_FRAME;
	const initialFirstTurn = Math.max(0, conversationTurns.length - historyBatchSize);
	const [historyWindow, setHistoryWindow] = useState({ scopeKey: historyScopeKey, firstTurn: initialFirstTurn });
	if (historyWindow.scopeKey !== historyScopeKey) {
		setHistoryWindow({ scopeKey: historyScopeKey, firstTurn: initialFirstTurn });
	}
	const firstVisibleTurn = Math.min(historyWindow.firstTurn, Math.max(0, conversationTurns.length - 1));
	const firstVisibleMessage = conversationTurns[firstVisibleTurn]?.startMessageIndex ?? 0;
	const historyContentRef = useRef<HTMLDivElement>(null);
	const searchHighlightRef = useRef<number | null>(null);
	const clearSearchHighlight = useCallback(() => {
		if (searchHighlightRef.current !== null) window.clearTimeout(searchHighlightRef.current);
		globalThis.CSS?.highlights?.delete("conversation-search");
		searchHighlightRef.current = null;
	}, []);
	useLayoutEffect(() => clearSearchHighlight, [clearSearchHighlight, sessionId]);
	const prependAnchorRef = useRef<{ scopeKey: unknown; firstTurn: number; element: Element } | null>(null);
	useLayoutEffect(() => {
		const anchor = prependAnchorRef.current;
		const scroll = scrollRef.current;
		const content = historyContentRef.current;
		if (!anchor || anchor.scopeKey !== historyScopeKey || anchor.firstTurn !== firstVisibleTurn || !scroll || !content) return;
		prependAnchorRef.current = null;
		if (anchor.element.parentElement === content) {
			// The previous first row starts at the lane's top. Read its new
			// offset only after insertion so live updates cannot force layout
			// once before the prepend and again during the commit.
			const prependedHeight = anchor.element.getBoundingClientRect().top - content.getBoundingClientRect().top;
			scroll.scrollTop += prependedHeight;
		}
	}, [historyScopeKey, firstVisibleTurn, scrollRef]);
	useEffect(() => {
		if (firstVisibleTurn === 0) return;
		// Mount the newest turns first. Give the browser a paint before
		// parsing and laying out each older batch, and cancel on navigation.
		let frame: number | undefined;
		const scheduleBatch = () => {
			frame = requestAnimationFrame(() => {
				frame = requestAnimationFrame(() => {
					const nextTurn = Math.max(0, firstVisibleTurn - historyBatchSize);
					const element = historyContentRef.current?.firstElementChild;
					prependAnchorRef.current = element ? { scopeKey: historyScopeKey, firstTurn: nextTurn, element } : null;
					setHistoryWindow({ scopeKey: historyScopeKey, firstTurn: nextTurn });
				});
			});
		};
		// Replay and the first history batch competed for the same frames when
		// restoring a running turn. Let the live turn paint before backfilling.
		const delay = historyBatchSize === LIVE_HISTORY_TURNS_PER_FRAME && firstVisibleTurn === initialFirstTurn;
		const timer = delay ? window.setTimeout(scheduleBatch, LIVE_HISTORY_INITIAL_DELAY_MS) : undefined;
		if (!delay) scheduleBatch();
		return () => {
			if (timer !== undefined) window.clearTimeout(timer);
			if (frame !== undefined) cancelAnimationFrame(frame);
			prependAnchorRef.current = null;
		};
	}, [historyScopeKey, firstVisibleTurn, historyBatchSize, initialFirstTurn]);
	useEffect(() => {
		const content = historyContentRef.current;
		if (!searchTarget || !content || sessionOpening || chat.isLoadingHistory) return;
		let target = Array.from(content.querySelectorAll<HTMLElement>("[data-entry-id]"))
			.find((row) => row.dataset.entryId === searchTarget.entryId);
		if (!target && firstVisibleTurn > 0) return;
		if (!target) {
			// A merged trace can represent a matching entry without its own row.
			const index = chat.messages.findIndex((message) => message.entryId === searchTarget.entryId);
			const turn = conversationTurns.find((candidate) => index >= candidate.startMessageIndex && index <= candidate.endMessageIndex);
			if (turn) target = content.querySelector<HTMLElement>(`[data-conversation-turn="${turn.index}"]`) ?? undefined;
		}
		if (target) {
			// The normal bottom pin treats programmatic scrolling as non-user
			// input. Release it first; a smooth scroll could also be interrupted
			// by the scroll correction when an earlier batch is prepended.
			onPauseAutoScroll();
			clearSearchHighlight();
			const query = searchTarget.query?.trim();
			if (query && globalThis.CSS?.highlights && typeof Highlight !== "undefined") {
				const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
				const nodes: Text[] = [];
				while (walker.nextNode()) {
					const node = walker.currentNode as Text;
					if (!node.parentElement?.closest("button, [aria-hidden='true']")) nodes.push(node);
				}
				const text = nodes.map((node) => node.data).join("");
				const ranges: Range[] = [];
				const expression = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
				for (const match of text.matchAll(expression)) {
					let offset = 0;
					let start: { node: Text; offset: number } | undefined;
					for (const node of nodes) {
						const end = offset + node.length;
						if (!start && match.index! < end) start = { node, offset: match.index! - offset };
						if (start && match.index! + match[0].length <= end) {
							const range = document.createRange();
							range.setStart(start.node, start.offset);
							range.setEnd(node, match.index! + match[0].length - offset);
							ranges.push(range);
							break;
						}
						offset = end;
					}
				}
				if (ranges.length) CSS.highlights.set("conversation-search", new Highlight(...ranges));
			}
			searchHighlightRef.current = window.setTimeout(clearSearchHighlight, SEARCH_HIGHLIGHT_MS);
			target.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
		}
		onSearchTargetHandled?.(searchTarget);
	}, [chat.isLoadingHistory, chat.messages, clearSearchHighlight, conversationTurns, firstVisibleTurn, onPauseAutoScroll, onSearchTargetHandled, searchTarget, sessionOpening]);
	const visibleSessionTitle = getConversationTitle(chat.messages, sessionTitle, sessionHasTopic || sessionOpening, t("nav.newChat", "新建会话"));
	const turnIndexByStartMessage = useMemo(
		() => new Map(conversationTurns.map((turn) => [turn.startMessageIndex, turn.index])),
		[conversationTurns],
	);
	const turnStartByMessageIndex = useMemo(() => {
		const map = new Map<number, number>();
		for (const turn of conversationTurns) {
			for (let index = turn.startMessageIndex; index <= turn.endMessageIndex; index += 1) {
				map.set(index, turn.startMessageIndex);
			}
		}
		return map;
	}, [conversationTurns]);
	const lastAssistantMessageIndexes = useMemo(() => {
		const indexes = new Set<number>();
		for (const turn of conversationTurns) {
			for (let index = turn.endMessageIndex; index >= turn.startMessageIndex; index -= 1) {
				const candidate = chat.messages[index];
				if (candidate?.role === "assistant" && candidate.notificationKind !== "scheduler") {
					indexes.add(index);
					break;
				}
			}
		}
		return indexes;
	}, [chat.messages, conversationTurns]);
	const liveChatTurn = chat.isSending && !chat.isRestoringQuestionTurn && !chat.jobStreamInCurrentSession;
	const liveJobTurn = chat.jobStreaming && chat.jobStreamInCurrentSession;
	const showLatestActivityRing = liveChatTurn || liveJobTurn || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission);
	const settledLiveJobTurn = useDeferredValue(liveJobTurn);
	const prevTraceArraysRef = useRef(createTraceTurnArrayCache());
	const prevDocumentsRef = useRef(new Map<number, OfficeDeliverable[]>());
	const traceTurnPresentation = useMemo(() => {
		const coveredAssistantIndexes = new Set<number>();
		const coveredUserIndexes = new Set<number>();
		const steeredTimelineOwnerStarts = new Set<number>();
		const steeredAnchorStartByTurnStart = new Map<number, number>();
		const actionOwnerIndexes = new Set<number>();
		const resumedAssistantIndexes = new Set<number>();
		const continuationIndexes = new Set<number>();
		const cancelledQuestionsByOwner = new Map<number, CancelledQuestion[]>();
		const questionnairesByOwner = new Map<number, AnsweredQuestionnaireView[]>();
		const prependedStepsByOwner = new Map<number, ChatTraceStep[]>();
		const interruptedAtByOwner = new Map<number, string | number>();
		const prependedStepsByTurnStart = new Map<number, ChatTraceStep[]>();
		const interruptedAtByTurnStart = new Map<number, string | number>();
		const restoredQuestionnairesByTurnStart = new Map<number, AnsweredQuestionnaireView[]>();

		for (let turnIdx = 0; turnIdx < conversationTurns.length; turnIdx += 1) {
			const turn = conversationTurns[turnIdx]!;
			const assistantIndexes: number[] = [];
			const cancelledQuestions: CancelledQuestion[] = [];
			for (let index = turn.startMessageIndex; index <= turn.endMessageIndex; index += 1) {
				const message = chat.messages[index];
				// Background notifications (btw brought-back notes, compaction dividers,
				// scheduler reminders) are standalone items and must never be folded into
				// the main assistant turn's trace owner via coveredAssistantIndexes.
				const isStandaloneNotification = Boolean(
					message?.notificationKind || message?.content?.startsWith("📌 旁注问答"),
				);
				if (message?.role === "assistant" && !isStandaloneNotification) assistantIndexes.push(index);
				if (message?.cancelledQuestions) cancelledQuestions.push(...message.cancelledQuestions);
			}
			const traceCandidates = assistantIndexes.filter((index) => {
				const message = chat.messages[index];
				return Boolean(message?.trace?.length || message?.traceEvents?.length) && traceContainsAssistantText(message);
			});
			const ownerIndex = traceCandidates.find((index) => Boolean(chat.messages[index]?.traceEvents?.length)) ?? traceCandidates.at(-1);
			const previousReplyIndex = ownerIndex ?? assistantIndexes.at(-1);
			const inheritedSteps = prependedStepsByTurnStart.get(turn.startMessageIndex);
			const inheritedInterruptedAt = interruptedAtByTurnStart.get(turn.startMessageIndex);
			const inheritedQuestionnaires = restoredQuestionnairesByTurnStart.get(turn.startMessageIndex);

			const nextTurn = conversationTurns[turnIdx + 1];
			const restoredPrompt = nextTurn?.userMessage ? readRestoredQuestionPrompt(nextTurn.userMessage.content) : null;
			const nextTurnHasAssistant = Boolean(
				nextTurn && chat.messages.slice(nextTurn.startMessageIndex, nextTurn.endMessageIndex + 1).some((m) => m.role === "assistant"),
			);
			const nextTurnIsLive = Boolean(nextTurn && liveChatTurn && turnIdx + 1 === conversationTurns.length - 1);

			// Merge the pre-restart question turn + restored prompt into the continuation
			// turn so the user sees one continuous work timeline instead of two split blocks.
			if (restoredPrompt && nextTurn && (nextTurnHasAssistant || nextTurnIsLive) && assistantIndexes.length > 0) {
				for (const index of assistantIndexes) coveredAssistantIndexes.add(index);
				coveredUserIndexes.add(nextTurn.startMessageIndex);
				const turnAssistantMessages = assistantIndexes.map((index) => chat.messages[index]!);
				const turnInterruptedAt = resolveTurnInterruptTime(turnAssistantMessages, restoredPrompt.createdAt);
				const resumedAt = nextTurn.userMessage?.timestamp;
				const { steps: mergedSteps, questionToolCallId } = extractMergedPrefixSteps(
					turnAssistantMessages,
					restoredPrompt.questionId,
					turnIdx,
					turnInterruptedAt,
					resumedAt,
					t,
				);
				const turnQuestionnaires = turnAssistantMessages.flatMap((message) => (message.tools ?? []).flatMap((tool) => {
					const questionnaire = answeredQuestionnaireFromTool(tool);
					return questionnaire ? [{ tool, questionnaire }] : [];
				}));
				const restoredView: AnsweredQuestionnaireView = {
					tool: {
						toolCallId: questionToolCallId,
						toolName: "ask_user_question",
						args: {},
						isError: false,
					},
					questionnaire: restoredPrompt.questionnaire,
					restored: true,
					createdAt: restoredPrompt.createdAt,
				};
				prependedStepsByTurnStart.set(nextTurn.startMessageIndex, [...(inheritedSteps ?? []), ...mergedSteps]);
				if (turnInterruptedAt !== undefined) {
					interruptedAtByTurnStart.set(nextTurn.startMessageIndex, turnInterruptedAt);
				} else if (inheritedInterruptedAt !== undefined) {
					interruptedAtByTurnStart.set(nextTurn.startMessageIndex, inheritedInterruptedAt);
				}
				restoredQuestionnairesByTurnStart.set(nextTurn.startMessageIndex, [
					...(inheritedQuestionnaires ?? []),
					...turnQuestionnaires,
					restoredView,
				]);
				continue;
			}

			if (previousReplyIndex !== undefined && turn.userMessage && readRestoredQuestionPrompt(turn.userMessage.content)) {
				for (const index of assistantIndexes) continuationIndexes.add(index);
			}
			if (cancelledQuestions.length) cancelledQuestionsByOwner.set(previousReplyIndex ?? turn.endMessageIndex, cancelledQuestions);

			const turnQuestionnaires = assistantIndexes.flatMap((index) => (chat.messages[index]?.tools ?? []).flatMap((tool) => {
				const questionnaire = answeredQuestionnaireFromTool(tool);
				return questionnaire ? [{ tool, questionnaire }] : [];
			}));
			const allQuestionnaires = [...(inheritedQuestionnaires ?? []), ...turnQuestionnaires];
			const effectiveOwner = ownerIndex ?? (inheritedSteps?.length || allQuestionnaires.length ? previousReplyIndex : undefined);
			if (effectiveOwner === undefined) continue;
			actionOwnerIndexes.add(effectiveOwner);
			for (const index of assistantIndexes) {
				if (index !== effectiveOwner) coveredAssistantIndexes.add(index);
			}
			if (inheritedSteps?.length) prependedStepsByOwner.set(effectiveOwner, inheritedSteps);
			if (inheritedInterruptedAt !== undefined) interruptedAtByOwner.set(effectiveOwner, inheritedInterruptedAt);
			if (allQuestionnaires.length) questionnairesByOwner.set(effectiveOwner, allQuestionnaires);

			// Deterministic steer-span ownership: when the backend recorded
			// `traceBaselineIndex` on a steered turn, every intermediate message
			// in `(traceBaselineIndex, effectiveOwner)` (both intermediate assistant
			// fragments and steered user messages) belongs to this single trace
			// owner. Hide them from the outer list so AgentTraceTimeline renders
			// each steered bubble once with zero orphan assistant shells.
			const ownerMsg = chat.messages[effectiveOwner];
			const hasSteerInTrace = Boolean(
				ownerMsg?.trace?.some((s) => s.kind === "steer")
				|| ownerMsg?.traceEvents?.some((r) => r.event.type === "turn_steered"),
			);
			if (
				hasSteerInTrace
				&& typeof ownerMsg?.traceBaselineIndex === "number"
				&& ownerMsg.traceBaselineIndex >= 0
				&& effectiveOwner > ownerMsg.traceBaselineIndex + 1
			) {
				for (let idx = ownerMsg.traceBaselineIndex + 1; idx < effectiveOwner; idx += 1) {
					const intermediate = chat.messages[idx];
					if (!intermediate) continue;
					const isStandaloneNotification = Boolean(
						intermediate.notificationKind || intermediate.content?.startsWith("📌 旁注问答"),
					);
					if (intermediate.role === "assistant" && !isStandaloneNotification) {
						coveredAssistantIndexes.add(idx);
					} else if (intermediate.role === "user") {
						coveredUserIndexes.add(idx);
					}
				}
				steeredTimelineOwnerStarts.add(turn.startMessageIndex);
				steeredAnchorStartByTurnStart.set(turn.startMessageIndex, ownerMsg.traceBaselineIndex);
			}
		}
		prevTraceArraysRef.current = stabilizeTraceTurnArrays(prevTraceArraysRef.current, {
			cancelled: cancelledQuestionsByOwner, questionnaires: questionnairesByOwner, prepended: prependedStepsByOwner,
		});
		return {
			coveredAssistantIndexes,
			coveredUserIndexes,
			steeredTimelineOwnerStarts,
			steeredAnchorStartByTurnStart,
			actionOwnerIndexes,
			resumedAssistantIndexes,
			continuationIndexes,
			cancelledQuestionsByOwner,
			questionnairesByOwner,
			prependedStepsByOwner,
			interruptedAtByOwner,
			prependedStepsByTurnStart,
			interruptedAtByTurnStart,
			restoredQuestionnairesByTurnStart,
		};
	}, [chat.messages, conversationTurns, liveChatTurn, t]);
	const lastTurn = conversationTurns.at(-1);
	const lastTurnStart = lastTurn?.startMessageIndex ?? null;
	const assistantOwnerIndexByTurnStart = useMemo(() => {
		const map = new Map<number, number>();
		for (const turn of conversationTurns) {
			let owner = -1;
			for (let index = turn.startMessageIndex; index <= turn.endMessageIndex; index += 1) {
				if (chat.messages[index]?.role === "assistant" && traceTurnPresentation.actionOwnerIndexes.has(index)) {
					owner = index;
					break;
				}
			}
			if (owner < 0) {
				for (let index = turn.endMessageIndex; index >= turn.startMessageIndex; index -= 1) {
					const candidate = chat.messages[index];
					if (
						candidate?.role === "assistant"
						&& candidate.notificationKind !== "scheduler"
						&& !traceTurnPresentation.coveredAssistantIndexes.has(index)
					) {
						owner = index;
						break;
					}
				}
			}
			if (owner >= 0) map.set(turn.startMessageIndex, owner);
		}
		return map;
	}, [chat.messages, conversationTurns, traceTurnPresentation]);
	const lastTurnAssistantOwnerIndex = lastTurnStart !== null
		? (assistantOwnerIndexByTurnStart.get(lastTurnStart) ?? -1)
		: -1;
	// Keep every turn that streamed in this session mounted under its stable
	// `active-turn:<turnStart>` key across both live -> settled handoff AND
	// subsequent turns in the same conversation, so sending a follow-up message
	// never unmounts/remounts the previous reply's Markdown/code/chart tree.
	const handedOffTurnStartsRef = useRef<Set<number>>(new Set());
	const animateSettleTurnStartsRef = useRef<Set<number>>(new Set());
	const prevLiveChatTurnRef = useRef(false);
	const handedOffSessionRef = useRef<string | null | undefined>(sessionId);
	if (handedOffSessionRef.current !== sessionId) {
		handedOffSessionRef.current = sessionId;
		handedOffTurnStartsRef.current.clear();
		animateSettleTurnStartsRef.current.clear();
		prevLiveChatTurnRef.current = false;
	}
	if (chat.messages.length === 0 && !liveChatTurn) {
		handedOffTurnStartsRef.current.clear();
		animateSettleTurnStartsRef.current.clear();
	}
	const lastTurnAnchor = lastTurnStart !== null
		? (traceTurnPresentation.steeredAnchorStartByTurnStart.get(lastTurnStart) ?? lastTurnStart)
		: null;
	if (liveChatTurn && lastTurnAnchor !== null) {
		handedOffTurnStartsRef.current.add(lastTurnAnchor);
	} else if (prevLiveChatTurnRef.current && !liveChatTurn && lastTurnAnchor !== null) {
		// Anchor steered turns back to `traceBaselineIndex` (the original user
		// message index from before mid-turn steers persisted) so React reuses the
		// exact same ActiveAssistantTurn / Markdown / Timeline fiber in place
		// instead of unmounting and remounting the entire tree on settle.
		if (!handedOffTurnStartsRef.current.has(lastTurnAnchor)) {
			handedOffTurnStartsRef.current.add(lastTurnAnchor);
			animateSettleTurnStartsRef.current.add(lastTurnAnchor);
		}
	}
	prevLiveChatTurnRef.current = liveChatTurn;
	useEffect(() => {
		const validStarts = new Set(conversationTurns.map((turn) => turn.startMessageIndex));
		for (const anchor of traceTurnPresentation.steeredAnchorStartByTurnStart.values()) {
			validStarts.add(anchor);
		}
		for (const turnStart of handedOffTurnStartsRef.current) {
			if (!validStarts.has(turnStart)) handedOffTurnStartsRef.current.delete(turnStart);
		}
	}, [conversationTurns, traceTurnPresentation.steeredAnchorStartByTurnStart]);
	const activeTurnStartMessage = settledLiveJobTurn ? lastTurn?.startMessageIndex : undefined;
	// The message that carries "regenerate": the last visible assistant record of
	// the final turn. A trailing record folded into the trace timeline (e.g. a
	// scheduler push merged into the previous turn) renders nothing, so anchoring
	// retry to the raw last index would hide the button entirely.
	const retryOwnerIndex = useMemo(() => {
		const lastTurn = conversationTurns.at(-1);
		if (!lastTurn) return -1;
		for (let index = lastTurn.endMessageIndex; index >= lastTurn.startMessageIndex; index -= 1) {
			const candidate = chat.messages[index];
			if (candidate?.role !== "assistant") continue;
			if (candidate.notificationKind === "scheduler") continue;
			if (traceTurnPresentation.coveredAssistantIndexes.has(index)) continue;
			return index;
		}
		// An unanswered turn (aborted before any assistant reply): retry hangs on
		// the user message itself.
		return chat.messages[lastTurn.startMessageIndex]?.role === "user" ? lastTurn.startMessageIndex : -1;
	}, [chat.messages, conversationTurns, traceTurnPresentation]);
	const multiChannel = useMemo(() => {
		const channels = new Set<string>();
		for (const message of chat.messages) {
			if (message.channel) {
				channels.add(message.channel);
				if (channels.size > 1) return true;
			}
		}
		return false;
	}, [chat.messages]);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const { availableModels, taskProcessDisplay } = useSettingsStore(
		useShallow((s) => ({
			availableModels: s.settings?.availableModels ?? s.settings?.configuredModels ?? EMPTY_MODELS,
			taskProcessDisplay: s.settings?.ui?.taskProcessDisplay ?? "summary",
		})),
	);
	const cancelPendingSteer = useCallback((steerId: string) => useChatStore.getState().cancelPendingSteer(steerId), []);
	const documentsByOwner = useMemo(() => {
		const result = new Map<number, OfficeDeliverable[]>();
		for (const turn of conversationTurns) {
			// Scan only this turn's message indices in O(turnLength) instead of
			// copying actionOwnerIndexes / lastAssistantMessageIndexes sets per turn.
			let owner: number | undefined;
			for (let idx = turn.startMessageIndex; idx <= turn.endMessageIndex; idx++) {
				if (traceTurnPresentation.actionOwnerIndexes.has(idx)) {
					owner = idx;
					break;
				}
			}
			if (owner === undefined) {
				for (let idx = turn.startMessageIndex; idx <= turn.endMessageIndex; idx++) {
					if (lastAssistantMessageIndexes.has(idx)) {
						owner = idx;
						break;
					}
				}
			}
			if (owner !== undefined) {
				const messages = chat.messages.slice(turn.startMessageIndex, turn.endMessageIndex + 1);
				const files = turnDeliverables(messages, activeWorkspaceId);
				// Omit empty arrays so rows fall back to the shared EMPTY_DOCUMENTS
				// constant and keep React.memo intact when new turns are appended.
				if (files.length > 0) result.set(owner, files);
			}
		}
		prevDocumentsRef.current = stabilizeOwnerArrayMap(prevDocumentsRef.current, result, shallowEqualRecord);
		return result;
	}, [chat.messages, conversationTurns, activeWorkspaceId, traceTurnPresentation, lastAssistantMessageIndexes]);
	const resolveAttachmentUrl = useCallback(
		(file: AttachmentRef) => workspaceFileUrl(file.path, activeWorkspaceId ?? undefined),
		[activeWorkspaceId],
	);
	const conversationHeader = (
		<header className={`inno-conversation-header relative z-[5] flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--inno-border)] bg-[var(--inno-chat-bg)] pr-4 ${workspaceCollapsed ? "pr-14" : ""} ${sidebarCollapsed ? "inno-conversation-header--sidebar-collapsed" : "pl-4"}`}>
			<div className="inno-conversation-heading flex min-w-0 items-center gap-2.5">
				{!titleIsTab ? <Tooltip label={visibleSessionTitle} tier="passive" onlyWhenTruncated>
					<motion.span layout={desktopHeaderHost ? "position" : false} layoutId={desktopHeaderHost ? "inno-conversation-title" : undefined} layoutDependency={mode} transition={transition} className="inno-conversation-title min-w-0 truncate text-[length:calc(var(--inno-ui-font-size)+1px)] font-semibold text-[var(--inno-text)]">{visibleSessionTitle}</motion.span>
				</Tooltip> : null}
				{workspaceControl ? <div aria-hidden={titleIsTab || undefined} inert={titleIsTab} className="inno-conversation-workspace-control shrink-0">{workspaceControl}</div> : null}
			</div>
			{btwControl ? <div className="inno-conversation-header-actions ml-auto flex shrink-0 items-center">{btwControl}</div> : null}
		</header>
	);
	const renderedConversationHeader = desktopHeaderHost === undefined
		? conversationHeader
		: desktopHeaderHost
			? createPortal(conversationHeader, desktopHeaderHost)
			: null;

	return (
		<section className="relative flex h-full min-h-0 min-w-0 flex-col overflow-clip bg-[var(--inno-chat-bg)]">
			{topOverlay}
			{renderedConversationHeader}
			<div className="conversation-stage @container/conversation-stage relative flex-1 min-h-0 [--inno-conversation-composer-bottom:calc(12px+env(safe-area-inset-bottom,0px))]">
				{queuePanel}
				<div
					ref={scrollRef}
					onScroll={onScroll}
					className="chat-scroll inno-scroll-corner-fade h-full min-h-0 overflow-y-scroll px-4 pt-4"
				>
					<div ref={historyContentRef} data-conversation-content data-edit-disabled={chat.isSending || chat.pendingQuestion ? "true" : undefined} className="mx-auto flex min-w-0 max-w-[780px] flex-col gap-3">
						{showHistoryLoading && chat.isLoadingHistory && chat.messages.length === 0 ? (
							<div className="flex h-full flex-col items-center justify-center pt-20 text-[var(--inno-text-muted)]">
								<WorkingLogo className="mb-3 w-[42px] h-8" />
								<p className="text-sm">{t("chat.loadingSession")}</p>
							</div>
						) : null}

						{!chat.isLoadingHistory && chat.messages.length === 0 && !chat.isSending && !chat.jobStreamInCurrentSession ? (
							<div className="flex flex-col items-center justify-center pt-20 text-center text-[var(--inno-text-muted)]">
								<div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]"><Sparkles size={18} /></div>
								<p className="text-sm font-medium text-[var(--inno-text)]">{t("chat.emptySessionTitle")}</p>
								<p className="mt-1 text-xs">{t("chat.emptySessionHint")}</p>
							</div>
						) : null}

						{(() => {
							const rows: ReactNode[] = [];
							let renderedLiveTurnInList = false;
							chat.messages.slice(firstVisibleMessage).forEach((message, visibleIndex) => {
								const index = firstVisibleMessage + visibleIndex;
								const turnIndex = turnIndexByStartMessage.get(index);
								const turnStart = turnStartByMessageIndex.get(index);
								const rowTurnIndex = turnStart !== undefined ? turnIndexByStartMessage.get(turnStart) : turnIndex;
								const hidePreloadedSkills = rowTurnIndex !== undefined && rowTurnIndex > 0;
								// Prefer message.renderKey (preserved across optimistic -> canonical
								// handoff) or entryId/timestamp, independent of useSessionsStore.getState().currentSessionId
								// so switching sessions never remounts the outgoing session's messages
								// during the frame before chatStore loads the target session.
								const messageKey = `${message.renderKey ?? message.entryId ?? message.timestamp}-${index}`;
								if (message.notificationKind === "scheduler") return;
								if (message.role === "user" && traceTurnPresentation.coveredUserIndexes.has(index)) return;
								if (message.role === "assistant" && traceTurnPresentation.coveredAssistantIndexes.has(index)) return;
								if (settledLiveJobTurn && index === chat.messages.length - 1 && message.role === "assistant") return;
								const isActiveTurnAssistant = activeTurnStartMessage !== undefined && index >= activeTurnStartMessage && message.role === "assistant";
								const isTurnActionOwner = lastAssistantMessageIndexes.has(index) || traceTurnPresentation.actionOwnerIndexes.has(index);
								const showActions = message.role === "user" || (isTurnActionOwner && !isActiveTurnAssistant);
								const documents = !isActiveTurnAssistant ? documentsByOwner.get(index) ?? EMPTY_DOCUMENTS : EMPTY_DOCUMENTS;
								const effectiveTurnAnchor = turnStart !== undefined
									? (traceTurnPresentation.steeredAnchorStartByTurnStart.get(turnStart) ?? turnStart)
									: undefined;
								const isHandedOffAssistant = message.role === "assistant"
									&& turnStart !== undefined
									&& effectiveTurnAnchor !== undefined
									&& assistantOwnerIndexByTurnStart.get(turnStart) === index
									&& handedOffTurnStartsRef.current.has(effectiveTurnAnchor)
									&& !isActiveTurnAssistant;
								if (isHandedOffAssistant) {
									const isLiveTurn = liveChatTurn && effectiveTurnAnchor === lastTurnAnchor;
									if (isLiveTurn) renderedLiveTurnInList = true;
									rows.push(
										<ActiveAssistantTurn
											key={`active-turn:${effectiveTurnAnchor}`}
											isLive={isLiveTurn}
											animateSettleOnMount={animateSettleTurnStartsRef.current.has(effectiveTurnAnchor)}
											renderSettledSteers={traceTurnPresentation.steeredTimelineOwnerStarts.has(turnStart)}
											message={message}
											turnIndex={turnIndex}
											showChannel={multiChannel}
											collapseUserToFirstLine={collapseUserMessages}
											resolveAttachmentUrl={resolveAttachmentUrl}
											onOpenAttachment={onOpenAttachment}
											onOpenSkill={onOpenSkill}
											onOpenSession={onOpenSession}
											taskProcessDisplay={taskProcessDisplay}
											onCancelPendingSteer={cancelPendingSteer}
											showRetry={canRetry && index === retryOwnerIndex}
											showActions={showActions}
											resumedQuestionTurn={traceTurnPresentation.continuationIndexes.has(index)}
											hidePreloadedSkills={hidePreloadedSkills}
											interruptedAt={traceTurnPresentation.interruptedAtByOwner.get(index)}
											prependedTraceSteps={traceTurnPresentation.prependedStepsByOwner.get(index)}
											cancelledQuestions={traceTurnPresentation.cancelledQuestionsByOwner.get(index)}
											answeredQuestionnaires={traceTurnPresentation.questionnairesByOwner.get(index)}
											pendingQuestion={!liveChatTurn && !liveJobTurn && index === lastTurnAssistantOwnerIndex ? chat.pendingQuestion : undefined}
											documents={documents}
											onOpenDocument={onOpenDocument}
											onRetry={onRetry}
											liveInterruptedAt={traceTurnPresentation.interruptedAtByTurnStart.get(turnStart)}
											livePrependedTraceSteps={traceTurnPresentation.prependedStepsByTurnStart.get(turnStart)}
											liveAnsweredQuestionnaires={traceTurnPresentation.restoredQuestionnairesByTurnStart.get(turnStart)}
										/>,
									);
									return;
								}
								rows.push(
									<SettledMessageRow
										key={messageKey}
										renderSettledSteers={message.role === "assistant" && turnStart !== undefined && traceTurnPresentation.steeredTimelineOwnerStarts.has(turnStart)}
										turnIndex={turnIndex}
										message={message}
										collapseUserToFirstLine={collapseUserMessages}
										availableModels={availableModels}
										taskProcessDisplay={taskProcessDisplay}
										onCancelPendingSteer={cancelPendingSteer}
										animateEntry
										liveBodies={false}
										showChannel={multiChannel}
										resolveAttachmentUrl={resolveAttachmentUrl}
										onOpenAttachment={onOpenAttachment}
										onOpenSkill={onOpenSkill}
										onOpenSession={onOpenSession}
										onEdit={onEditMessage}
										showRetry={canRetry && index === retryOwnerIndex}
										showActions={showActions}
										followedByRestoredAnswer={traceTurnPresentation.resumedAssistantIndexes.has(index)}
										resumedQuestionTurn={traceTurnPresentation.continuationIndexes.has(index)}
										hidePreloadedSkills={hidePreloadedSkills}
										interruptedAt={traceTurnPresentation.interruptedAtByOwner.get(index)}
										prependedTraceSteps={traceTurnPresentation.prependedStepsByOwner.get(index)}
										cancelledQuestions={traceTurnPresentation.cancelledQuestionsByOwner.get(index)}
										answeredQuestionnaires={traceTurnPresentation.questionnairesByOwner.get(index)}
										pendingQuestion={!liveChatTurn && !liveJobTurn && index === lastTurnAssistantOwnerIndex ? chat.pendingQuestion : undefined}
										documents={documents}
										onOpenDocument={onOpenDocument}
										onRetry={onRetry}
									/>,
								);
							});
							// Keep the pending live turn in the same `rows` array so when its
							// canonical assistant message lands at the same key, React updates
							// the exact same fiber in place instead of moving across slots.
							if (liveChatTurn && !renderedLiveTurnInList) {
								const liveTurnIdx = lastTurnStart !== null ? turnIndexByStartMessage.get(lastTurnStart) : undefined;
								rows.push(
									<ActiveAssistantTurn
										key={`active-turn:${lastTurnStart ?? "pending"}`}
										isLive
										hidePreloadedSkills={liveTurnIdx !== undefined && liveTurnIdx > 0}
										liveInterruptedAt={lastTurnStart !== null ? traceTurnPresentation.interruptedAtByTurnStart.get(lastTurnStart) : undefined}
										livePrependedTraceSteps={lastTurnStart !== null ? traceTurnPresentation.prependedStepsByTurnStart.get(lastTurnStart) : undefined}
										liveAnsweredQuestionnaires={lastTurnStart !== null ? traceTurnPresentation.restoredQuestionnairesByTurnStart.get(lastTurnStart) : undefined}
										resolveAttachmentUrl={resolveAttachmentUrl}
										onOpenAttachment={onOpenAttachment}
										onOpenSkill={onOpenSkill}
										onOpenSession={onOpenSession}
										taskProcessDisplay={taskProcessDisplay}
										onCancelPendingSteer={cancelPendingSteer}
									/>,
								);
							}
							const lastMessage = chat.messages.at(-1);
							const showUnansweredUserNotice = Boolean(
								!liveChatTurn
								&& !liveJobTurn
								&& !chat.isSending
								&& !chat.isLoadingHistory
								&& !chat.pendingQuestion
								&& !chat.pendingPermission
								&& lastMessage
								&& lastMessage.role === "user"
								&& !lastMessage.transient
								&& !readRestoredQuestionPrompt(lastMessage.content),
							);
							const unansweredInterruptLabel = showUnansweredUserNotice && lastMessage
								? formatInterruptTime(lastMessage.timestamp)
								: null;
							return (
								<>
									{rows}
									{showUnansweredUserNotice ? (
										<div className="inno-trace-settled-header flex items-center justify-between gap-2 py-1" role="status">
											<div className="inno-trace-work-status flex items-center gap-1.5 min-w-0 py-[3px] text-inno-text-subtle text-sm leading-5 normal-nums">
												<span>{t("chat.trace.workStatus.incompleteShort", "未完成")}</span>
												{unansweredInterruptLabel ? (
													<span className="inno-trace-work-duration text-inherit">
														· {t("chat.trace.workStatus.interruptedAt", "{{time}} 曾中断", { time: unansweredInterruptLabel })}
													</span>
												) : null}
											</div>
											{canRetry ? (
												<Button variant="ghost" size="xs" onClick={onRetry}>
													<RotateCcw size={12} aria-hidden="true" />
													<span>{t("common.retry", "重试")}</span>
												</Button>
											) : null}
										</div>
									) : null}
									{!liveChatTurn && !liveJobTurn && lastTurnAssistantOwnerIndex < 0 && chat.pendingQuestion ? (
										<QuestionDialog pending={chat.pendingQuestion} />
									) : null}
								</>
							);
						})()}

						<JobStreamBubbles holdCompleted={settledLiveJobTurn} />
					</div>
				</div>
				<ConversationMinimap turns={conversationTurns} firstVisibleTurn={firstVisibleTurn} scrollContainerRef={scrollRef} onNavigateStart={onPauseAutoScroll} />
				<div className="inno-conversation-composer-layer group/composer-layer pointer-events-none absolute inset-x-0 bottom-[var(--inno-conversation-composer-bottom)] z-10">
					{/* Full-width bottom backdrop (leaving 10px on the right for the scrollbar)
					    so scrolled card borders and outer drop shadows cannot leak around the
					    dock bar, todo pill, or composer corners while keeping top arcs clear. */}
					<div
						className={`inno-conversation-composer-backdrop pointer-events-none absolute left-0 right-2.5 -bottom-[var(--inno-conversation-composer-bottom)] z-0 ${
							busyBlocker
								? "top-0 [background:linear-gradient(to_bottom,transparent_0,transparent_16px,var(--inno-chat-bg)_28px)]"
								: wsError
									? "top-0 [background:linear-gradient(to_bottom,transparent_0,var(--inno-chat-bg)_20px)]"
									: "top-1/2 [background:linear-gradient(to_bottom,transparent,var(--inno-chat-bg)_32%)] group-has-[.inno-todo-widget]/composer-layer:top-0 group-has-[.inno-todo-widget]/composer-layer:[background:linear-gradient(to_bottom,transparent_0,transparent_12px,var(--inno-chat-bg)_34px)]"
						}`}
						aria-hidden="true"
					/>
					{showLatestButton ? (
						<div className="inno-latest-row absolute inset-x-0 bottom-[calc(100%+12px)] z-[4] flex justify-center pointer-events-none">
							<button
								type="button"
								className="inno-latest-button relative inline-flex items-center justify-center w-[30px] h-[30px] p-0 border border-inno-border rounded-full bg-inno-surface shadow-inno-soft text-inno-text-muted pointer-events-auto cursor-pointer transition-[color,background-color,border-color] duration-[var(--inno-dur-fast)] ease-inno-out hover:border-inno-border-strong hover:bg-inno-surface-muted hover:text-inno-text data-[active=true]:border-transparent data-[active=true]:hover:border-transparent"
								data-active={showLatestActivityRing ? "true" : undefined}
								aria-label={t("chat.trace.jumpToLatest", "回到最新位置")}
								onClick={onJumpToLatest}
							>
								{showLatestActivityRing ? (
									<span className="inno-latest-ring absolute -inset-px grid place-items-center pointer-events-none" aria-hidden="true">
										<Ring size={30} stroke={2} speed={1.6} bgOpacity={0.18} color="var(--inno-accent)" />
									</span>
								) : null}
								<ArrowDown size={15} aria-hidden="true" />
							</button>
						</div>
					) : null}
					<div className="inno-conversation-composer-content relative z-[1] pointer-events-none mx-auto w-[calc(100%-2rem)] max-w-[780px] [&>*]:pointer-events-auto">
						{busyBlocker ? (
							<div className="inno-conversation-status flow-root">
								{busyBlocker}
							</div>
						) : null}
						<LiveTodoWidget messages={chat.messages} activeTools={chat.activeTools} completedTools={chat.completedTools} />
						{wsError ? <p className="mb-2 text-xs text-[var(--inno-danger)]">{wsError}</p> : null}
						<div className="inno-conversation-composer-wrap relative isolate [&>.inno-composer]:relative [&>.inno-composer]:z-[1]">
							{composer}
						</div>
					</div>
				</div>
				{btwPanel ? <div className="inno-conversation-btw-layer pointer-events-none absolute inset-0 z-30 [&>*]:pointer-events-auto">{btwPanel}</div> : null}
			</div>
			<TerminalDrawer />
		</section>
	);
});
