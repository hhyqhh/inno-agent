import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { getAgentExecutor } from "../../agent/executor.js";
import {
	normalizeHomeShortcuts,
	normalizeRecentFiles,
	normalizeSidebarState,
	normalizeUiConfig,
	resolveMaxWorkersLimit,
	type InnoConfig,
	type MaxConcurrentSessions,
} from "../../config.js";
import type { ConfigStore } from "../config-store.js";
import { json, readBody } from "../http-helpers.js";
import { checkLatestVersion } from "../version-check.js";

export interface SettingsUiDeps {
	configStore: ConfigStore;
	buildSafeSettings: (config: InnoConfig) => Promise<unknown>;
}

/**
 * UI preference & version-check sub-routes under /api/settings/* and /api/version/*.
 */
export async function handleSettingsUiRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	deps: SettingsUiDeps,
): Promise<boolean> {
	const { configStore, buildSafeSettings } = deps;

	// PUT /api/settings/theme — persist UI theme preference
	if (method === "PUT" && url === "/api/settings/theme") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const theme = typeof body.theme === "string" ? body.theme.trim() : "";
		// Legacy values (warm/ocean/innospark) stay accepted so older clients do
		// not break; the web UI normalizes them to "light" on read.
		const ALLOWED_THEMES = ["light", "dark", "system", "warm", "ocean", "innospark"];
		if (!ALLOWED_THEMES.includes(theme)) {
			json(res, 400, { error: `Invalid theme. Allowed: ${ALLOWED_THEMES.join(", ")}` });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), theme },
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/close-behavior — persist the cross-platform window-close preference
	if (method === "PUT" && url === "/api/settings/close-behavior") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const closeBehavior = body.closeBehavior;
		if (closeBehavior !== "ask" && closeBehavior !== "hide" && closeBehavior !== "quit") {
			json(res, 400, { error: "closeBehavior must be one of ask, hide, quit" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), closeBehavior },
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/narrow-window-panel-mode — persist desktop narrow-window panel opening behavior
	if (method === "PUT" && url === "/api/settings/narrow-window-panel-mode") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const mode = body.narrowWindowPanelMode;
		if (mode !== "expand" && mode !== "direct") {
			json(res, 400, { error: "narrowWindowPanelMode must be one of expand, direct" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), narrowWindowPanelMode: mode }),
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/ui-scale — persist UI typography scale preference
	if (method === "PUT" && url === "/api/settings/ui-scale") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const uiScale = body.uiScale;
		if (uiScale !== "comfortable" && uiScale !== "compact") {
			json(res, 400, { error: "uiScale must be one of comfortable, compact" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), uiScale }),
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/task-process-display — persist chat task process timeline expansion preference
	if (method === "PUT" && url === "/api/settings/task-process-display") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const taskProcessDisplay = body.taskProcessDisplay;
		if (taskProcessDisplay !== "summary" && taskProcessDisplay !== "expanded") {
			json(res, 400, { error: "taskProcessDisplay must be one of summary, expanded" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), taskProcessDisplay }),
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/interaction-behavior — persist mid-turn composer submission behavior
	if (method === "PUT" && url === "/api/settings/interaction-behavior") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const interactionBehavior = body.interactionBehavior;
		if (interactionBehavior !== "queue" && interactionBehavior !== "steer") {
			json(res, 400, { error: "interactionBehavior must be one of queue, steer" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), interactionBehavior }),
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/markdown — persist user-facing Markdown parsing preferences
	if (method === "PUT" && url === "/api/settings/markdown") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.mathSingleDollar !== "boolean") {
			json(res, 400, { error: "mathSingleDollar must be a boolean" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), mathSingleDollar: body.mathSingleDollar as boolean },
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/update-preferences — persist developer skip-update-check preference
	if (method === "PUT" && url === "/api/settings/update-preferences") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.skipUpdateCheck !== "boolean") {
			json(res, 400, { error: "skipUpdateCheck must be a boolean" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), skipUpdateCheck: body.skipUpdateCheck as boolean }),
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// GET /api/version/check — lightweight version check against GitHub Releases (respects developer skip flag)
	if (method === "GET" && (url === "/api/version/check" || url.startsWith("/api/version/check?"))) {
		const skipUpdateCheck = normalizeUiConfig(configStore.get().ui).skipUpdateCheck === true;
		const result = await checkLatestVersion({ skipUpdateCheck });
		json(res, 200, result);
		return true;
	}

	// PUT /api/settings/home-shortcuts — persist pinned home shortcut cards across Electron/web restarts
	if (method === "PUT" && url === "/api/settings/home-shortcuts") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (!Array.isArray(body.cards)) {
			json(res, 400, { error: "cards must be an array" });
			return true;
		}
		const cards = normalizeHomeShortcuts(body.cards);
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), homeShortcuts: cards },
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/recent-files — persist workspace start-page recent file history
	if (method === "PUT" && url === "/api/settings/recent-files") {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (!Array.isArray(body.recentFiles)) {
			json(res, 400, { error: "recentFiles must be an array" });
			return true;
		}
		const recentFiles = normalizeRecentFiles(body.recentFiles);
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), recentFiles },
		}));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/sidebar-state — persist session sidebar expand/collapse state
	if (method === "PUT" && url === "/api/settings/sidebar-state") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const patch = normalizeSidebarState(body);
		if (!patch) {
			json(res, 400, { error: "sidebarState patch must include collapsedGroups or collapsedSections" });
			return true;
		}
		const updatedConfig = await configStore.mutate((current) => {
			const currentUi = normalizeUiConfig(current.ui);
			return {
				...current,
				ui: {
					...currentUi,
					sidebarState: { ...currentUi.sidebarState, ...patch },
				},
			};
		});
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	// PUT /api/settings/max-concurrent-sessions — persist and hot-apply max concurrent chat sessions
	if (method === "PUT" && url === "/api/settings/max-concurrent-sessions") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const value = body.maxConcurrentSessions;
		if (value !== 1 && value !== 3 && value !== 5 && value !== "unlimited") {
			json(res, 400, { error: "maxConcurrentSessions must be one of 1, 3, 5, unlimited" });
			return true;
		}
		const maxConcurrentSessions = value as MaxConcurrentSessions;
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			maxConcurrentSessions,
		}));
		getAgentExecutor().setMaxWorkers?.(resolveMaxWorkersLimit(maxConcurrentSessions));
		json(res, 200, await buildSafeSettings(updatedConfig));
		return true;
	}

	return false;
}
