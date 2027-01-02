import { create } from "zustand";
import { useHomeQuickSkillsStore } from "./home-quick-skills-store.js";
import { useHomeShortcutsStore } from "./home-shortcuts-store.js";
import { useWorkspaceStore } from "./workspace-store.js";
import { hydrateSidebarState } from "../react/sidebar/sidebar-prefs.js";
import {
	getSettings,
	switchBackendModel,
	setModelThinkingLevel,
	upsertProvider,
	deleteProviderApi,
	deleteModelApi,
	saveModelOrderApi,
	type ModelOrderPayload,
	saveChannelsSettings,
	saveMemorySettings,
	savePermissionMode as savePermissionModeApi,
	savePermissionSettings as savePermissionSettingsApi,
	saveSubagentsSettings,
	saveComputerUseSettings,
	saveCodemodeSettings,
	saveCodemodeReadOnlySettings,
	saveSmartCompactSettings,
	saveSmartInputSettings,
	savePromptAssistSettings,
	saveMcpSettings,
	saveCloseBehavior,
	saveNarrowWindowPanelMode,
	saveRememberWindowBounds,
	saveUiScale,
	saveReduceMotion,
	saveTaskProcessDisplay,
	saveInteractionBehavior,
	saveSendKeyBehavior,
	saveMaxConcurrentSessions,
	saveMarkdownSettings,
	saveUpdatePreferences,
	saveOcrSettings,
	saveTavilySettings,
	saveContentHubSettings,
	type MemorySettingsPatch,
	type PermissionSettingsPatch,
	type ContentHubPayload,
	type OcrSettingsPayload,
} from "../api/settings.js";
import { applyReduceMotion, readCachedReduceMotion, syncEffectiveMotion } from "../utils/reduce-motion.js";
import type {
	InnoThinkingLevel,
	WindowCloseBehavior,
	NarrowWindowPanelMode,
	UiScale,
	ReduceMotionPreference,
	TaskProcessDisplay,
	InteractionBehavior,
	SendKeyBehavior,
	MaxConcurrentSessions,
	PermissionPolicyMode,
	InnoSettings,
	PromptAssistSettings,
	SmartInputSettings,
	SmartCompactSettingsPatch,
	UpsertProviderRequest,
	ChannelsSettingsPayload,
} from "../types/settings.js";

const UI_SCALE_STORAGE_KEY = "inno-ui-scale";

function applyUiScale(scale: UiScale | undefined): void {
	const resolved: UiScale = scale === "compact" ? "compact" : "comfortable";
	if (typeof document !== "undefined") {
		document.documentElement.dataset.uiScale = resolved;
	}
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(UI_SCALE_STORAGE_KEY, resolved);
		}
	} catch {
		// Ignore storage failures (e.g. private browsing / restricted env).
	}
}

// Fast-path hydration before /api/settings resolves so there is no font-size flash.
try {
	if (typeof document !== "undefined" && typeof localStorage !== "undefined") {
		const cached = localStorage.getItem(UI_SCALE_STORAGE_KEY);
		if (cached === "comfortable" || cached === "compact") {
			document.documentElement.dataset.uiScale = cached;
		}
		const cachedMotion = readCachedReduceMotion();
		if (cachedMotion === "on" || cachedMotion === "off") {
			document.documentElement.dataset.reduceMotion = cachedMotion;
		}
		syncEffectiveMotion();
	}
} catch {
	// Ignore storage read failures.
}

type SettingsSavingFlag =
	| "isSavingModel"
	| "isSavingThinkingLevel"
	| "isSavingProvider"
	| "isSavingChannels"
	| "isSavingMemory"
	| "isSavingOcr"
	| "isSavingTavily"
	| "isSavingContentHub"
	| "isSavingPermissionMode"
	| "isSavingSubagents"
	| "isSavingComputerUse"
	| "isSavingCodemode"
	| "isSavingCodemodeReadOnly"
	| "isSavingSmartCompact"
	| "isSavingSmartInput"
	| "isSavingPromptAssist"
	| "isSavingMcp"
	| "isSavingCloseBehavior"
	| "isSavingNarrowWindowPanelMode"
	| "isSavingWindowBounds"
	| "isSavingUiScale"
	| "isSavingReduceMotion"
	| "isSavingTaskProcessDisplay"
	| "isSavingInteractionBehavior"
	| "isSavingSendKeyBehavior"
	| "isSavingMaxConcurrentSessions"
	| "isSavingMarkdown"
	| "isSavingUpdatePrefs";

export interface SettingsState {
	settings: InnoSettings | null;
	isLoading: boolean;
	isSavingModel: boolean;
	isSavingThinkingLevel: boolean;
	isSavingProvider: boolean;
	isSavingChannels: boolean;
	isSavingMemory: boolean;
	isSavingOcr: boolean;
	isSavingTavily: boolean;
	isSavingContentHub: boolean;
	isSavingPermissionMode: boolean;
	isSavingSubagents: boolean;
	isSavingComputerUse: boolean;
	isSavingCodemode: boolean;
	isSavingCodemodeReadOnly: boolean;
	isSavingSmartCompact: boolean;
	isSavingSmartInput: boolean;
	isSavingPromptAssist: boolean;
	isSavingMcp: boolean;
	isSavingCloseBehavior: boolean;
	isSavingNarrowWindowPanelMode: boolean;
	isSavingWindowBounds: boolean;
	isSavingUiScale: boolean;
	isSavingReduceMotion: boolean;
	isSavingTaskProcessDisplay: boolean;
	isSavingInteractionBehavior: boolean;
	isSavingSendKeyBehavior: boolean;
	isSavingMaxConcurrentSessions: boolean;
	isSavingMarkdown: boolean;
	isSavingUpdatePrefs: boolean;
	error: string | null;

	load: () => Promise<void>;
	switchModel: (provider: string, model: string) => Promise<void>;
	setThinkingLevel: (provider: string, model: string, level: InnoThinkingLevel | null) => Promise<void>;
	saveProvider: (payload: UpsertProviderRequest) => Promise<void>;
	deleteProvider: (providerId: string) => Promise<void>;
	deleteModel: (providerId: string, modelId: string) => Promise<void>;
	saveModelOrder: (payload: ModelOrderPayload) => Promise<void>;
	saveChannels: (payload: ChannelsSettingsPayload) => Promise<void>;
	saveMemory: (patch: MemorySettingsPatch) => Promise<void>;
	saveSubagents: (enabled: boolean) => Promise<void>;
	saveComputerUse: (enabled: boolean) => Promise<void>;
	saveCodemode: (enabled: boolean) => Promise<void>;
	saveCodemodeReadOnly: (readOnly: boolean) => Promise<void>;
	saveSmartCompact: (patch: SmartCompactSettingsPatch) => Promise<void>;
	savePermissionMode: (mode: PermissionPolicyMode) => Promise<void>;
	savePermissionSettings: (patch: PermissionSettingsPatch) => Promise<void>;
	saveSmartInput: (payload: SmartInputSettings) => Promise<void>;
	savePromptAssist: (payload: PromptAssistSettings) => Promise<void>;
	saveMcp: (enabled: boolean) => Promise<void>;
	saveCloseBehavior: (closeBehavior: WindowCloseBehavior) => Promise<void>;
	saveNarrowWindowPanelMode: (mode: NarrowWindowPanelMode) => Promise<void>;
	saveRememberWindowBounds: (enabled: boolean) => Promise<void>;
	saveUiScale: (scale: UiScale) => Promise<void>;
	saveReduceMotion: (preference: ReduceMotionPreference) => Promise<void>;
	saveTaskProcessDisplay: (mode: TaskProcessDisplay) => Promise<void>;
	saveInteractionBehavior: (behavior: InteractionBehavior) => Promise<void>;
	saveSendKeyBehavior: (behavior: SendKeyBehavior) => Promise<void>;
	saveMaxConcurrentSessions: (limit: MaxConcurrentSessions) => Promise<void>;
	saveMathSingleDollar: (enabled: boolean) => Promise<void>;
	saveSkipUpdateCheck: (skipUpdateCheck: boolean) => Promise<void>;
	saveOcr: (payload: OcrSettingsPayload) => Promise<void>;
	saveTavily: (apiKey: string) => Promise<void>;
	saveContentHub: (payload: ContentHubPayload) => Promise<void>;
}

export function createSettingsStore() {
	return create<SettingsState>()((set, get) => {
		async function runSave(
			flag: SettingsSavingFlag,
			work: () => Promise<InnoSettings>,
			fallbackError: string,
			options: { rethrow?: boolean; reload?: boolean } = {},
		): Promise<void> {
			const { rethrow = true, reload = false } = options;
			set({ [flag]: true, error: null } as Partial<SettingsState>);
			try {
				const settings = await work();
				loadRequestId += 1;
				set({ settings });
				if (reload) await get().load();
			} catch (err) {
				set({ error: err instanceof Error ? err.message : fallbackError });
				if (rethrow) throw err;
			} finally {
				set({ [flag]: false } as Partial<SettingsState>);
			}
		}

		let loadRequestId = 0;

		return {
			settings: null,
			isLoading: false,
			isSavingModel: false,
			isSavingThinkingLevel: false,
			isSavingProvider: false,
			isSavingChannels: false,
			isSavingMemory: false,
			isSavingOcr: false,
			isSavingTavily: false,
			isSavingContentHub: false,
			isSavingPermissionMode: false,
			isSavingSubagents: false,
			isSavingComputerUse: false,
			isSavingCodemode: false,
			isSavingCodemodeReadOnly: false,
			isSavingSmartCompact: false,
			isSavingSmartInput: false,
			isSavingPromptAssist: false,
			isSavingMcp: false,
			isSavingCloseBehavior: false,
			isSavingNarrowWindowPanelMode: false,
			isSavingWindowBounds: false,
			isSavingUiScale: false,
			isSavingReduceMotion: false,
			isSavingTaskProcessDisplay: false,
			isSavingInteractionBehavior: false,
			isSavingSendKeyBehavior: false,
			isSavingMaxConcurrentSessions: false,
			isSavingMarkdown: false,
			isSavingUpdatePrefs: false,
			error: null,

			async load(): Promise<void> {
				const requestId = ++loadRequestId;
				set({ isLoading: true, error: null });
				try {
					const settings = await getSettings();
					if (requestId !== loadRequestId) return;
					set({ settings });
					applyUiScale(settings?.ui?.uiScale);
					applyReduceMotion(settings?.ui?.reduceMotion);
					useHomeShortcutsStore.getState().hydrate(settings?.ui?.homeShortcuts);
					useHomeQuickSkillsStore.getState().hydrate(settings?.ui?.homeQuickSkills);
					useWorkspaceStore.getState().hydrateRecentFiles(settings?.ui?.recentFiles);
					hydrateSidebarState(settings?.ui?.sidebarState);
				} catch (err) {
					if (requestId !== loadRequestId) return;
					// Keep any previously loaded settings on transient network errors so
					// background refreshes never wipe global UI/model configuration.
					set({
						error: err instanceof Error ? err.message : "Failed to load settings",
					});
				} finally {
					if (requestId === loadRequestId) set({ isLoading: false });
				}
			},

			async switchModel(provider: string, model: string): Promise<void> {
				set({ isSavingModel: true, error: null });
				let timer: ReturnType<typeof setTimeout> | null = null;
				try {
					const timeout = new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error("Switch model timed out")), 10_000);
					});
					await Promise.race([switchBackendModel(provider, model), timeout]);
					// Wait for the fresh settings snapshot before committing defaultModel so
					// defaultModel and activeThinkingLevel update atomically in one render
					// (otherwise the slider sees the new model paired with the old level and
					// snaps to index 0 before sliding back).
					await get().load();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to switch model" });
				} finally {
					if (timer !== null) clearTimeout(timer);
					set({ isSavingModel: false });
				}
			},

			/** Set the thinking level a model's conversation turns use; null clears it back to the model's default. */
			async setThinkingLevel(provider: string, model: string, level: InnoThinkingLevel | null): Promise<void> {
				set({ isSavingThinkingLevel: true, error: null });
				try {
					await setModelThinkingLevel(provider, model, level);
					await get().load();
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to set thinking level" });
				} finally {
					set({ isSavingThinkingLevel: false });
				}
			},

			async saveProvider(payload: UpsertProviderRequest): Promise<void> {
				// Propagate failure so callers (AddProviderWizard / ModelEditForm) keep the form open.
				await runSave("isSavingProvider", () => upsertProvider(payload), "Failed to save provider", { rethrow: true, reload: true });
			},

			async deleteProvider(providerId: string): Promise<void> {
				await runSave("isSavingProvider", () => deleteProviderApi(providerId), "Failed to delete provider", { rethrow: false, reload: true });
			},

			async deleteModel(providerId: string, modelId: string): Promise<void> {
				await runSave("isSavingProvider", () => deleteModelApi(providerId, modelId), "Failed to delete model", { rethrow: false, reload: true });
			},

			async saveModelOrder(payload: ModelOrderPayload): Promise<void> {
				const prev = get().settings;
				if (prev) {
					const reorder = <T,>(items: T[] | undefined, getKey: (item: T) => string, order: string[] | undefined): T[] | undefined => {
						if (!items || !order?.length) return items;
						const rank = new Map<string, number>();
						order.forEach((key, index) => { if (!rank.has(key)) rank.set(key, index); });
						return items
							.map((item, index) => ({ item, index, r: rank.get(getKey(item)) }))
							.sort((a, b) => {
								if (a.r !== undefined && b.r !== undefined) return a.r - b.r;
								if (a.r !== undefined) return -1;
								if (b.r !== undefined) return 1;
								return a.index - b.index;
							})
							.map((entry) => entry.item);
					};
					const nextUi = {
						...(prev.ui ?? { theme: "light", closeBehavior: "ask" as const, mathSingleDollar: false }),
						...(payload.modelOrder !== undefined ? { modelOrder: payload.modelOrder.length > 0 ? payload.modelOrder : undefined } : {}),
						...(payload.providerOrder !== undefined ? { providerOrder: payload.providerOrder.length > 0 ? payload.providerOrder : undefined } : {}),
					};
					set({
						error: null,
						settings: {
							...prev,
							ui: nextUi,
							configuredModels: payload.modelOrder !== undefined
								? reorder(prev.configuredModels, (m) => `${m.provider}:${m.id}`, payload.modelOrder)
								: prev.configuredModels,
							availableModels: payload.modelOrder !== undefined
								? reorder(prev.availableModels, (m) => `${m.provider}:${m.id}`, payload.modelOrder)
								: prev.availableModels,
						},
					});
				}
				try {
					const settings = await saveModelOrderApi(payload);
					set({ settings });
				} catch (err) {
					if (prev) set({ settings: prev });
					set({ error: err instanceof Error ? err.message : "Failed to save model order" });
				}
			},

			async saveChannels(payload: ChannelsSettingsPayload): Promise<void> {
				await runSave("isSavingChannels", () => saveChannelsSettings(payload), "Failed to save channels", { rethrow: false });
			},

			async saveMemory(patch: MemorySettingsPatch): Promise<void> {
				await runSave("isSavingMemory", () => saveMemorySettings(patch), "Failed to save memory settings");
			},

			async saveSubagents(enabled: boolean): Promise<void> {
				await runSave("isSavingSubagents", () => saveSubagentsSettings(enabled), "Failed to save subagents setting");
			},

			async saveComputerUse(enabled: boolean): Promise<void> {
				await runSave("isSavingComputerUse", () => saveComputerUseSettings(enabled), "Failed to save computer-use setting");
			},

			async saveCodemode(enabled: boolean): Promise<void> {
				await runSave("isSavingCodemode", () => saveCodemodeSettings(enabled), "Failed to save codemode setting");
			},

			async saveCodemodeReadOnly(readOnly: boolean): Promise<void> {
				await runSave("isSavingCodemodeReadOnly", () => saveCodemodeReadOnlySettings(readOnly), "Failed to save codemode read-only setting");
			},

			async saveSmartCompact(patch: SmartCompactSettingsPatch): Promise<void> {
				await runSave("isSavingSmartCompact", () => saveSmartCompactSettings(patch), "Failed to save Smart Compact settings");
			},

			async savePermissionMode(mode: PermissionPolicyMode): Promise<void> {
				await runSave("isSavingPermissionMode", () => savePermissionModeApi(mode), "Failed to save permission mode");
			},

			async savePermissionSettings(patch: PermissionSettingsPatch): Promise<void> {
				await runSave("isSavingPermissionMode", () => savePermissionSettingsApi(patch), "Failed to save permission settings");
			},

			async saveSmartInput(payload: SmartInputSettings): Promise<void> {
				await runSave("isSavingSmartInput", () => saveSmartInputSettings(payload), "Failed to save smart input settings");
			},

			async savePromptAssist(payload: PromptAssistSettings): Promise<void> {
				await runSave("isSavingPromptAssist", () => savePromptAssistSettings(payload), "Failed to save prompt assist settings");
			},

			async saveMcp(enabled: boolean): Promise<void> {
				await runSave("isSavingMcp", () => saveMcpSettings(enabled), "Failed to save MCP setting");
			},

			async saveCloseBehavior(closeBehavior: WindowCloseBehavior): Promise<void> {
				await runSave("isSavingCloseBehavior", () => saveCloseBehavior(closeBehavior), "Failed to save close behavior");
			},

			async saveNarrowWindowPanelMode(mode: NarrowWindowPanelMode): Promise<void> {
				await runSave("isSavingNarrowWindowPanelMode", () => saveNarrowWindowPanelMode(mode), "Failed to save narrow window panel mode");
			},

			async saveRememberWindowBounds(enabled: boolean): Promise<void> {
				await runSave("isSavingWindowBounds", () => saveRememberWindowBounds(enabled), "Failed to save window bounds preference");
			},

			async saveUiScale(scale: UiScale): Promise<void> {
				set({ isSavingUiScale: true, error: null });
				applyUiScale(scale);
				try {
					const settings = await saveUiScale(scale);
					set({ settings });
					applyUiScale(settings?.ui?.uiScale);
				} catch (err) {
					applyUiScale(get().settings?.ui?.uiScale);
					set({ error: err instanceof Error ? err.message : "Failed to save UI scale" });
					throw err;
				} finally {
					set({ isSavingUiScale: false });
				}
			},

			async saveReduceMotion(preference: ReduceMotionPreference): Promise<void> {
				set({ isSavingReduceMotion: true, error: null });
				applyReduceMotion(preference);
				try {
					const settings = await saveReduceMotion(preference);
					set({ settings });
					applyReduceMotion(settings?.ui?.reduceMotion);
				} catch (err) {
					applyReduceMotion(get().settings?.ui?.reduceMotion);
					set({ error: err instanceof Error ? err.message : "Failed to save reduce motion preference" });
					throw err;
				} finally {
					set({ isSavingReduceMotion: false });
				}
			},

			async saveTaskProcessDisplay(mode: TaskProcessDisplay): Promise<void> {
				await runSave("isSavingTaskProcessDisplay", () => saveTaskProcessDisplay(mode), "Failed to save task process display");
			},

			async saveInteractionBehavior(behavior: InteractionBehavior): Promise<void> {
				await runSave("isSavingInteractionBehavior", () => saveInteractionBehavior(behavior), "Failed to save interaction behavior");
			},

			async saveSendKeyBehavior(behavior: SendKeyBehavior): Promise<void> {
				await runSave("isSavingSendKeyBehavior", () => saveSendKeyBehavior(behavior), "Failed to save send key behavior");
			},

			async saveMaxConcurrentSessions(limit: MaxConcurrentSessions): Promise<void> {
				await runSave("isSavingMaxConcurrentSessions", () => saveMaxConcurrentSessions(limit), "Failed to save max concurrent sessions");
			},

			async saveMathSingleDollar(enabled: boolean): Promise<void> {
				await runSave("isSavingMarkdown", () => saveMarkdownSettings(enabled), "Failed to save Markdown settings");
			},

			async saveSkipUpdateCheck(skipUpdateCheck: boolean): Promise<void> {
				await runSave("isSavingUpdatePrefs", () => saveUpdatePreferences(skipUpdateCheck), "Failed to save update preferences");
			},

			async saveOcr(payload: OcrSettingsPayload): Promise<void> {
				await runSave("isSavingOcr", () => saveOcrSettings(payload), "Failed to save OCR settings");
			},

			async saveTavily(apiKey: string): Promise<void> {
				await runSave("isSavingTavily", () => saveTavilySettings(apiKey), "Failed to save Tavily settings");
			},

			async saveContentHub(payload: ContentHubPayload): Promise<void> {
				await runSave("isSavingContentHub", () => saveContentHubSettings(payload), "Failed to save content hub settings");
			},
		};
	});
}

export const useSettingsStore = createSettingsStore();
