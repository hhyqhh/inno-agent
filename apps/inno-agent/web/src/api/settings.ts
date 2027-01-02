import { apiFetch } from "./client.js";
import type { AppUpdateState, InnoSettings, InnoThinkingLevel, PromptAssistSettings, SmartInputSettings, UpsertProviderRequest, ChannelsSettingsPayload, WindowCloseBehavior, NarrowWindowPanelMode, UiScale, ReduceMotionPreference, TaskProcessDisplay, InteractionBehavior, SendKeyBehavior, MaxConcurrentSessions, WebAccessSettings, WebAccessSettingsPayload, PermissionPolicyMode, SmartCompactSettingsPatch, LiteratureReviewSettings, LiteratureReviewSettingsPatch, LiteratureReviewProbeResult } from "../types/settings.js";

export async function getSettings(): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings");
}

export async function switchBackendModel(provider: string, model: string): Promise<Pick<InnoSettings, "defaultProvider" | "defaultModel">> {
	return apiFetch<Pick<InnoSettings, "defaultProvider" | "defaultModel">>("/api/settings/model", {
		method: "POST",
		body: JSON.stringify({ provider, model }),
	});
}

/** Set the thinking level a model's conversation turns use; `null` clears it back to the model's default. */
export async function setModelThinkingLevel(provider: string, model: string, level: InnoThinkingLevel | null): Promise<{ provider: string; model: string; chatThinkingLevel?: InnoThinkingLevel }> {
	return apiFetch<{ provider: string; model: string; chatThinkingLevel?: InnoThinkingLevel }>("/api/settings/thinking-level", {
		method: "POST",
		body: JSON.stringify({ provider, model, level }),
	});
}

export async function upsertProvider(payload: UpsertProviderRequest): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/providers", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export async function deleteProviderApi(providerId: string): Promise<InnoSettings> {
	return apiFetch<InnoSettings>(`/api/settings/providers/${encodeURIComponent(providerId)}`, {
		method: "DELETE",
	});
}

export async function deleteModelApi(providerId: string, modelId: string): Promise<InnoSettings> {
	return apiFetch<InnoSettings>(
		`/api/settings/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
		{ method: "DELETE" },
	);
}

export interface ModelOrderPayload {
	modelOrder?: string[];
	providerOrder?: string[];
}

export async function saveModelOrderApi(payload: ModelOrderPayload): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/model-order", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export interface ProbeModelsRequest {
	baseUrl: string;
	apiKey?: string;
	providerId?: string;
	api?: string;
}

export async function probeProviderModels(payload: ProbeModelsRequest, signal?: AbortSignal): Promise<{ models: string[] }> {
	return apiFetch<{ models: string[] }>("/api/settings/providers/probe-models", {
		method: "POST",
		body: JSON.stringify(payload),
		signal,
	});
}

export async function saveChannelsSettings(payload: ChannelsSettingsPayload): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/channels", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export interface MemorySettingsPatch {
	l1Enabled?: boolean;
	l2Enabled?: boolean;
	l3Enabled?: boolean;
}

export async function saveMemorySettings(patch: MemorySettingsPatch): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/memory", {
		method: "PUT",
		body: JSON.stringify(patch),
	});
}

export interface PermissionSettingsPatch {
	enabled?: boolean;
	mode?: PermissionPolicyMode;
}

export async function savePermissionSettings(patch: PermissionSettingsPatch): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/permissions", {
		method: "PUT",
		body: JSON.stringify(patch),
	});
}

export async function savePermissionMode(mode: PermissionPolicyMode): Promise<InnoSettings> {
	return savePermissionSettings({ mode });
}

export async function saveSubagentsSettings(enabled: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/subagents", {
		method: "PUT",
		body: JSON.stringify({ enabled }),
	});
}

export async function saveComputerUseSettings(enabled: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/computer-use", {
		method: "PUT",
		body: JSON.stringify({ enabled }),
	});
}

export async function saveCodemodeSettings(enabled: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/codemode", {
		method: "PUT",
		body: JSON.stringify({ enabled }),
	});
}

export async function saveCodemodeReadOnlySettings(readOnly: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/codemode", {
		method: "PUT",
		body: JSON.stringify({ readOnly }),
	});
}

export async function saveSmartCompactSettings(patch: SmartCompactSettingsPatch): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/smart-compact", {
		method: "PUT",
		body: JSON.stringify(patch),
	});
}

export async function saveLiteratureReviewSettings(patch: LiteratureReviewSettingsPatch): Promise<LiteratureReviewSettings> {
	return apiFetch<LiteratureReviewSettings>("/api/settings/literature-review", {
		method: "PUT",
		body: JSON.stringify(patch),
	});
}

export async function probeLiteratureReviewSettings(patch: LiteratureReviewSettingsPatch): Promise<LiteratureReviewProbeResult> {
	return apiFetch<LiteratureReviewProbeResult>("/api/settings/literature-review/test", {
		method: "POST",
		body: JSON.stringify(patch),
	});
}

export async function saveSmartInputSettings(payload: SmartInputSettings): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/smart-input", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export async function savePromptAssistSettings(payload: PromptAssistSettings): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/prompt-assist", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export async function saveMcpSettings(enabled: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/mcp", {
		method: "PUT",
		body: JSON.stringify({ enabled }),
	});
}

export interface OcrSettingsPayload {
	token: string;
	model?: string;
	baseUrl?: string;
}

export async function saveOcrSettings(payload: OcrSettingsPayload): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/ocr", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export async function saveTavilySettings(apiKey: string): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/tavily", {
		method: "PUT",
		body: JSON.stringify({ apiKey }),
	});
}

export async function getWebAccessSettings(): Promise<WebAccessSettings> {
	return apiFetch<WebAccessSettings>("/api/settings/web-access");
}

export async function saveWebAccessSettings(payload: WebAccessSettingsPayload): Promise<WebAccessSettings> {
	return apiFetch<WebAccessSettings>("/api/settings/web-access", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export interface ContentHubPayload {
	type: "github" | "bundle";
	owner?: string;
	repo?: string;
	ref?: string;
	skillsPath?: string;
	presetsPath?: string;
	baseUrl?: string;
	token?: string;
}

export async function saveContentHubSettings(payload: ContentHubPayload): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/content-hub", {
		method: "PUT",
		body: JSON.stringify(payload),
	});
}

export async function saveUpdatePreferences(skipUpdateCheck: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/update-preferences", {
		method: "PUT",
		body: JSON.stringify({ skipUpdateCheck }),
	});
}

export async function checkAppVersion(): Promise<AppUpdateState> {
	return apiFetch<AppUpdateState>("/api/version/check");
}

export async function saveThemeSettings(theme: string): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/theme", {
		method: "PUT",
		body: JSON.stringify({ theme }),
	});
}

export async function saveCloseBehavior(closeBehavior: WindowCloseBehavior): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/close-behavior", {
		method: "PUT",
		body: JSON.stringify({ closeBehavior }),
	});
}

export async function saveNarrowWindowPanelMode(narrowWindowPanelMode: NarrowWindowPanelMode): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/narrow-window-panel-mode", {
		method: "PUT",
		body: JSON.stringify({ narrowWindowPanelMode }),
	});
}

export async function saveRememberWindowBounds(rememberWindowBounds: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/window-bounds-preference", {
		method: "PUT",
		body: JSON.stringify({ rememberWindowBounds }),
	});
}

export async function saveUiScale(uiScale: UiScale): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/ui-scale", {
		method: "PUT",
		body: JSON.stringify({ uiScale }),
	});
}

export async function saveReduceMotion(reduceMotion: ReduceMotionPreference): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/reduce-motion", {
		method: "PUT",
		body: JSON.stringify({ reduceMotion }),
	});
}

export async function saveTaskProcessDisplay(taskProcessDisplay: TaskProcessDisplay): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/task-process-display", {
		method: "PUT",
		body: JSON.stringify({ taskProcessDisplay }),
	});
}

export async function saveInteractionBehavior(interactionBehavior: InteractionBehavior): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/interaction-behavior", {
		method: "PUT",
		body: JSON.stringify({ interactionBehavior }),
	});
}

export async function saveSendKeyBehavior(sendKeyBehavior: SendKeyBehavior): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/send-key-behavior", {
		method: "PUT",
		body: JSON.stringify({ sendKeyBehavior }),
	});
}

export async function saveMaxConcurrentSessions(maxConcurrentSessions: MaxConcurrentSessions): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/max-concurrent-sessions", {
		method: "PUT",
		body: JSON.stringify({ maxConcurrentSessions }),
	});
}

export async function saveMarkdownSettings(mathSingleDollar: boolean): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/markdown", {
		method: "PUT",
		body: JSON.stringify({ mathSingleDollar }),
	});
}

export async function saveHomeShortcuts(cards: Array<{ key: string; size: "standard" | "wide" }>): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/home-shortcuts", {
		method: "PUT",
		body: JSON.stringify({ cards }),
	});
}

export async function saveHomeQuickSkills(
	workspaceKey: string,
	skills: string[] | null,
): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/home-quick-skills", {
		method: "PUT",
		body: JSON.stringify({ workspaceKey, skills }),
	});
}

export async function syncHomeQuickSkillsMap(
	homeQuickSkills: Record<string, string[]>,
): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/home-quick-skills", {
		method: "PUT",
		body: JSON.stringify({ homeQuickSkills }),
	});
}

export async function saveRecentFiles(
	recentFiles: Array<{ workspaceId: string | null; path: string; name: string; openedAt: number }>,
): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/recent-files", {
		method: "PUT",
		body: JSON.stringify({ recentFiles }),
	});
}

export async function saveSidebarState(patch: {
	collapsedGroups?: string[];
	collapsedSections?: { pinned: boolean; projects: boolean; recent: boolean };
}): Promise<InnoSettings> {
	return apiFetch<InnoSettings>("/api/settings/sidebar-state", {
		method: "PUT",
		body: JSON.stringify(patch),
	});
}

export async function feishuQrRegister(): Promise<{ deviceCode: string; qrUrl: string; expiresIn: number; interval: number }> {
	return apiFetch<{ deviceCode: string; qrUrl: string; expiresIn: number; interval: number }>("/api/channels/feishu/qr-register", {
		method: "POST",
	});
}

export async function feishuQrStatus(deviceCode: string): Promise<{ status: string }> {
	return apiFetch<{ status: string }>(`/api/channels/feishu/qr-status?deviceCode=${encodeURIComponent(deviceCode)}`);
}

export async function wechatQrLogin(): Promise<{ qrId: string; qrUrl: string }> {
	return apiFetch<{ qrId: string; qrUrl: string }>("/api/channels/wechat/qr-login", {
		method: "POST",
	});
}

export async function wechatQrStatus(qrId: string): Promise<{ status: string; botId?: string }> {
	return apiFetch<{ status: string; botId?: string }>(`/api/channels/wechat/qr-status?qrId=${encodeURIComponent(qrId)}`);
}

export async function wechatStatus(): Promise<{ configured: boolean; connected: boolean; botId?: string; loggedIn?: boolean }> {
	return apiFetch<{ configured: boolean; connected: boolean; botId?: string; loggedIn?: boolean }>("/api/channels/wechat/status");
}

export async function fetchDiagnosticsBundle(
	clientLogs?: Array<{ time: string; level: string; scope: string; message: string; detail?: string }>,
	days = 3,
): Promise<{ blob: Blob; fileName: string }> {
	const res = await fetch(`/api/diagnostics/bundle?days=${encodeURIComponent(String(days))}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ clientLogs: clientLogs ?? [] }),
	});
	if (!res.ok) {
		const raw = await res.text().catch(() => "");
		throw new Error(raw.trim().slice(0, 200) || res.statusText || `HTTP ${res.status}`);
	}
	const disposition = res.headers.get("content-disposition") ?? "";
	const match = /filename="([^"]+)"/i.exec(disposition);
	const fallbackName = `inno-agent-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
	const fileName = match?.[1] || fallbackName;
	const blob = await res.blob();
	return { blob, fileName };
}
