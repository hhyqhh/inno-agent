import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MessageCircleQuestion } from "lucide-react";
import { useChatStore } from "../stores/chat-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useBtwStore } from "../stores/btw-store.js";
import { useShallow } from "zustand/react/shallow";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { WORKSPACE_PREVIEW_DEFAULT_WIDTH } from "../stores/app-layout.js";
import { useAppStore } from "../stores/app-store.js";
import { useSkillsStore } from "../stores/skills-store.js";
import { useHomeShortcutsStore } from "../stores/home-shortcuts-store.js";
import type { AttachmentRef, ChatMessage } from "../types/chat.js";
import type { OfficeDeliverable } from "../utils/office-deliverables.js";
import { ChatConversation } from "./chat/ChatConversation.js";
import { BusyBlocker, QuestionHint, QueuePanel } from "./chat/ChatStatusBanners.js";
import { ChatWelcome } from "./chat/ChatWelcome.js";
import {
	ChatComposerSection,
	getComposerRuntime,
	type ChatComposerSectionHandle,
} from "./chat/ChatComposerSection.js";
import { activateComposerScope, composerScopeKey, releaseComposerScope } from "./chat/composer/composer-runtime.js";
import { useChatScroll } from "./chat/useChatScroll.js";
import { rememberWsChoice, useChatWorkspace } from "./chat/useChatWorkspace.js";
import { WorkspaceSwitchConfirm } from "./chat/WorkspaceSwitchConfirm.js";
import type { ConversationSearchTarget } from "./chat/chat-scroll.js";
import type { RefObject } from "react";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { useHomeDashboard } from "./home/HomeShortcuts.js";
import { SkillQuickBar } from "./home/SkillQuickBar.js";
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
	/** Holds the welcome intro animation until any Electron startup overlay begins exiting. */
	introReady?: boolean;
}

const BtwHeaderControl = memo(function BtwHeaderControl({
	sessionId,
	terminalControl,
}: {
	sessionId: string;
	terminalControl?: ReactNode;
}) {
	const { t } = useTranslation();
	const btwPanelOpen = useBtwStore((s) => s.isVisible);
	return (
		<div className="flex items-center gap-2">
			<Tooltip label={t("btw.title")} side="bottom">
				<button
					type="button"
					data-inno-btw-trigger=""
					className={`inno-conversation-btw-control flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)] disabled:opacity-50 ${btwPanelOpen ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}`}
					aria-label={t("btw.title")}
					aria-expanded={btwPanelOpen}
					onClick={() => {
						if (useAppStore.getState().workspaceMode === "collapsed") {
							void useBtwStore.getState().openFloating(sessionId);
						} else {
							void useBtwStore.getState().openInWorkspace(sessionId).then(() => {
								useWorkspaceStore.getState().setActiveSurface("btw");
							});
						}
					}}
				>
					<MessageCircleQuestion size={16} />
				</button>
			</Tooltip>
			{terminalControl}
		</div>
	);
});

export const ChatCenter = memo(function ChatCenter({
	onPreviewFile,
	desktopHeaderHost,
	terminalControl,
	searchTarget,
	onSearchTargetHandled,
	introReady = true,
}: ChatCenterProps) {
	const { t } = useTranslation();
	const composerRef = useRef<ChatComposerSectionHandle | null>(null);
	const [isUploading, setIsUploading] = useState(false);

	const chat = useChatStore(
		useShallow((s) => ({
			messages: s.messages,
			isSending: s.isSending,
			isLoadingHistory: s.isLoadingHistory || s.isRestoringQuestionTurn,
			isRestoringQuestionTurn: s.isRestoringQuestionTurn,
			jobStreaming: s.jobStreaming,
			jobStreamInCurrentSession: s.jobStreamInCurrentSession,
			canReconnect: s.canReconnect,
			lastUserPrompt: s.lastUserPrompt,
			pendingQuestion: s.isRestoringQuestionTurn ? null : s.pendingQuestion,
			pendingPermission: s.pendingPermission,
			queueBlocker: s.queueBlocker,
			blockerResolved: s.blockerResolved,
			chatQueue: s.chatQueue,
		})),
	);
	const sessions = useSessionsStore(
		useShallow((s) => {
			const currentMeta = s.currentSessionId
				? s.sessions.find((item) => item.id === s.currentSessionId)
				: undefined;
			return {
				list: s.sessions,
				currentSessionId: s.currentSessionId,
				openingSessionId: s.openingSessionId,
				contextUsageRevision: s.contextUsageRevision,
				preselectedWorkspaceId: s.preselectedWorkspaceId,
				busyBlocker: s.busyBlocker,
				isWelcome: s.isWelcomeView(),
				currentSessionName: currentMeta?.name,
				currentSessionHasTopic: currentMeta?.hasTopic === true,
				currentSessionOrigin: currentMeta?.origin,
			};
		}),
	);
	const workspaces = useWorkspacesStore(
		useShallow((s) => ({
			list: s.workspaces,
			hasLoaded: s.hasLoaded,
		})),
	);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const appLayout = useAppStore(
		useShallow((s) => ({
			sidebarCollapsed: s.sidebarCollapsed,
			workspaceMode: s.workspaceMode,
		})),
	);

	// Derive a deterministic layout key synchronously instead of bouncing through
	// two cascading useEffect setState calls on every sidebar/workspace toggle.
	const layoutShiftKey = (appLayout.sidebarCollapsed ? 4 : 0)
		+ (appLayout.workspaceMode === "full" ? 2 : appLayout.workspaceMode === "half" ? 1 : appLayout.workspaceMode === "quarter" ? 3 : 0);

	const isWelcome = sessions.isWelcome;
	const composerKey = composerScopeKey(isWelcome, sessions.currentSessionId);
	const composerRuntime = getComposerRuntime(composerKey);
	useEffect(() => {
		activateComposerScope(composerKey);
		return () => releaseComposerScope(composerKey);
	}, [composerKey]);
	useEffect(() => {
		if (isWelcome) void useChatStore.getState().refreshQueue();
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
		useSkillsStore.getState().openSkillPreview(skillName);
		useAppStore.getState().setPage("skills");
	}, []);

	const openReferencedSession = useCallback((sessionId: string) => {
		void useSessionsStore.getState().openSession(sessionId);
	}, []);

	const openSmartFilePreview = useCallback((path: string, workspaceId = useWorkspaceStore.getState().activeWorkspaceId) => {
		useAppStore.getState().setRightPanelTab("preview");
		useWorkspaceStore.getState().clearStreamingPreview();
		void useWorkspaceStore.getState().selectFile(path, () => true, workspaceId);
		void onPreviewFile(WORKSPACE_PREVIEW_DEFAULT_WIDTH);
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
		void useChatStore.getState().retry();
	}, [pinBottomForSend]);

	const selectedWorkspaceId = isWelcome ? (wsMode === "existing" ? wsExistingId : null) : activeWorkspaceId;
	const selectedKind: "workspace" | "temp" | "new" = isWelcome ? (wsMode === "existing" ? "workspace" : wsMode) : "workspace";
	const openNewWorkspaceConfig = useCallback(
		(initialName?: string) => setConfigurationWorkspace({ kind: "new", initialName }),
		[setConfigurationWorkspace],
	);
	const workspaceContextDisabled = isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission);
	const workspaceContext = useMemo(() => (
		isWelcome ? (
			<WorkspaceSwitcher
				workspaces={workspaces.list}
				selectedWorkspaceId={selectedWorkspaceId}
				selectedKind={selectedKind}
				onCreate={openNewWorkspaceConfig}
				onEdit={setConfigurationWorkspace}
				busy={isSwitchingWorkspace}
				disabled={workspaceContextDisabled}
				onChange={handleWorkspaceChange}
				onImport={handleWorkspaceImport}
			/>
		) : undefined
	), [isWelcome, workspaces.list, selectedWorkspaceId, selectedKind, openNewWorkspaceConfig, setConfigurationWorkspace, isSwitchingWorkspace, workspaceContextDisabled, handleWorkspaceChange, handleWorkspaceImport]);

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

	const btwControl = useMemo(
		() => (!isWelcome && sessions.currentSessionId
			? <BtwHeaderControl sessionId={sessions.currentSessionId} terminalControl={terminalControl} />
			: undefined),
		[isWelcome, sessions.currentSessionId, terminalControl],
	);

	const btwPanelNode = useMemo(() => <BtwPanel />, []);

	const composerPlaceholder = isWelcome ? t("chat.welcomePlaceholder") : t("chat.composerPlaceholder");
	const hasPendingQuestion = Boolean(chat.pendingQuestion);
	const chatMessageCount = chat.messages.length;
	const composerElement = useMemo(() => (
		<ChatComposerSection
			key={composerKey}
			ref={composerRef}
			runtime={composerRuntime}
			placeholder={composerPlaceholder}
			isWelcome={isWelcome}
			currentSessionId={sessions.currentSessionId}
			openingSessionId={sessions.openingSessionId}
			contextUsageRevision={sessions.contextUsageRevision}
			workspacesList={workspaces.list}
			wsMode={wsMode}
			wsExistingId={wsExistingId}
			uploadWorkspaceId={uploadWorkspaceId}
			activeWorkspaceId={activeWorkspaceId}
			hasConversationStatus={hasConversationStatus}
			chatIsSending={chat.isSending}
			chatIsLoadingHistory={chat.isLoadingHistory}
			chatMessageCount={chatMessageCount}
			jobStreaming={chat.jobStreaming}
			canReconnect={chat.canReconnect}
			hasPendingQuestion={hasPendingQuestion}
			workspaceControl={workspaceContext}
			layoutShiftKey={layoutShiftKey}
			buildSessionInput={buildSessionInput}
			onWsError={setWsError}
			onUploadingChange={setIsUploading}
			onPinBottomForSend={pinBottomForSend}
			onSyncComposerClearance={syncComposerClearance}
			onOpenFilePreview={openSmartFilePreview}
			onOpenSkillPanel={openSkillPanel}
		/>
	), [
		composerKey,
		composerRuntime,
		composerPlaceholder,
		isWelcome,
		sessions.currentSessionId,
		sessions.openingSessionId,
		sessions.contextUsageRevision,
		workspaces.list,
		wsMode,
		wsExistingId,
		uploadWorkspaceId,
		activeWorkspaceId,
		hasConversationStatus,
		chat.isSending,
		chat.isLoadingHistory,
		chatMessageCount,
		chat.jobStreaming,
		chat.canReconnect,
		hasPendingQuestion,
		workspaceContext,
		layoutShiftKey,
		buildSessionInput,
		setWsError,
		pinBottomForSend,
		syncComposerClearance,
		openSmartFilePreview,
		openSkillPanel,
	]);

	if (isWelcome) {
		const selectedWorkspace = workspaces.list.find((ws) => ws.id === selectedWorkspaceId);
		const welcomeDisabled = isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission);
		return (
			<>
				<WelcomeChatStage
					workspaces={workspaces.list}
					workspacesLoading={!workspaces.hasLoaded}
					selectedWorkspace={selectedWorkspace}
					selectedWorkspaceId={selectedWorkspaceId}
					disabled={welcomeDisabled}
					composerRef={composerRef}
					topOverlay={queuePanel}
					questionHint={questionHint}
					busyBlocker={busyBlocker}
					composer={composerElement}
					wsError={wsError}
					introReady={introReady}
					onSelectWorkspace={(workspaceId) => {
						void handleWorkspaceChange({ kind: "workspace", workspaceId });
						composerRef.current?.focusInput();
					}}
					onCreateWorkspace={() => setConfigurationWorkspace({ kind: "new" })}
					onEditWorkspace={setConfigurationWorkspace}
				/>
				{configurationWorkspace ? (
					<WorkspaceConfigurationDialog
						workspace={"kind" in configurationWorkspace ? undefined : configurationWorkspace}
						initialName={"kind" in configurationWorkspace ? configurationWorkspace.initialName : undefined}
						workspaces={workspaces.list}
						onClose={() => setConfigurationWorkspace(null)}
						onSaved={(workspace, pin) => {
							if (pin) useHomeShortcutsStore.getState().add(`workspace:${workspace.id}`);
							if ("kind" in configurationWorkspace) {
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
				collapseUserMessages={sessions.currentSessionOrigin === "scheduler"}
				scrollRef={scrollRef}
				onScroll={handleChatScroll}
				onPauseAutoScroll={pauseAutoScroll}
				showLatestButton={showLatestButton}
				onJumpToLatest={jumpToLatest}
				questionHint={questionHint}
				busyBlocker={busyBlocker}
				composer={composerElement}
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
				sessionTitle={sessions.currentSessionName}
				sessionHasTopic={sessions.currentSessionHasTopic}
				sessionOpening={sessions.openingSessionId === sessions.currentSessionId}
				workspaceControl={headerWorkspaceControl}
				desktopHeaderHost={desktopHeaderHost}
				workspaceCollapsed={appLayout.workspaceMode === "collapsed"}
				sidebarCollapsed={appLayout.sidebarCollapsed}
			/>
		</>
	);
});

function WelcomeChatStage({
	workspaces,
	workspacesLoading,
	selectedWorkspace,
	selectedWorkspaceId,
	disabled,
	composerRef,
	topOverlay,
	questionHint,
	busyBlocker,
	composer,
	wsError,
	introReady,
	onSelectWorkspace,
	onCreateWorkspace,
	onEditWorkspace,
}: {
	workspaces: WorkspaceMeta[];
	workspacesLoading: boolean;
	selectedWorkspace: WorkspaceMeta | undefined;
	selectedWorkspaceId: string | null;
	disabled: boolean;
	composerRef: RefObject<ChatComposerSectionHandle | null>;
	topOverlay: ReactNode;
	questionHint: ReactNode;
	busyBlocker: ReactNode;
	composer: ReactNode;
	wsError: string;
	introReady: boolean;
	onSelectWorkspace: (workspaceId: string) => void;
	onCreateWorkspace: () => void;
	onEditWorkspace: (workspace: WorkspaceMeta) => void;
}) {
	const dashboard = useHomeDashboard({
		workspaces,
		workspacesLoading,
		selectedId: selectedWorkspaceId,
		disabled,
		onSelect: onSelectWorkspace,
		onOpenSession: (sessionId) => {
			void useSessionsStore.getState().openSession(sessionId);
		},
		onPickSkill: (skillName, starterPrompt) => {
			composerRef.current?.insertSkillPrompt(skillName, starterPrompt);
		},
		onUsePrompt: (promptText, workspaceId) => {
			if (workspaceId) onSelectWorkspace(workspaceId);
			composerRef.current?.fillPrompt(promptText);
		},
		onCreate: onCreateWorkspace,
		onEdit: onEditWorkspace,
	});

	return (
		<>
			<ChatWelcome
				topOverlay={topOverlay}
				questionHint={questionHint}
				busyBlocker={busyBlocker}
				composer={composer}
				skillBar={(
					<SkillQuickBar
						workspace={selectedWorkspace}
						disabled={disabled}
						onPickSkill={(skillName, prompt) => composerRef.current?.insertSkillPrompt(skillName, prompt)}
						onOpenSkillsPage={() => useAppStore.getState().setPage("skills")}
					/>
				)}
				compactHome={dashboard.briefCollapsed}
				organizerOpen={dashboard.organizerOpen}
				organizer={dashboard.organizer}
				shortcuts={dashboard.brief}
				wsError={wsError}
				introReady={introReady}
			/>
			{dashboard.dialogs}
		</>
	);
}
