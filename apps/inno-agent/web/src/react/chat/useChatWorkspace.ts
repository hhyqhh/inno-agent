import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CreateSessionInput } from "../../api/sessions.js";
import {
	getWorkspaceSwitchPreview,
	switchSessionWorkspace,
	type WorkspaceMeta,
	type WorkspaceSwitchFileAction,
	type WorkspaceSwitchPreview,
	type WorkspaceSwitchResult,
} from "../../api/workspaces.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { pushNotice } from "../ui/index.js";
import type { WorkspaceChoice } from "../WorkspaceSwitcher.js";

export type WsMode = "temp" | "existing";
export type WorkspaceConfigurationTarget = WorkspaceMeta | { kind: "new"; initialName?: string };

const LAST_WS_MODE_KEY = "inno.lastWorkspaceMode";
const LAST_WS_ID_KEY = "inno.lastWorkspaceId";

function readLastWsMode(): WsMode {
	if (typeof window === "undefined") return "temp";
	const value = window.localStorage.getItem(LAST_WS_MODE_KEY);
	return value === "existing" ? value : "temp";
}

function readLastWsId(): string {
	if (typeof window === "undefined") return "";
	return window.localStorage.getItem(LAST_WS_ID_KEY) ?? "";
}

export function rememberWsChoice(mode: WsMode, existingId: string): void {
	if (typeof window === "undefined") return;
	window.localStorage.setItem(LAST_WS_MODE_KEY, mode === "existing" ? "existing" : "temp");
	if (mode === "existing" && existingId) window.localStorage.setItem(LAST_WS_ID_KEY, existingId);
	else window.localStorage.removeItem(LAST_WS_ID_KEY);
}

export interface UseChatWorkspaceParams {
	isWelcome: boolean;
	currentSessionId: string | null;
	preselectedWorkspaceId: string | null | undefined;
	workspaces: WorkspaceMeta[];
	activeWorkspaceId: string | null;
	isBusy: boolean;
	isUploading: boolean;
}

/**
 * Owns welcome-screen draft workspace selection and active-conversation
 * workspace switch preview/conflict/confirm flow.
 */
export function useChatWorkspace({
	isWelcome,
	currentSessionId,
	preselectedWorkspaceId,
	workspaces,
	activeWorkspaceId,
	isBusy,
	isUploading,
}: UseChatWorkspaceParams) {
	const { t } = useTranslation();
	const [wsMode, setWsMode] = useState<WsMode>(() => readLastWsMode());
	const [configurationWorkspace, setConfigurationWorkspace] = useState<WorkspaceConfigurationTarget | null>(null);
	const [wsExistingId, setWsExistingId] = useState(() => readLastWsId());
	const [wsError, setWsError] = useState("");
	const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
	const [workspaceSwitchPreview, setWorkspaceSwitchPreview] = useState<WorkspaceSwitchPreview | null>(null);
	const [workspaceSwitchPhase, setWorkspaceSwitchPhase] = useState<"loading" | "executing" | null>(null);
	const [workspaceSwitchFileActions, setWorkspaceSwitchFileActions] = useState<Record<string, WorkspaceSwitchFileAction>>({});
	const [workspaceSwitchResult, setWorkspaceSwitchResult] = useState<WorkspaceSwitchResult | null>(null);
	const workspaceSwitchRequestRef = useRef(0);

	const selectableWorkspaces = useMemo(
		() => workspaces.filter((workspace) => !workspace.isTemp && !workspace.id.startsWith("channel-")),
		[workspaces],
	);

	const tempWorkspaceId = workspaces.find((workspace) => workspace.isTemp)?.id;
	const uploadWorkspaceId: string | undefined | null = isWelcome
		? (wsMode === "temp"
			? tempWorkspaceId
			: wsMode === "existing" && wsExistingId
				? wsExistingId
				: null)
		: activeWorkspaceId;

	useEffect(() => {
		if (isWelcome && workspaces.length === 0) void useWorkspacesStore.getState().load();
	}, [isWelcome, workspaces.length]);

	useEffect(() => {
		if (wsMode === "existing" && wsExistingId && workspaces.length > 0) {
			if (!selectableWorkspaces.some((workspace) => workspace.id === wsExistingId)) {
				setWsMode("temp");
				setWsExistingId("");
				rememberWsChoice("temp", "");
			}
		}
	}, [wsMode, wsExistingId, workspaces.length, selectableWorkspaces]);

	useEffect(() => {
		if (preselectedWorkspaceId === undefined) return;
		setWsMode(preselectedWorkspaceId === null ? "temp" : "existing");
		setWsExistingId(preselectedWorkspaceId ?? "");
	}, [preselectedWorkspaceId]);

	useEffect(() => {
		if (!isWelcome) return;
		if (wsMode === "existing" && wsExistingId) {
			void useWorkspaceStore.getState().setActiveWorkspace(wsExistingId);
		} else if (wsMode === "temp") {
			// Returning to the welcome page or falling back from a deleted workspace
			// must also sync the file panel back to the shared temporary workspace.
			void useWorkspaceStore.getState().setActiveWorkspace(tempWorkspaceId ?? null);
		}
	}, [isWelcome, wsMode, wsExistingId, tempWorkspaceId]);

	const handleWorkspaceChange = useCallback(async (choice: WorkspaceChoice) => {
		setWsError("");
		if (isWelcome) {
			if (choice.kind !== "new") useSessionsStore.getState().setPreselectedWorkspace();
			if (choice.kind === "temp") {
				setWsMode("temp");
				setWsExistingId("");
				const tempWorkspace = workspaces.find((workspace) => workspace.isTemp);
				void useWorkspaceStore.getState().setActiveWorkspace(tempWorkspace?.id ?? null);
			} else if (choice.kind === "workspace") {
				setWsMode("existing");
				setWsExistingId(choice.workspaceId);
			} else {
				setConfigurationWorkspace({ kind: "new", initialName: choice.name });
			}
			return;
		}

		const sessionId = currentSessionId;
		if (!sessionId) return;
		if (choice.kind === "new") {
			setWsError(t("chat.workspaceSwitchExistingOnly"));
			return;
		}
		const targetWorkspaceId = choice.kind === "workspace"
			? choice.workspaceId
			: choice.kind === "temp"
				? workspaces.find((workspace) => workspace.isTemp)?.id
				: undefined;
		if (!targetWorkspaceId) {
			setWsError(t("chat.workspaceUnavailable"));
			return;
		}
		const currentWorkspaceId = activeWorkspaceId ?? workspaces.find((workspace) => workspace.isTemp)?.id ?? null;
		if (targetWorkspaceId === currentWorkspaceId) return;
		if (isBusy || isUploading) {
			setWsError(t("chat.workspaceBusy"));
			return;
		}

		const requestId = ++workspaceSwitchRequestRef.current;
		setIsSwitchingWorkspace(true);
		setWorkspaceSwitchPhase("loading");
		setWorkspaceSwitchPreview(null);
		setWorkspaceSwitchResult(null);
		setWorkspaceSwitchFileActions({});
		try {
			const preview = await getWorkspaceSwitchPreview(sessionId, targetWorkspaceId);
			if (workspaceSwitchRequestRef.current !== requestId) return;
			setWorkspaceSwitchPreview(preview);
			setWorkspaceSwitchFileActions(Object.fromEntries(preview.files.filter((file) => file.selectable).map((file) => [file.path, "none" as const])));
		} catch (error) {
			if (workspaceSwitchRequestRef.current === requestId) setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			if (workspaceSwitchRequestRef.current === requestId) {
				setWorkspaceSwitchPhase(null);
				setIsSwitchingWorkspace(false);
			}
		}
	}, [activeWorkspaceId, currentSessionId, isBusy, isUploading, isWelcome, t, workspaces]);

	const closeWorkspaceSwitch = useCallback(() => {
		workspaceSwitchRequestRef.current += 1;
		setIsSwitchingWorkspace(false);
		setWorkspaceSwitchPreview(null);
		setWorkspaceSwitchPhase(null);
		setWorkspaceSwitchFileActions({});
		setWorkspaceSwitchResult(null);
		setWsError("");
	}, []);

	const setWorkspaceSwitchFileAction = useCallback((path: string, action: WorkspaceSwitchFileAction) => {
		setWorkspaceSwitchFileActions((current) => ({ ...current, [path]: action }));
	}, []);

	const handleWorkspaceSwitchConfirm = useCallback(async () => {
		const sessionId = currentSessionId;
		const preview = workspaceSwitchPreview;
		if (!sessionId || !preview || workspaceSwitchPhase === "executing") return;
		const requestId = ++workspaceSwitchRequestRef.current;
		setWorkspaceSwitchPhase("executing");
		setIsSwitchingWorkspace(true);
		setWsError("");
		try {
			const result = await switchSessionWorkspace(sessionId, {
				targetWorkspaceId: preview.targetWorkspace.id,
				fileActions: workspaceSwitchFileActions,
			});
			if (workspaceSwitchRequestRef.current !== requestId) return;
			setWorkspaceSwitchResult(result);
			if (result.switched) {
				await useWorkspaceStore.getState().setActiveWorkspace(result.targetWorkspace.id);
				await useWorkspacesStore.getState().load();
			}
		} catch (error) {
			if (workspaceSwitchRequestRef.current === requestId) setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			if (workspaceSwitchRequestRef.current === requestId) {
				setWorkspaceSwitchPhase(null);
				setIsSwitchingWorkspace(false);
			}
		}
	}, [currentSessionId, t, workspaceSwitchFileActions, workspaceSwitchPhase, workspaceSwitchPreview]);

	const handleWorkspaceImport = useCallback(async (file: File) => {
		setWsError("");
		if (!isWelcome && !currentSessionId) return;
		if (isBusy || isUploading) {
			setWsError(t("chat.workspaceBusy"));
			return;
		}
		setIsSwitchingWorkspace(true);
		try {
			const ws = await useWorkspacesStore.getState().importFromZip(file);
			await handleWorkspaceChange({ kind: "workspace", workspaceId: ws.id });
			pushNotice({
				tone: "success",
				title: t("workspace.importedNotice", { name: ws.name }),
			});
		} catch (error) {
			setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			setIsSwitchingWorkspace(false);
		}
	}, [currentSessionId, handleWorkspaceChange, isBusy, isUploading, isWelcome, t]);

	const buildSessionInput = useCallback((): CreateSessionInput | { __error: string } => {
		if (wsMode === "temp") return { newWorkspace: { isTemp: true } };
		if (!wsExistingId) return { __error: t("chat.errWsSelect") };
		return { workspaceId: wsExistingId };
	}, [wsMode, wsExistingId, t]);

	return {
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
	};
}
