import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import { ArrowDown, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AttachmentRef, ChatMessage, ChatToolRecord, PendingQuestion } from "../../types/chat.js";
import { workspaceFileUrl } from "../../api/workspace.js";
import { workspaceStore } from "../../stores/workspace-store.js";
import { appStore } from "../../stores/app-store.js";
import { getConversationTitle } from "./conversation-title.js";
import { buildConversationTurns, ConversationMinimap } from "../ConversationMinimap.js";
import { useStoreSnapshot } from "../hooks.js";
import {
	Spinner,
	Tooltip,
	useUITransition,
} from "../ui/index.js";
import { ActiveAssistantTurn, type SettledAssistantBubbleProps } from "./ActiveAssistantTurn.js";
import { MessageBubble } from "./MessageBubble.js";
import { JobStreamBubbles } from "./JobStreamBubbles.js";
import { TodoWidget, extractTodoTasks } from "./TodoWidget.js";
import { answeredQuestionnaireFromTool } from "../../utils/questionnaire.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";
import { TerminalDrawer } from "../terminal/TerminalDrawer.js";
import { officeDeliverables, type OfficeDeliverable } from "../../utils/office-deliverables.js";
import { OfficeDocumentCards } from "./OfficeDocumentCards.js";

function traceContainsAssistantText(message: ChatMessage): boolean {
	if (message.trace?.some((step) => (step.kind === "progress" || step.kind === "answer") && Boolean(step.text?.trim()))) return true;
	return Boolean(message.traceEvents?.some((record) => (
		record.event.type === "text_delta" && Boolean(record.event.delta.trim())
	)));
}

interface ChatConversationProps {
	chat: {
		messages: ChatMessage[];
		isSending: boolean;
		isLoadingHistory: boolean;
		/** A manual job run is streaming into this conversation — the empty
		 *  session placeholder must not cover the live job timeline. */
		jobStreaming: boolean;
		/** Whether the manual job stream belongs to this conversation. */
		jobStreamInCurrentSession: boolean;
		activeTools: ChatToolRecord[];
		completedTools: ChatToolRecord[];
		pendingQuestion: PendingQuestion | null;
	};
	/** Collapse user messages to their first line (job-prompt turns). */
	collapseUserMessages?: boolean;
	/** Floating notice rendered over the top of the conversation column. */
	topOverlay?: ReactNode;
	scrollRef: RefObject<HTMLDivElement | null>;
	onScroll: () => void;
	onPauseAutoScroll: () => void;
	showLatestButton: boolean;
	onJumpToLatest: () => void;
	questionHint: ReactNode;
	busyBlocker: ReactNode;
	smartToast: ReactNode;
	composer: ReactNode;
	/** "随便问问" entry icon, rendered in the conversation header. */
	btwControl?: ReactNode;
	/** "随便问问" floating panel, rendered above the composer layer. */
	btwPanel?: ReactNode;
	onOpenAttachment: (file: AttachmentRef) => void;
	onOpenDocument?: (file: OfficeDeliverable) => void;
	onOpenSkill: (skillName: string) => void;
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

export const ChatConversation = memo(function ChatConversation({
	chat,
	collapseUserMessages = false,
	topOverlay,
	scrollRef,
	onScroll,
	onPauseAutoScroll,
	showLatestButton,
	onJumpToLatest,
	questionHint,
	busyBlocker,
	smartToast,
	composer,
	btwControl,
	btwPanel,
	onOpenAttachment,
	onOpenDocument,
	onOpenSkill,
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
	const mode = useStoreSnapshot(appStore, () => appStore.workspaceMode);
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
	const visibleSessionTitle = getConversationTitle(chat.messages, sessionTitle, sessionHasTopic || sessionOpening, t("nav.newChat", "新建会话"));
	const turnIndexByStartMessage = useMemo(
		() => new Map(conversationTurns.map((turn) => [turn.startMessageIndex, turn.index])),
		[conversationTurns],
	);
	const lastAssistantMessageIndexes = useMemo(() => {
		const indexes = new Set<number>();
		for (const turn of conversationTurns) {
			for (let index = turn.endMessageIndex; index >= turn.startMessageIndex; index -= 1) {
				if (chat.messages[index]?.role === "assistant") {
					indexes.add(index);
					break;
				}
			}
		}
		return indexes;
	}, [chat.messages, conversationTurns]);
	const liveChatTurn = chat.isSending && !chat.jobStreamInCurrentSession;
	const liveJobTurn = chat.jobStreaming && chat.jobStreamInCurrentSession;
	const settledLiveJobTurn = useDeferredValue(liveJobTurn);
	const traceTurnPresentation = useMemo(() => {
		const coveredAssistantIndexes = new Set<number>();
		const actionOwnerIndexes = new Set<number>();
		const questionnairesByOwner = new Map<number, AnsweredQuestionnaireView[]>();
		for (const turn of conversationTurns) {
			const assistantIndexes: number[] = [];
			for (let index = turn.startMessageIndex; index <= turn.endMessageIndex; index += 1) {
				if (chat.messages[index]?.role === "assistant") assistantIndexes.push(index);
			}
			const traceCandidates = assistantIndexes.filter((index) => {
				const message = chat.messages[index];
				return Boolean(message?.trace?.length || message?.traceEvents?.length) && traceContainsAssistantText(message);
			});
			const ownerIndex = traceCandidates.find((index) => Boolean(chat.messages[index]?.traceEvents?.length)) ?? traceCandidates.at(-1);
			if (ownerIndex === undefined) continue;
			actionOwnerIndexes.add(ownerIndex);
			for (const index of assistantIndexes) {
				if (index !== ownerIndex) coveredAssistantIndexes.add(index);
			}
			const questionnaires = assistantIndexes.flatMap((index) => (chat.messages[index]?.tools ?? []).flatMap((tool) => {
				const questionnaire = answeredQuestionnaireFromTool(tool);
				return questionnaire ? [{ tool, questionnaire }] : [];
			}));
			if (questionnaires.length) questionnairesByOwner.set(ownerIndex, questionnaires);
		}
		return { coveredAssistantIndexes, actionOwnerIndexes, questionnairesByOwner };
	}, [chat.messages, conversationTurns]);
	const lastTurn = conversationTurns.at(-1);
	const lastTurnStart = lastTurn?.startMessageIndex ?? null;
	const lastTurnAssistantOwnerIndex = useMemo(() => {
		if (!lastTurn) return -1;
		for (let index = lastTurn.startMessageIndex; index <= lastTurn.endMessageIndex; index += 1) {
			if (chat.messages[index]?.role === "assistant" && traceTurnPresentation.actionOwnerIndexes.has(index)) {
				return index;
			}
		}
		for (let index = lastTurn.endMessageIndex; index >= lastTurn.startMessageIndex; index -= 1) {
			if (chat.messages[index]?.role === "assistant" && !traceTurnPresentation.coveredAssistantIndexes.has(index)) {
				return index;
			}
		}
		return -1;
	}, [chat.messages, lastTurn, traceTurnPresentation]);
	// Keep the active turn mounted under one stable slot key across live ->
	// settled handoff (ZCode single-tree continuity) so prose, code blocks,
	// charts, and collapsible process steps transition in place instead of
	// unmounting/remounting when the turn finishes.
	const [handedOffTurn, setHandedOffTurn] = useState<{ turnStart: number; ownerKey: string | null } | null>(null);
	const handedOffKeysRef = useRef<Set<string>>(new Set());
	const currentOwnerMessage = lastTurnAssistantOwnerIndex >= 0 ? chat.messages[lastTurnAssistantOwnerIndex] : undefined;
	const currentOwnerKey = currentOwnerMessage
		? `${currentOwnerMessage.entryId ?? currentOwnerMessage.timestamp}-${lastTurnAssistantOwnerIndex}`
		: null;
	useEffect(() => {
		if (liveChatTurn && lastTurnStart !== null) {
			setHandedOffTurn((prev) => (prev?.turnStart === lastTurnStart && prev.ownerKey === null ? prev : { turnStart: lastTurnStart, ownerKey: null }));
			return;
		}
		if (!liveChatTurn && handedOffTurn !== null) {
			if (lastTurnStart === null || lastTurnStart !== handedOffTurn.turnStart || !currentOwnerKey) {
				setHandedOffTurn(null);
				return;
			}
			if (handedOffTurn.ownerKey === null) {
				handedOffKeysRef.current.add(currentOwnerKey);
				setHandedOffTurn({ turnStart: handedOffTurn.turnStart, ownerKey: currentOwnerKey });
			} else if (handedOffTurn.ownerKey !== currentOwnerKey) {
				setHandedOffTurn(null);
			}
		}
	}, [liveChatTurn, lastTurnStart, handedOffTurn, currentOwnerKey]);
	const activeSlotTurnStart = liveChatTurn
		? lastTurnStart
		: (handedOffTurn !== null
			&& handedOffTurn.turnStart === lastTurnStart
			&& currentOwnerKey !== null
			&& (handedOffTurn.ownerKey === null || handedOffTurn.ownerKey === currentOwnerKey)
			? handedOffTurn.turnStart
			: null);
	const renderActiveSlot = liveChatTurn || activeSlotTurnStart !== null;
	const activeTurnStartMessage = settledLiveJobTurn ? lastTurn?.startMessageIndex : undefined;
	// The message that carries "regenerate": the last visible assistant record of
	// the final turn. A trailing record folded into the trace timeline (e.g. a
	// scheduler push merged into the previous turn) renders nothing, so anchoring
	// retry to the raw last index would hide the button entirely.
	const retryOwnerIndex = useMemo(() => {
		const lastTurn = conversationTurns.at(-1);
		if (!lastTurn) return -1;
		for (let index = lastTurn.endMessageIndex; index >= lastTurn.startMessageIndex; index -= 1) {
			if (chat.messages[index]?.role !== "assistant") continue;
			if (traceTurnPresentation.coveredAssistantIndexes.has(index)) continue;
			return index;
		}
		// An unanswered turn (aborted before any assistant reply): retry hangs on
		// the user message itself.
		return chat.messages[lastTurn.startMessageIndex]?.role === "user" ? lastTurn.startMessageIndex : -1;
	}, [chat.messages, conversationTurns, traceTurnPresentation]);
	const todoTasks = useMemo(
		() => extractTodoTasks(chat),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[chat.messages, chat.activeTools, chat.completedTools],
	);
	const activeWorkspaceId = useStoreSnapshot(workspaceStore, () => workspaceStore.activeWorkspaceId);
	const documentsByOwner = useMemo(() => {
		const result = new Map<number, OfficeDeliverable[]>();
		for (const turn of conversationTurns) {
			const messages = chat.messages.slice(turn.startMessageIndex, turn.endMessageIndex + 1);
			// The trace owner may hide other assistant fragments from this turn.
			// Aggregate once so repeated saves produce a single final card.
			const owner = [...traceTurnPresentation.actionOwnerIndexes].find((index) => index >= turn.startMessageIndex && index <= turn.endMessageIndex)
				?? [...lastAssistantMessageIndexes].find((index) => index >= turn.startMessageIndex && index <= turn.endMessageIndex);
			if (owner !== undefined) result.set(owner, officeDeliverables(messages, activeWorkspaceId));
		}
		return result;
	}, [chat.messages, conversationTurns, activeWorkspaceId, traceTurnPresentation, lastAssistantMessageIndexes]);
	const resolveAttachmentUrl = useCallback(
		(file: AttachmentRef) => workspaceFileUrl(file.path, activeWorkspaceId ?? undefined),
		[activeWorkspaceId],
	);
	const conversationHeader = (
		<header className={`inno-conversation-header relative z-[5] flex h-12 shrink-0 items-center gap-2.5 border-b border-[var(--inno-border)] bg-[color-mix(in_srgb,var(--inno-chat-bg)_85%,transparent)] pr-4 backdrop-blur-md ${workspaceCollapsed ? "pr-14" : ""} ${sidebarCollapsed ? "inno-conversation-header--sidebar-collapsed" : "pl-4"}`}>
			<div className="inno-conversation-heading flex min-w-0 items-center gap-2.5">
				{!titleIsTab ? <Tooltip label={visibleSessionTitle}>
					<motion.span layout={desktopHeaderHost ? "position" : false} layoutId={desktopHeaderHost ? "inno-conversation-title" : undefined} layoutDependency={mode} transition={transition} className="inno-conversation-title min-w-0 truncate text-[14.5px] font-semibold text-[var(--inno-text)]">{visibleSessionTitle}</motion.span>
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
		<section className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			{topOverlay}
			{smartToast}
			{renderedConversationHeader}
			<div className="conversation-stage relative flex-1 min-h-0">
				<div
					ref={scrollRef}
					onScroll={onScroll}
					className="chat-scroll h-full min-h-0 overflow-y-scroll px-4 py-4"
				>
					<div data-conversation-content className="mx-auto flex min-w-0 max-w-[780px] flex-col gap-3">
						{showHistoryLoading ? (
							<div className="flex h-full flex-col items-center justify-center pt-20 text-[var(--inno-text-muted)]">
								<Spinner size={20} className="mb-3 text-[var(--inno-border-strong)]" />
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
							const channels = new Set(chat.messages.map((message) => message.channel).filter(Boolean));
							const multiChannel = channels.size > 1;
							let settledSlotProps: SettledAssistantBubbleProps | null = null;
							if (renderActiveSlot && lastTurnAssistantOwnerIndex >= 0) {
								const ownerMessage = chat.messages[lastTurnAssistantOwnerIndex]!;
								const documents = documentsByOwner.get(lastTurnAssistantOwnerIndex) ?? [];
								const isTurnActionOwner = lastAssistantMessageIndexes.has(lastTurnAssistantOwnerIndex)
									|| traceTurnPresentation.actionOwnerIndexes.has(lastTurnAssistantOwnerIndex);
								settledSlotProps = {
									message: ownerMessage,
									turnIndex: turnIndexByStartMessage.get(lastTurnAssistantOwnerIndex),
									showChannel: multiChannel,
									collapseUserToFirstLine: collapseUserMessages,
									resolveAttachmentUrl,
									onOpenAttachment,
									onOpenSkill,
									showRetry: canRetry && lastTurnAssistantOwnerIndex === retryOwnerIndex,
									showActions: isTurnActionOwner,
									answeredQuestionnaires: traceTurnPresentation.questionnairesByOwner.get(lastTurnAssistantOwnerIndex),
									resultContent: onOpenDocument && documents.length ? <OfficeDocumentCards files={documents} onOpen={onOpenDocument} /> : undefined,
									onRetry,
								};
							}
							return (
								<>
									{chat.messages.map((message, index) => {
										const turnIndex = turnIndexByStartMessage.get(index);
										const messageKey = `${message.timestamp}-${index}`;
										const entryKey = `${message.entryId ?? message.timestamp}-${index}`;
										if (message.role === "assistant" && traceTurnPresentation.coveredAssistantIndexes.has(index)) return null;
										// Assistant messages belonging to the active/just-settled turn are
										// owned by ActiveAssistantTurn so live -> settled never unmounts.
										if (activeSlotTurnStart !== null && index >= activeSlotTurnStart && message.role === "assistant") return null;
										if (settledLiveJobTurn && index === chat.messages.length - 1 && message.role === "assistant") return null;
										const isActiveTurnAssistant = activeTurnStartMessage !== undefined && index >= activeTurnStartMessage && message.role === "assistant";
										const isTurnActionOwner = lastAssistantMessageIndexes.has(index) || traceTurnPresentation.actionOwnerIndexes.has(index);
										const showActions = message.role === "user" || (isTurnActionOwner && !isActiveTurnAssistant);
										const documents = !isActiveTurnAssistant ? documentsByOwner.get(index) ?? [] : [];
										const wasHandedOff = handedOffKeysRef.current.has(entryKey);
										return (
											<div key={messageKey} data-conversation-turn={turnIndex} data-entry-id={message.entryId}>
												<MessageBubble
													message={message}
													collapseUserToFirstLine={collapseUserMessages}
													animateEntry={!wasHandedOff}
													liveBodies={wasHandedOff}
													showChannel={multiChannel}
													resolveAttachmentUrl={resolveAttachmentUrl}
													onOpenAttachment={onOpenAttachment}
													onOpenSkill={onOpenSkill}
													onEdit={chat.isSending || chat.pendingQuestion ? undefined : onEditMessage}
													showRetry={canRetry && index === retryOwnerIndex}
													showActions={showActions}
													answeredQuestionnaires={traceTurnPresentation.questionnairesByOwner.get(index)}
													resultContent={onOpenDocument && documents.length ? <OfficeDocumentCards files={documents} onOpen={onOpenDocument} /> : undefined}
													onRetry={onRetry}
												/>
											</div>
										);
									})}
									{renderActiveSlot ? (
										<ActiveAssistantTurn
											key={`active-turn:${activeSlotTurnStart ?? "pending"}`}
											isLive={liveChatTurn}
											settled={settledSlotProps}
											onOpenSkill={onOpenSkill}
										/>
									) : null}
								</>
							);
						})()}

						<JobStreamBubbles holdCompleted={settledLiveJobTurn} />
					</div>
				</div>
				<ConversationMinimap messages={chat.messages} scrollContainerRef={scrollRef} onNavigateStart={onPauseAutoScroll} />
				<div className="inno-conversation-composer-layer">
					{showLatestButton ? (
						<div className="inno-latest-row">
							<button
								type="button"
								className="inno-latest-button"
								aria-label={t("chat.trace.jumpToLatest", "回到最新位置")}
								onClick={onJumpToLatest}
							>
								<ArrowDown size={15} aria-hidden="true" />
							</button>
						</div>
					) : null}
					<div className="inno-conversation-composer-content mx-auto max-w-[780px]">
						{questionHint || busyBlocker ? (
							<div className="inno-conversation-status-wrap">
								<div className="inno-conversation-composer-mask" aria-hidden="true" />
								<div className="inno-conversation-status-content">
									{questionHint}
									{busyBlocker}
								</div>
								<div className="inno-conversation-status-gap-mask" aria-hidden="true" />
							</div>
						) : null}
						{todoTasks ? <TodoWidget tasks={todoTasks} /> : null}
						{wsError ? <p className="mb-2 text-xs text-[var(--inno-danger)]">{wsError}</p> : null}
						<div className="inno-conversation-composer-wrap">
							<div className="inno-conversation-composer-mask" aria-hidden="true" />
							{composer}
						</div>
					</div>
				</div>
				{btwPanel ? <div className="inno-conversation-btw-layer">{btwPanel}</div> : null}
			</div>
			<TerminalDrawer />
		</section>
	);
});
