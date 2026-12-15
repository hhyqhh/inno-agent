import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MessageCircleQuestion } from "lucide-react";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { btwStore } from "../stores/btw-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import { appStore } from "../stores/app-store.js";
import { skillsStore } from "../stores/skills-store.js";
import { homeShortcutsStore } from "../stores/home-shortcuts-store.js";
import type { AttachmentRef, ChatMessage } from "../types/chat.js";
import type { OfficeDeliverable } from "../utils/office-deliverables.js";
import { useStoreSnapshot } from "./hooks.js";
import { ChatConversation } from "./chat/ChatConversation.js";
import { BusyBlocker, QuestionHint, QueuePanel } from "./chat/ChatStatusBanners.js";
import { ChatWelcome } from "./chat/ChatWelcome.js";
import {
	ChatComposerSection,
	createComposerRuntime,
	type ChatComposerSectionHandle,
	type ComposerRuntime,
} from "./chat/ChatComposerSection.js";
import { useChatScroll } from "./chat/useChatScroll.js";
import { rememberWsChoice, useChatWorkspace } from "./chat/useChatWorkspace.js";
import { WorkspaceSwitchConfirm } from "./chat/WorkspaceSwitchConfirm.js";
import type { ConversationSearchTarget } from "./chat/chat-scroll.js";
import { HomeShortcuts } from "./home/HomeShortcuts.js";
import { WorkspaceConfigurationDialog } from "./home/WorkspaceConfigurationDialog.js";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";
import { Tooltip } from "./ui/index.js";
import { BtwPanel } from "./BtwPanel.js";

interface ChatCenterProps {
	onPreviewFile: (minimumWidth: number) => void | Promise<void>;
	searchTarget?: ConversationSearchTarget | null;
	onSearchTargetHandled?: (target: ConversationSearchTarget) => void;
	/** Electron chat title row is portaled into the app-level window chrome. */
	desktopHeaderHost?: HTMLDivElement | null;
	/** Terminal toggle placed beside the chat's "随便问问" control. */
	terminalControl?: ReactNode;
}

const SMART_FILE_PREVIEW_WIDTH = 560;

export const ChatCenter = memo(function ChatCenter({
	onPreviewFile,
	desktopHeaderHost,
	terminalControl,
	searchTarget,
	onSearchTargetHandled,
}: ChatCenterProps) {
	const { t } = useTranslation();
	const composerRef = useRef<ChatComposerSectionHandle | null>(null);
	const composerRuntimeRef = useRef<ComposerRuntime | null>(null);
	if (!composerRuntimeRef.current) {
		composerRuntimeRef.current = createComposerRuntime();
	}
	const [isUploading, setIsUploading] = useState(false);

	const chat = useStoreSnapshot(chatStore, () => ({
		messages: chatStore.messages,
		isSending: chatStore.isSending,
		isLoadingHistory: chatStore.isLoadingHistory || chatStore.isRestoringQuestionTurn,
		isRestoringQuestionTurn: chatStore.isRestoringQuestionTurn,
		jobStreaming: chatStore.jobStreaming,
		jobStreamInCurrentSession: chatStore.jobStreamInCurrentSession,
		canReconnect: chatStore.canReconnect,
		lastUserPrompt: chatStore.lastUserPrompt,
		pendingQuestion: chatStore.isRestoringQuestionTurn ? null : chatStore.pendingQuestion,
		pendingPermission: chatStore.pendingPermission,
		queueBlocker: chatStore.queueBlocker,
		blockerResolved: chatStore.blockerResolved,
		chatQueue: chatStore.chatQueue,
	}));
	const sessions = useStoreSnapshot(sessionsStore, () => ({
		currentSessionId: sessionsStore.currentSessionId,
		openingSessionId: sessionsStore.openingSessionId,
		contextUsageRevision: sessionsStore.contextUsageRevision,
		preselectedWorkspaceId: sessionsStore.preselectedWorkspaceId,
		busyBlocker: sessionsStore.busyBlocker,
		isWelcome: sessionsStore.isWelcomeView,
		list: sessionsStore.sessions,
	}));
	const workspaces = useStoreSnapshot(workspacesStore, () => ({
		list: workspacesStore.workspaces,
		hasLoaded: workspacesStore.hasLoaded,
	}));
	const activeWorkspaceId = useStoreSnapshot(workspaceStore, () => workspaceStore.activeWorkspaceId);
	const btwPanelOpen = useStoreSnapshot(btwStore, () => btwStore.isVisible);
	const appLayout = useStoreSnapshot(appStore, () => ({
		sidebarCollapsed: appStore.sidebarCollapsed,
		workspaceMode: appStore.workspaceMode,
	}));

	const [layoutShiftKey, setLayoutShiftKey] = useState(0);
	useEffect(() => {
		setLayoutShiftKey((value) => value + 1);
	}, [appLayout.sidebarCollapsed, appLayout.workspaceMode]);

	const isWelcome = sessions.isWelcome;
	useEffect(() => {
		if (isWelcome) void chatStore.refreshQueue();
	}, [isWelcome]);

	useLayoutEffect(() => {
		if (!desktopHeaderHost) return;
		if (isWelcome) {
			delete desktopHeaderHost.dataset.activeConversation;
			return;
		}
		desktopHeaderHost.dataset.activeConversation = "true";
		return () => {
			delete desktopHeaderHost.dataset.activeConversation;
		};
	}, [desktopHeaderHost, isWelcome]);

	const hasConversationStatus = Boolean(
		chat.pendingQuestion
			|| chat.pendingPermission
			|| sessions.busyBlocker
			|| chat.queueBlocker
			|| chat.chatQueue.some((item) => item.status === "queued"),
	);

	const clearEditTarget = useCallback(() => {
		composerRef.current?.clearEditTarget();
	}, []);

	const {
		scrollRef,
		showLatestButton,
		handleChatScroll,
		pauseAutoScroll,
		jumpToLatest,
		pinBottomForSend,
		syncComposerClearance,
	} = useChatScroll({
		currentSessionId: sessions.currentSessionId,
		isWelcome,
		isLoadingHistory: chat.isLoadingHistory,
		messageCount: chat.messages.length,
		pendingQuestion: chat.pendingQuestion,
		onSessionChange: clearEditTarget,
	});

	const {
		wsMode,
		wsExistingId,
		wsError,
		setWsError,
		configurationWorkspace,
		setConfigurationWorkspace,
		isSwitchingWorkspace,
		workspaceSwitchPreview,
		workspaceSwitchPhase,
		workspaceSwitchFileActions,
		workspaceSwitchResult,
		tempWorkspaceId,
		uploadWorkspaceId,
		handleWorkspaceChange,
		closeWorkspaceSwitch,
		setWorkspaceSwitchFileAction,
		handleWorkspaceSwitchConfirm,
		handleWorkspaceImport,
		buildSessionInput,
	} = useChatWorkspace({
		isWelcome,
		currentSessionId: sessions.currentSessionId,
		preselectedWorkspaceId: sessions.preselectedWorkspaceId,
		workspaces: workspaces.list,
		activeWorkspaceId,
		isBusy: chat.isSending || chat.jobStreaming || hasConversationStatus,
		isUploading,
	});

	const openSkillPanel = useCallback((skillName: string) => {
		// Land on the Skills Warehouse with the lightweight detail modal open
		// instead of dropping straight into the file-tree source editor.
		skillsStore.openSkillPreview(skillName);
		appStore.setPage("skills");
	}, []);

	const openReferencedSession = useCallback((sessionId: string) => {
		void sessionsStore.openSession(sessionId);
	}, []);

	const openSmartFilePreview = useCallback((path: string, workspaceId = workspaceStore.activeWorkspaceId) => {
		appStore.setRightPanelTab("preview");
		workspaceStore.clearStreamingPreview();
		void workspaceStore.selectFile(path, () => true, workspaceId);
		void onPreviewFile(SMART_FILE_PREVIEW_WIDTH);
	}, [onPreviewFile]);

	const openChatAttachmentPreview = useCallback((file: AttachmentRef) => {
		openSmartFilePreview(file.path);
	}, [openSmartFilePreview]);

	const openDocumentPreview = useCallback((file: OfficeDeliverable) => {
		openSmartFilePreview(file.path, file.workspaceId);
	}, [openSmartFilePreview]);

	const handleEditMessage = useCallback((message: ChatMessage) => {
		composerRef.current?.loadMessageForEdit(message);
	}, []);

	const handleRetry = useCallback(() => {
		pinBottomForSend();
		void chatStore.retry();
	}, [pinBottomForSend]);

	const selectedWorkspaceId = isWelcome ? (wsMode === "existing" ? wsExistingId : null) : activeWorkspaceId;
	const selectedKind: "workspace" | "temp" | "new" = isWelcome ? (wsMode === "existing" ? "workspace" : wsMode) : "workspace";
	const workspaceContext = (
		<WorkspaceSwitcher
			workspaces={workspaces.list}
			selectedWorkspaceId={selectedWorkspaceId}
			selectedKind={selectedKind}
			onCreate={() => setConfigurationWorkspace("new")}
			onEdit={setConfigurationWorkspace}
			busy={isSwitchingWorkspace}
			disabled={isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission)}
			onChange={handleWorkspaceChange}
			onImport={handleWorkspaceImport}
		/>
	);

	const questionHint = useMemo(
		() => chat.pendingQuestion ? <QuestionHint scrollRef={scrollRef} pendingQuestionId={chat.pendingQuestion.questionId} /> : null,
		[chat.pendingQuestion, scrollRef],
	);
	const busyBlocker = useMemo(
		() => sessions.busyBlocker ? <BusyBlocker busyBlocker={sessions.busyBlocker} /> : null,
		[sessions.busyBlocker],
	);
	const queuePanel = useMemo(() => (
		<QueuePanel
			isWelcome={isWelcome}
			queueBlocker={chat.queueBlocker}
			blockerResolved={chat.blockerResolved}
			chatQueue={chat.chatQueue}
			currentSessionId={sessions.currentSessionId}
			sessions={sessions.list}
		/>
	), [isWelcome, chat.queueBlocker, chat.blockerResolved, chat.chatQueue, sessions.currentSessionId, sessions.list]);

	const currentSessionMeta = sessions.list.find((session) => session.id === sessions.currentSessionId);
	const headerWorkspaceId = activeWorkspaceId ?? tempWorkspaceId ?? null;
	const headerWorkspace = workspaces.list.find((workspace) => workspace.id === headerWorkspaceId);
	const headerWorkspaceBusy = isSwitchingWorkspace || Boolean(workspaceSwitchPreview);
	const headerWorkspaceDisabled = chat.isSending || chat.jobStreaming || isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission) || Boolean(sessions.busyBlocker);
	const headerWorkspaceKind = headerWorkspace?.isTemp ? "temp" : "workspace";
	const headerWorkspaceControl = useMemo(() => sessions.currentSessionId ? (
		<WorkspaceSwitcher
			workspaces={workspaces.list}
			selectedWorkspaceId={headerWorkspaceId}
			selectedKind={headerWorkspaceKind}
			busy={headerWorkspaceBusy}
			disabled={headerWorkspaceDisabled}
			conversationMode
			onChange={handleWorkspaceChange}
		/>
	) : null, [sessions.currentSessionId, workspaces.list, headerWorkspaceId, headerWorkspaceKind, headerWorkspaceBusy, headerWorkspaceDisabled, handleWorkspaceChange]);

	const workspaceSwitchModal = !isWelcome && (workspaceSwitchPhase === "loading" || workspaceSwitchPreview) ? (
		<WorkspaceSwitchConfirm
			preview={workspaceSwitchPreview}
			loading={workspaceSwitchPhase === "loading"}
			fileActions={workspaceSwitchFileActions}
			result={workspaceSwitchResult}
			executing={workspaceSwitchPhase === "executing"}
			error={wsError || undefined}
			onFileActionChange={setWorkspaceSwitchFileAction}
			onConfirm={() => void handleWorkspaceSwitchConfirm()}
			onCancel={closeWorkspaceSwitch}
		/>
	) : null;

	const btwControl = useMemo(() => !isWelcome && sessions.currentSessionId ? (
		<div className="flex items-center gap-2">
			<Tooltip label={t("btw.title")} side="bottom">
				<button
					type="button"
					data-inno-btw-trigger=""
					className={`inno-conversation-btw-control flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)] disabled:opacity-50 ${btwPanelOpen ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}`}
					aria-label={t("btw.title")}
					aria-expanded={btwPanelOpen}
					onClick={() => {
						const sid = sessions.currentSessionId;
						if (!sid) return;
						if (appStore.workspaceMode === "collapsed") {
							void btwStore.openFloating(sid);
						} else {
							void btwStore.openInWorkspace(sid).then(() => {
								workspaceStore.setActiveSurface("btw");
							});
						}
					}}
				>
					<MessageCircleQuestion size={16} />
				</button>
			</Tooltip>
			{terminalControl}
		</div>
	) : undefined, [isWelcome, sessions.currentSessionId, btwPanelOpen, terminalControl, t]);

	const btwPanelNode = useMemo(() => <BtwPanel />, []);

	const renderComposer = (placeholder: string) => (
		<ChatComposerSection
			ref={composerRef}
			runtime={composerRuntimeRef.current!}
			placeholder={placeholder}
			isWelcome={isWelcome}
			currentSessionId={sessions.currentSessionId}
			openingSessionId={sessions.openingSessionId}
			contextUsageRevision={sessions.contextUsageRevision}
			sessionsList={sessions.list}
			workspacesList={workspaces.list}
			wsMode={wsMode}
			wsExistingId={wsExistingId}
			uploadWorkspaceId={uploadWorkspaceId}
			activeWorkspaceId={activeWorkspaceId}
			hasConversationStatus={hasConversationStatus}
			chatIsSending={chat.isSending}
			chatIsLoadingHistory={chat.isLoadingHistory}
			chatMessageCount={chat.messages.length}
			jobStreaming={chat.jobStreaming}
			canReconnect={chat.canReconnect}
			hasPendingQuestion={Boolean(chat.pendingQuestion)}
			workspaceControl={isWelcome ? workspaceContext : undefined}
			layoutShiftKey={layoutShiftKey}
			buildSessionInput={buildSessionInput}
			onWsError={setWsError}
			onUploadingChange={setIsUploading}
			onPinBottomForSend={pinBottomForSend}
			onSyncComposerClearance={syncComposerClearance}
			onOpenFilePreview={openSmartFilePreview}
			onOpenSkillPanel={openSkillPanel}
		/>
	);

	if (isWelcome) {
		return (
			<>
				<ChatWelcome
					topOverlay={queuePanel}
					questionHint={questionHint}
					busyBlocker={busyBlocker}
					composer={renderComposer(t("chat.welcomePlaceholder"))}
					wsError={wsError}
					shortcuts={(
						<HomeShortcuts
							workspaces={workspaces.list}
							workspacesLoading={!workspaces.hasLoaded}
							selectedId={selectedWorkspaceId}
							disabled={isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission)}
							onSelect={(workspaceId) => {
								void handleWorkspaceChange({ kind: "workspace", workspaceId });
								composerRef.current?.focusInput();
							}}
							onOpenSession={(sessionId) => {
								void sessionsStore.openSession(sessionId);
							}}
							onCreate={() => setConfigurationWorkspace("new")}
							onEdit={setConfigurationWorkspace}
						/>
					)}
				/>
				{configurationWorkspace ? (
					<WorkspaceConfigurationDialog
						workspace={configurationWorkspace === "new" ? undefined : configurationWorkspace}
						workspaces={workspaces.list}
						onClose={() => setConfigurationWorkspace(null)}
						onSaved={(workspace, pin) => {
							if (pin) homeShortcutsStore.add(`workspace:${workspace.id}`);
							if (configurationWorkspace === "new") {
								void handleWorkspaceChange({ kind: "workspace", workspaceId: workspace.id });
								rememberWsChoice("existing", workspace.id);
							}
							setConfigurationWorkspace(null);
						}}
					/>
				) : null}
			</>
		);
	}

	return (
		<>
			{workspaceSwitchModal}
			<ChatConversation
				chat={chat}
				sessionId={sessions.currentSessionId}
				searchTarget={searchTarget?.sessionId === sessions.currentSessionId ? searchTarget : null}
				onSearchTargetHandled={onSearchTargetHandled}
				queuePanel={queuePanel}
				// Job-run conversations carry the full job prompt as the user turn —
				// collapse it to its first line so it doesn't drown the conversation.
				collapseUserMessages={currentSessionMeta?.origin === "scheduler"}
				scrollRef={scrollRef}
				onScroll={handleChatScroll}
				onPauseAutoScroll={pauseAutoScroll}
				showLatestButton={showLatestButton}
				onJumpToLatest={jumpToLatest}
				questionHint={questionHint}
				busyBlocker={busyBlocker}
				composer={renderComposer(t("chat.composerPlaceholder"))}
				btwControl={btwControl}
				btwPanel={btwPanelNode}
				onOpenAttachment={openChatAttachmentPreview}
				onOpenDocument={openDocumentPreview}
				onOpenSkill={openSkillPanel}
				onOpenSession={openReferencedSession}
				onEditMessage={handleEditMessage}
				canRetry={Boolean(chat.lastUserPrompt) && !chat.isSending && !chat.pendingQuestion && !chat.pendingPermission && !isUploading}
				onRetry={handleRetry}
				wsError={wsError}
				sessionTitle={currentSessionMeta?.name}
				sessionHasTopic={currentSessionMeta?.hasTopic === true}
				sessionOpening={sessions.openingSessionId === sessions.currentSessionId}
				workspaceControl={headerWorkspaceControl}
				desktopHeaderHost={desktopHeaderHost}
				workspaceCollapsed={appLayout.workspaceMode === "collapsed"}
				sidebarCollapsed={appLayout.sidebarCollapsed}
			/>
		</>
	);
});
