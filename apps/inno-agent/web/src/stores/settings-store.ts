import { EventEmitter } from "./event-emitter.js";
import { useHomeShortcutsStore } from "./home-shortcuts-store.js";
import { workspaceStore } from "./workspace-store.js";
import { hydrateSidebarState } from "../react/sidebar/sidebar-prefs.js";
import { getSettings, switchBackendModel, setModelThinkingLevel, upsertProvider, deleteProviderApi, deleteModelApi, saveChannelsSettings, saveMemorySettings, savePermissionMode as savePermissionModeApi, saveComputerUseSettings, saveCodemodeSettings, saveSmartCompactSettings, saveSmartInputSettings, saveMcpSettings, saveCloseBehavior, saveNarrowWindowPanelMode, saveUiScale, saveTaskProcessDisplay, saveInteractionBehavior, saveMaxConcurrentSessions, saveMarkdownSettings, saveUpdatePreferences, saveOcrSettings, saveTavilySettings, saveContentHubSettings, type MemorySettingsPatch, type ContentHubPayload, type OcrSettingsPayload } from "../api/settings.js";
import type { InnoThinkingLevel, WindowCloseBehavior, NarrowWindowPanelMode, UiScale, TaskProcessDisplay, InteractionBehavior, MaxConcurrentSessions, PermissionPolicyMode } from "../types/settings.js";
import type { InnoSettings, SmartInputSettings, SmartCompactSettingsPatch, UpsertProviderRequest, ChannelsSettingsPayload } from "../types/settings.js";

const UI_SCALE_STORAGE_KEY = "inno-ui-scale";

export function applyUiScale(scale: UiScale | undefined): void {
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
	}
} catch {
	// Ignore storage read failures.
}

interface SettingsStoreEvents {
	change: void;
}

class SettingsStoreImpl extends EventEmitter<SettingsStoreEvents> {
	settings: InnoSettings | null = null;
	isLoading = false;
	isSavingModel = false;
	isSavingThinkingLevel = false;
	isSavingProvider = false;
	isSavingChannels = false;
	isSavingMemory = false;
	isSavingOcr = false;
	isSavingTavily = false;
	isSavingContentHub = false;
	isSavingPermissionMode = false;
	isSavingComputerUse = false;
	isSavingCodemode = false;
	isSavingSmartCompact = false;
	isSavingSmartInput = false;
	isSavingMcp = false;
	isSavingCloseBehavior = false;
	isSavingNarrowWindowPanelMode = false;
	isSavingUiScale = false;
	isSavingTaskProcessDisplay = false;
	isSavingInteractionBehavior = false;
	isSavingMaxConcurrentSessions = false;
	isSavingMarkdown = false;
	isSavingUpdatePrefs = false;
	error: string | null = null;

	async load(): Promise<void> {
		this.isLoading = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await getSettings();
			applyUiScale(this.settings?.ui?.uiScale);
			useHomeShortcutsStore.getState().hydrate(this.settings?.ui?.homeShortcuts);
			workspaceStore.hydrateRecentFiles(this.settings?.ui?.recentFiles);
			hydrateSidebarState(this.settings?.ui?.sidebarState);
		} catch (err) {
			this.settings = null;
			this.error = err instanceof Error ? err.message : "Failed to load settings";
		} finally {
			this.isLoading = false;
			this.emit("change", undefined);
		}
	}

	async switchModel(provider: string, model: string): Promise<void> {
		this.isSavingModel = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			const timeout = new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error("Switch model timed out")), 10_000),
			);
			const next = await Promise.race([switchBackendModel(provider, model), timeout]);
			// Wait for the fresh settings snapshot before committing defaultModel so
			// defaultModel and activeThinkingLevel update atomically in one render
			// (otherwise the slider sees the new model paired with the old level and
			// snaps to index 0 before sliding back).
			await this.load();
			if (!this.settings && next) {
				this.emit("change", undefined);
			}
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to switch model";
			this.emit("change", undefined);
		} finally {
			this.isSavingModel = false;
			this.emit("change", undefined);
		}
	}

	/** Set the thinking level a model's conversation turns use; null clears it back to the model's default. */
	async setThinkingLevel(provider: string, model: string, level: InnoThinkingLevel | null): Promise<void> {
		this.isSavingThinkingLevel = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			await setModelThinkingLevel(provider, model, level);
			await this.load();
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to set thinking level";
			this.emit("change", undefined);
		} finally {
			this.isSavingThinkingLevel = false;
			this.emit("change", undefined);
		}
	}

	async saveProvider(payload: UpsertProviderRequest): Promise<void> {
		this.isSavingProvider = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await upsertProvider(payload);
			await this.load();
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save provider";
			this.emit("change", undefined);
			// Propagate so callers (AddProviderWizard / ModelEditForm) keep the form open on failure.
			throw err;
		} finally {
			this.isSavingProvider = false;
			this.emit("change", undefined);
		}
	}

	async deleteProvider(providerId: string): Promise<void> {
		this.isSavingProvider = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await deleteProviderApi(providerId);
			await this.load();
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to delete provider";
			this.emit("change", undefined);
		} finally {
			this.isSavingProvider = false;
			this.emit("change", undefined);
		}
	}

	async deleteModel(providerId: string, modelId: string): Promise<void> {
		this.isSavingProvider = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await deleteModelApi(providerId, modelId);
			await this.load();
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to delete model";
			this.emit("change", undefined);
		} finally {
			this.isSavingProvider = false;
			this.emit("change", undefined);
		}
	}

	async saveChannels(payload: ChannelsSettingsPayload): Promise<void> {
		this.isSavingChannels = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveChannelsSettings(payload);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save channels";
			this.emit("change", undefined);
		} finally {
			this.isSavingChannels = false;
			this.emit("change", undefined);
		}
	}

	async saveMemory(patch: MemorySettingsPatch): Promise<void> {
		this.isSavingMemory = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveMemorySettings(patch);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save memory settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingMemory = false;
			this.emit("change", undefined);
		}
	}

	async saveComputerUse(enabled: boolean): Promise<void> {
		this.isSavingComputerUse = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveComputerUseSettings(enabled);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save computer-use setting";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingComputerUse = false;
			this.emit("change", undefined);
		}
	}

	async saveCodemode(enabled: boolean): Promise<void> {
		this.isSavingCodemode = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveCodemodeSettings(enabled);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save codemode setting";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingCodemode = false;
			this.emit("change", undefined);
		}
	}

	async saveSmartCompact(patch: SmartCompactSettingsPatch): Promise<void> {
		this.isSavingSmartCompact = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveSmartCompactSettings(patch);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save Smart Compact settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingSmartCompact = false;
			this.emit("change", undefined);
		}
	}

	async savePermissionMode(mode: PermissionPolicyMode): Promise<void> {
		this.isSavingPermissionMode = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await savePermissionModeApi(mode);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save permission mode";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingPermissionMode = false;
			this.emit("change", undefined);
		}
	}

	async saveSmartInput(payload: SmartInputSettings): Promise<void> {
		this.isSavingSmartInput = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveSmartInputSettings(payload);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save smart input settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingSmartInput = false;
			this.emit("change", undefined);
		}
	}

	async saveMcp(enabled: boolean): Promise<void> {
		this.isSavingMcp = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveMcpSettings(enabled);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save MCP setting";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingMcp = false;
			this.emit("change", undefined);
		}
	}

	async saveCloseBehavior(closeBehavior: WindowCloseBehavior): Promise<void> {
		this.isSavingCloseBehavior = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveCloseBehavior(closeBehavior);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save close behavior";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingCloseBehavior = false;
			this.emit("change", undefined);
		}
	}

	async saveNarrowWindowPanelMode(mode: NarrowWindowPanelMode): Promise<void> {
		this.isSavingNarrowWindowPanelMode = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveNarrowWindowPanelMode(mode);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save narrow window panel mode";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingNarrowWindowPanelMode = false;
			this.emit("change", undefined);
		}
	}

	async saveUiScale(scale: UiScale): Promise<void> {
		this.isSavingUiScale = true;
		this.error = null;
		applyUiScale(scale);
		this.emit("change", undefined);
		try {
			this.settings = await saveUiScale(scale);
			applyUiScale(this.settings?.ui?.uiScale);
		} catch (err) {
			applyUiScale(this.settings?.ui?.uiScale);
			this.error = err instanceof Error ? err.message : "Failed to save UI scale";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingUiScale = false;
			this.emit("change", undefined);
		}
	}

	async saveTaskProcessDisplay(mode: TaskProcessDisplay): Promise<void> {
		this.isSavingTaskProcessDisplay = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveTaskProcessDisplay(mode);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save task process display";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingTaskProcessDisplay = false;
			this.emit("change", undefined);
		}
	}

	async saveInteractionBehavior(behavior: InteractionBehavior): Promise<void> {
		this.isSavingInteractionBehavior = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveInteractionBehavior(behavior);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save interaction behavior";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingInteractionBehavior = false;
			this.emit("change", undefined);
		}
	}

	async saveMaxConcurrentSessions(limit: MaxConcurrentSessions): Promise<void> {
		this.isSavingMaxConcurrentSessions = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveMaxConcurrentSessions(limit);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save max concurrent sessions";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingMaxConcurrentSessions = false;
			this.emit("change", undefined);
		}
	}

	async saveMathSingleDollar(enabled: boolean): Promise<void> {
		this.isSavingMarkdown = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveMarkdownSettings(enabled);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save Markdown settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingMarkdown = false;
			this.emit("change", undefined);
		}
	}

	async saveSkipUpdateCheck(skipUpdateCheck: boolean): Promise<void> {
		this.isSavingUpdatePrefs = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveUpdatePreferences(skipUpdateCheck);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save update preferences";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingUpdatePrefs = false;
			this.emit("change", undefined);
		}
	}

	async saveOcr(payload: OcrSettingsPayload): Promise<void> {
		this.isSavingOcr = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveOcrSettings(payload);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save OCR settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingOcr = false;
			this.emit("change", undefined);
		}
	}

	async saveTavily(apiKey: string): Promise<void> {
		this.isSavingTavily = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveTavilySettings(apiKey);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save Tavily settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingTavily = false;
			this.emit("change", undefined);
		}
	}

	async saveContentHub(payload: ContentHubPayload): Promise<void> {
		this.isSavingContentHub = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			this.settings = await saveContentHubSettings(payload);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to save content hub settings";
			this.emit("change", undefined);
			throw err;
		} finally {
			this.isSavingContentHub = false;
			this.emit("change", undefined);
		}
	}
}

export const settingsStore = new SettingsStoreImpl();
