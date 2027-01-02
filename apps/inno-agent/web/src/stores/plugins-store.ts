import { create } from "zustand";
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
import { useSettingsStore } from "./settings-store.js";

function isInstallRunning(progress: LibreOfficeInstallProgress | null): boolean {
	if (!progress) return false;
	return progress.stage === "downloading"
		|| progress.stage === "extracting"
		|| progress.stage === "configuring"
		|| progress.stage === "verifying";
}

export interface PluginsState {
	plugins: PluginDescriptor[];
	platform: string;
	isLoading: boolean;
	hasLoaded: boolean;
	error: string;
	savingIds: ReadonlySet<PluginId>;
	isCheckingOffice: boolean;
	officeInstallProgress: LibreOfficeInstallProgress | null;
	pendingFocusPluginId: PluginId | null;
	pendingAutoInstallOffice: boolean;
	requestOfficeEngineInstall: () => void;
	consumePendingNavigation: () => { focusPluginId: PluginId | null; autoInstallOffice: boolean };
	isOfficeAvailable: () => boolean;
	isOfficeInstalling: () => boolean;
	isSaving: (id: PluginId) => boolean;
	load: (force?: boolean) => Promise<void>;
	startOfficeInstall: () => Promise<void>;
	cancelOfficeInstall: () => Promise<void>;
	uninstallManagedOffice: () => Promise<void>;
	update: (id: PluginId, payload: UpdatePluginPayload) => Promise<PluginDescriptor | undefined>;
	checkOffice: (path?: string) => Promise<OfficeEngineInspection>;
}

let unsubscribeInstall: (() => void) | null = null;

export const usePluginsStore = create<PluginsState>()((set, get) => {
	const attachInstallStream = (): void => {
		if (unsubscribeInstall) return;
		unsubscribeInstall = subscribeOfficeEngineInstall({
			onProgress: (progress) => {
				set({ officeInstallProgress: progress });
			},
			onComplete: ({ progress, overview }) => {
				unsubscribeInstall = null;
				set((state) => ({
					officeInstallProgress: progress,
					plugins: overview ? overview.plugins : state.plugins,
					platform: overview ? overview.platform : state.platform,
				}));
				if (progress.stage === "done") {
					void useSettingsStore.getState().load();
				}
			},
			onError: () => {
				unsubscribeInstall = null;
			},
		});
	};

	const withSaving = (id: PluginId, active: boolean): void => {
		set((state) => {
			const next = new Set(state.savingIds);
			if (active) next.add(id);
			else next.delete(id);
			return { savingIds: next };
		});
	};

	return {
		plugins: [],
		platform: "",
		isLoading: false,
		hasLoaded: false,
		error: "",
		savingIds: new Set<PluginId>(),
		isCheckingOffice: false,
		officeInstallProgress: null,
		pendingFocusPluginId: null,
		pendingAutoInstallOffice: false,

		/**
		 * Queue navigation into the Plugins page focused on `office-engine` and
		 * automatically kick off the managed LibreOffice install when needed.
		 */
		requestOfficeEngineInstall(): void {
			set({ pendingFocusPluginId: "office-engine", pendingAutoInstallOffice: true });
		},

		consumePendingNavigation(): { focusPluginId: PluginId | null; autoInstallOffice: boolean } {
			const { pendingFocusPluginId, pendingAutoInstallOffice } = get();
			const result = {
				focusPluginId: pendingFocusPluginId,
				autoInstallOffice: pendingAutoInstallOffice,
			};
			if (result.focusPluginId !== null || result.autoInstallOffice) {
				set({ pendingFocusPluginId: null, pendingAutoInstallOffice: false });
			}
			return result;
		},

		isOfficeAvailable(): boolean {
			const officePlugin = (get().plugins ?? []).find((p) => p.id === "office-engine");
			return officePlugin?.config?.officeEngine?.status === "available";
		},

		isOfficeInstalling(): boolean {
			return isInstallRunning(get().officeInstallProgress);
		},

		isSaving(id: PluginId): boolean {
			return get().savingIds.has(id);
		},

		async load(force = false): Promise<void> {
			if (get().isLoading) return;
			if (get().hasLoaded && !force) return;
			set({ isLoading: true, error: "" });
			try {
				const data = await getPluginsOverview();
				const plugins = Array.isArray(data?.plugins) ? data.plugins : [];
				const platform = data?.platform ?? "";
				const officePlugin = plugins.find((p) => p.id === "office-engine");
				const remoteProgress = officePlugin?.config?.officeInstallProgress ?? null;
				const hasRemoteProgress = Boolean(remoteProgress && remoteProgress.stage !== "idle");
				set((state) => ({
					plugins,
					platform,
					hasLoaded: true,
					officeInstallProgress: hasRemoteProgress ? remoteProgress : state.officeInstallProgress,
				}));
				if (hasRemoteProgress && isInstallRunning(remoteProgress)) {
					attachInstallStream();
				}
			} catch (err) {
				set({ error: err instanceof Error ? err.message : "Failed to load plugins" });
			} finally {
				set({ isLoading: false });
			}
		},

		async startOfficeInstall(): Promise<void> {
			set({ error: "" });
			const { progress } = await startOfficeEngineInstall();
			set({ officeInstallProgress: progress });
			attachInstallStream();
		},

		async cancelOfficeInstall(): Promise<void> {
			const { progress } = await cancelOfficeEngineInstall();
			unsubscribeInstall?.();
			unsubscribeInstall = null;
			set({ officeInstallProgress: progress });
		},

		async uninstallManagedOffice(): Promise<void> {
			withSaving("office-engine", true);
			set({ error: "" });
			try {
				const { overview } = await uninstallManagedOfficeEngine();
				set({
					plugins: overview.plugins,
					platform: overview.platform,
					officeInstallProgress: null,
				});
				void useSettingsStore.getState().load();
			} catch (err) {
				set({ error: err instanceof Error ? err.message : "Failed to uninstall LibreOffice" });
				throw err;
			} finally {
				withSaving("office-engine", false);
			}
		},

		async update(id: PluginId, payload: UpdatePluginPayload): Promise<PluginDescriptor | undefined> {
			withSaving(id, true);
			set({ error: "" });
			try {
				const result = await updatePlugin(id, payload);
				set({
					plugins: result.overview.plugins,
					platform: result.overview.platform,
					hasLoaded: true,
				});
				// Keep useSettingsStore in sync so WorkspaceBrowser (office editors) and
				// Settings -> Lab reflect plugin changes immediately without reload.
				void useSettingsStore.getState().load();
				return result.plugin;
			} catch (err) {
				set({ error: err instanceof Error ? err.message : "Failed to update plugin" });
				throw err;
			} finally {
				withSaving(id, false);
			}
		},

		async checkOffice(path?: string): Promise<OfficeEngineInspection> {
			set({ isCheckingOffice: true, error: "" });
			try {
				const { inspection } = await checkOfficeEngine(path);
				if (!path) {
					set((state) => ({
						plugins: state.plugins.map((plugin) =>
							plugin.id === "office-engine"
								? { ...plugin, config: { ...plugin.config, officeEngine: inspection } }
								: plugin,
						),
					}));
				}
				return inspection;
			} finally {
				set({ isCheckingOffice: false });
			}
		},
	};
});
