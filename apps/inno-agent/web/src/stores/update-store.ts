import { create } from "zustand";
import packageJson from "../../package.json";
import { checkAppVersion } from "../api/settings.js";
import { getDesktopBridge } from "../platform/desktop-bridge.js";
import type { AppUpdateState } from "../types/settings.js";
import { useSettingsStore } from "./settings-store.js";

export const DEFAULT_RELEASES_URL = "https://github.com/hhyqhh/inno-agent/releases";
export const AUTO_CHECK_DELAY_MS = 10_000;
export const AUTO_CHECK_COOLDOWN_MS = 4 * 60 * 60 * 1000;

export function createInitialUpdateState(): AppUpdateState {
	return {
		status: "idle",
		currentVersion: packageJson.version,
		latestVersion: null,
		releaseUrl: DEFAULT_RELEASES_URL,
		publishedAt: null,
		canAutoInstall: false,
	};
}

export interface CheckForUpdatesOptions {
	silent?: boolean;
	respectCooldown?: boolean;
}

export interface UpdateStoreState {
	state: AppUpdateState;
	lastCheckedAt: number;
	init: () => () => void;
	checkForUpdates: (options?: CheckForUpdatesOptions) => Promise<AppUpdateState>;
	downloadUpdate: () => Promise<AppUpdateState | null>;
	installUpdate: () => Promise<boolean>;
	syncSkipUpdateCheck: (enabled: boolean) => void;
	resetForTests: () => void;
}

let inFlightCheck: Promise<AppUpdateState> | null = null;
let activeInitCleanup: (() => void) | null = null;

/** Single renderer owner for desktop/web update state and delayed silent checks. */
export const useUpdateStore = create<UpdateStoreState>()((set, get) => ({
	state: createInitialUpdateState(),
	lastCheckedAt: 0,

	init(): () => void {
		if (activeInitCleanup) return activeInitCleanup;
		let disposed = false;
		let startupTimer: number | null = null;
		let startupScheduled = false;
		const cleanups: (() => void)[] = [];

		const desktop = getDesktopBridge();
		if (desktop?.getUpdateState) {
			void desktop.getUpdateState().then((initial) => {
				if (!disposed && initial) set({ state: initial });
			}).catch(() => undefined);
		}
		if (desktop?.onUpdateState) {
			cleanups.push(
				desktop.onUpdateState((next) => {
					if (!disposed) set({ state: next });
				}),
			);
		}

		const clearStartupTimer = () => {
			if (startupTimer !== null) {
				globalThis.clearTimeout(startupTimer);
				startupTimer = null;
			}
		};

		const runSilentCheck = () => {
			if (disposed) return;
			const settings = useSettingsStore.getState().settings;
			if (!settings || settings.ui?.skipUpdateCheck === true) return;
			if (typeof navigator !== "undefined" && navigator.onLine === false) return;
			void get().checkForUpdates({ silent: true, respectCooldown: true });
		};

		const scheduleOnceSettingsReady = () => {
			if (disposed || startupScheduled) return;
			const settings = useSettingsStore.getState().settings;
			if (!settings) return;
			startupScheduled = true;
			if (settings.ui?.skipUpdateCheck === true) return;
			startupTimer = globalThis.setTimeout(() => {
				startupTimer = null;
				runSilentCheck();
			}, AUTO_CHECK_DELAY_MS) as unknown as number;
		};

		scheduleOnceSettingsReady();
		cleanups.push(useSettingsStore.subscribe(scheduleOnceSettingsReady));

		if (typeof window !== "undefined" && typeof document !== "undefined") {
			const onResumeCheck = () => {
				if (document.visibilityState !== "visible") return;
				runSilentCheck();
			};
			document.addEventListener("visibilitychange", onResumeCheck);
			window.addEventListener("online", onResumeCheck);
			cleanups.push(() => {
				document.removeEventListener("visibilitychange", onResumeCheck);
				window.removeEventListener("online", onResumeCheck);
			});
		}

		const cleanup = () => {
			disposed = true;
			clearStartupTimer();
			for (const fn of cleanups) fn();
			if (activeInitCleanup === cleanup) activeInitCleanup = null;
		};
		activeInitCleanup = cleanup;
		return cleanup;
	},

	async checkForUpdates(options = {}): Promise<AppUpdateState> {
		const silent = options.silent === true;
		const respectCooldown = options.respectCooldown === true;
		const settings = useSettingsStore.getState().settings;
		const skipUpdateCheck = settings?.ui?.skipUpdateCheck === true;

		if (silent && !settings) return get().state;
		if (skipUpdateCheck) {
			if (silent) return get().state;
			const next: AppUpdateState = {
				...get().state,
				status: "skipped",
				skipped: true,
				publishedAt: null,
				error: null,
			};
			set({ state: next });
			return next;
		}

		const current = get().state;
		if (silent && (current.status === "downloading" || current.status === "downloaded")) {
			return current;
		}
		if (inFlightCheck) return inFlightCheck;
		if (respectCooldown && get().lastCheckedAt > 0 && Date.now() - get().lastCheckedAt < AUTO_CHECK_COOLDOWN_MS) {
			return current;
		}

		const prevState = current;
		if (!silent) {
			set({
				state: {
					...prevState,
					status: "checking",
					publishedAt: null,
					error: null,
				},
			});
		}

		const task = (async (): Promise<AppUpdateState> => {
			try {
				const desktop = getDesktopBridge();
				if (desktop?.checkForUpdates) {
					const next = await desktop.checkForUpdates({
						skipUpdateCheck: false,
						silent,
						respectCooldown,
					});
					if (!next) return get().state;
					if (silent && next.status === "error") return prevState;
					set({ state: next });
					return next;
				}
				const raw = await checkAppVersion();
				const next: AppUpdateState = { ...raw, canAutoInstall: false };
				if (silent && next.status === "error") return prevState;
				set({ state: next });
				return next;
			} catch (err) {
				if (silent) return prevState;
				const next: AppUpdateState = {
					...prevState,
					status: "error",
					publishedAt: null,
					error: err instanceof Error ? err.message : "Network error",
				};
				set({ state: next });
				return next;
			} finally {
				set({ lastCheckedAt: Date.now() });
				inFlightCheck = null;
			}
		})();

		inFlightCheck = task;
		return task;
	},

	async downloadUpdate(): Promise<AppUpdateState | null> {
		const desktop = getDesktopBridge();
		if (!desktop?.downloadUpdate) return null;
		const next = await desktop.downloadUpdate();
		if (next) set({ state: next });
		return next;
	},

	async installUpdate(): Promise<boolean> {
		const desktop = getDesktopBridge();
		if (!desktop?.installUpdate) return false;
		return desktop.installUpdate();
	},

	syncSkipUpdateCheck(enabled: boolean): void {
		const current = get().state;
		if (enabled) {
			set({
				state: {
					...current,
					status: "skipped",
					skipped: true,
					publishedAt: null,
					error: null,
				},
			});
		} else if (current.status === "skipped") {
			set({
				state: {
					...current,
					status: "idle",
					skipped: false,
					error: null,
				},
			});
		}
	},

	resetForTests(): void {
		activeInitCleanup?.();
		inFlightCheck = null;
		set({ state: createInitialUpdateState(), lastCheckedAt: 0 });
	},
}));
