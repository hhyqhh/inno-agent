import { EventEmitter } from "./event-emitter.js";
import {
	cancelOfficeEngineInstall,
	checkOfficeEngine,
	getPluginsOverview,
	startOfficeEngineInstall,
	subscribeOfficeEngineInstall,
	uninstallManagedOfficeEngine,
	updatePlugin,
} from "../api/plugins.js";
import type {
	LibreOfficeInstallProgress,
	OfficeEngineInspection,
	PluginDescriptor,
	PluginId,
	UpdatePluginPayload,
} from "../types/plugins.js";
import { settingsStore } from "./settings-store.js";

interface PluginsStoreEvents {
	change: void;
}

function isInstallRunning(progress: LibreOfficeInstallProgress | null): boolean {
	if (!progress) return false;
	return progress.stage === "downloading"
		|| progress.stage === "extracting"
		|| progress.stage === "configuring"
		|| progress.stage === "verifying";
}

class PluginsStoreImpl extends EventEmitter<PluginsStoreEvents> {
	plugins: PluginDescriptor[] = [];
	platform = "";
	isLoading = false;
	hasLoaded = false;
	error = "";
	savingIds = new Set<PluginId>();
	isCheckingOffice = false;
	officeInstallProgress: LibreOfficeInstallProgress | null = null;
	pendingFocusPluginId: PluginId | null = null;
	pendingAutoInstallOffice = false;
	private unsubscribeInstall: (() => void) | null = null;

	/**
	 * Queue navigation into the Plugins page focused on `office-engine` and
	 * automatically kick off the managed LibreOffice install when needed.
	 */
	requestOfficeEngineInstall(): void {
		this.pendingFocusPluginId = "office-engine";
		this.pendingAutoInstallOffice = true;
		this.emit("change", undefined);
	}

	consumePendingNavigation(): { focusPluginId: PluginId | null; autoInstallOffice: boolean } {
		const result = {
			focusPluginId: this.pendingFocusPluginId,
			autoInstallOffice: this.pendingAutoInstallOffice,
		};
		if (result.focusPluginId !== null || result.autoInstallOffice) {
			this.pendingFocusPluginId = null;
			this.pendingAutoInstallOffice = false;
		}
		return result;
	}

	isOfficeAvailable(): boolean {
		const officePlugin = (this.plugins ?? []).find((p) => p.id === "office-engine");
		return officePlugin?.config?.officeEngine?.status === "available";
	}

	private attachInstallStream(): void {
		if (this.unsubscribeInstall) return;
		this.unsubscribeInstall = subscribeOfficeEngineInstall({
			onProgress: (progress) => {
				this.officeInstallProgress = progress;
				this.emit("change", undefined);
			},
			onComplete: ({ progress, overview }) => {
				this.unsubscribeInstall = null;
				this.officeInstallProgress = progress;
				if (overview) {
					this.plugins = overview.plugins;
					this.platform = overview.platform;
				}
				if (progress.stage === "done") {
					void settingsStore.load();
				}
				this.emit("change", undefined);
			},
			onError: () => {
				this.unsubscribeInstall = null;
				this.emit("change", undefined);
			},
		});
	}

	async load(force = false): Promise<void> {
		if (this.isLoading) return;
		if (this.hasLoaded && !force) return;
		this.isLoading = true;
		this.error = "";
		this.emit("change", undefined);
		try {
			const data = await getPluginsOverview();
			this.plugins = Array.isArray(data?.plugins) ? data.plugins : [];
			this.platform = data?.platform ?? "";
			this.hasLoaded = true;
			const officePlugin = this.plugins.find((p) => p.id === "office-engine");
			const remoteProgress = officePlugin?.config?.officeInstallProgress ?? null;
			if (remoteProgress && remoteProgress.stage !== "idle") {
				this.officeInstallProgress = remoteProgress;
				if (isInstallRunning(remoteProgress)) {
					this.attachInstallStream();
				}
			}
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to load plugins";
		} finally {
			this.isLoading = false;
			this.emit("change", undefined);
		}
	}

	async startOfficeInstall(): Promise<void> {
		this.error = "";
		const { progress } = await startOfficeEngineInstall();
		this.officeInstallProgress = progress;
		this.emit("change", undefined);
		this.attachInstallStream();
	}

	async cancelOfficeInstall(): Promise<void> {
		const { progress } = await cancelOfficeEngineInstall();
		this.officeInstallProgress = progress;
		this.unsubscribeInstall?.();
		this.unsubscribeInstall = null;
		this.emit("change", undefined);
	}

	async uninstallManagedOffice(): Promise<void> {
		this.savingIds.add("office-engine");
		this.error = "";
		this.emit("change", undefined);
		try {
			const { overview } = await uninstallManagedOfficeEngine();
			this.plugins = overview.plugins;
			this.platform = overview.platform;
			this.officeInstallProgress = null;
			void settingsStore.load();
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to uninstall LibreOffice";
			throw err;
		} finally {
			this.savingIds.delete("office-engine");
			this.emit("change", undefined);
		}
	}

	isOfficeInstalling(): boolean {
		return isInstallRunning(this.officeInstallProgress);
	}

	async update(id: PluginId, payload: UpdatePluginPayload): Promise<PluginDescriptor | undefined> {
		this.savingIds.add(id);
		this.error = "";
		this.emit("change", undefined);
		try {
			const result = await updatePlugin(id, payload);
			this.plugins = result.overview.plugins;
			this.platform = result.overview.platform;
			this.hasLoaded = true;
			// Keep settingsStore in sync so WorkspaceBrowser (office editors) and
			// Settings -> Lab reflect plugin changes immediately without reload.
			void settingsStore.load();
			return result.plugin;
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to update plugin";
			throw err;
		} finally {
			this.savingIds.delete(id);
			this.emit("change", undefined);
		}
	}

	async checkOffice(path?: string): Promise<OfficeEngineInspection> {
		this.isCheckingOffice = true;
		this.error = "";
		this.emit("change", undefined);
		try {
			const { inspection } = await checkOfficeEngine(path);
			if (!path) {
				this.plugins = this.plugins.map((plugin) =>
					plugin.id === "office-engine"
						? { ...plugin, config: { ...plugin.config, officeEngine: inspection } }
						: plugin,
				);
			}
			return inspection;
		} finally {
			this.isCheckingOffice = false;
			this.emit("change", undefined);
		}
	}

	isSaving(id: PluginId): boolean {
		return this.savingIds.has(id);
	}
}

export const pluginsStore = new PluginsStoreImpl();
