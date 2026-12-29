import type { ReactNode } from "react";
import type { CreateSessionInput, SessionMeta } from "../../../api/sessions.js";
import type { WorkspaceMeta } from "../../../api/workspaces.js";
import type { ChatMessage } from "../../../types/chat.js";
import type { WsMode } from "../useChatWorkspace.js";
import type { ComposerRuntime } from "./composer-runtime.js";

export interface ChatComposerSectionHandle {
	focusInput: () => void;
	loadMessageForEdit: (message: ChatMessage) => void;
	clearEditTarget: () => void;
	insertSkillPrompt: (skillName: string, promptText: string) => void;
	fillPrompt: (promptText: string) => void;
}

export interface ChatComposerSectionProps {
	runtime: ComposerRuntime;
	placeholder: string;
	isWelcome: boolean;
	currentSessionId: string | null;
	openingSessionId: string | null;
	contextUsageRevision: number;
	sessionsList?: SessionMeta[];
	workspacesList: WorkspaceMeta[];
	wsMode: WsMode;
	wsExistingId: string;
	uploadWorkspaceId: string | undefined | null;
	activeWorkspaceId: string | null;
	hasConversationStatus: boolean;
	chatIsSending: boolean;
	chatIsLoadingHistory: boolean;
	chatMessageCount: number;
	jobStreaming: boolean;
	canReconnect: boolean;
	hasPendingQuestion: boolean;
	workspaceControl?: ReactNode;
	layoutShiftKey: number;
	buildSessionInput: () => CreateSessionInput | { __error: string };
	onWsError: (error: string) => void;
	onUploadingChange: (uploading: boolean) => void;
	onPinBottomForSend: () => void;
	onSyncComposerClearance: (height: number) => void;
	onOpenFilePreview: (path: string, workspaceId?: string | null) => void;
	onOpenSkillPanel: (skillName: string) => void;
}
