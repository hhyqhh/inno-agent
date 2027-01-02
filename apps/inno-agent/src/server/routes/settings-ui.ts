import { getAgentExecutor } from "../../agent/executor.js";
import {
	normalizeHomeQuickSkillList,
	normalizeHomeQuickSkills,
	normalizeHomeShortcuts,
	normalizeRecentFiles,
	normalizeSidebarState,
	normalizeUiConfig,
	resolveMaxWorkersLimit,
	type InnoConfig,
	type MaxConcurrentSessions,
} from "../../config.js";
import type { ConfigStore } from "../config-store.js";
import { honoJson, parseHonoValidatedBody, type HttpApp } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import { checkLatestVersion } from "../version-check.js";

export interface SettingsUiDeps {
	configStore: ConfigStore;
	buildSafeSettings: (config: InnoConfig) => Promise<unknown>;
}

export function registerSettingsUiRoutes(app: HttpApp, deps: SettingsUiDeps) {
	const { configStore, buildSafeSettings } = deps;

	// PUT /api/settings/theme — persist UI theme preference
	app.put("/api/settings/theme", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const theme = typeof body.theme === "string" ? body.theme.trim() : "";
		// Legacy values (warm/ocean/innospark) stay accepted so older clients do
		// not break; the web UI normalizes them to "light" on read.
		const ALLOWED_THEMES = ["light", "dark", "system", "warm", "ocean", "innospark"];
		if (!ALLOWED_THEMES.includes(theme)) {
			return honoJson(c, 400, { error: `Invalid theme. Allowed: ${ALLOWED_THEMES.join(", ")}` });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), theme },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/close-behavior — persist the cross-platform window-close preference
	app.put("/api/settings/close-behavior", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const closeBehavior = body.closeBehavior;
		if (closeBehavior !== "ask" && closeBehavior !== "hide" && closeBehavior !== "quit") {
			return honoJson(c, 400, { error: "closeBehavior must be one of ask, hide, quit" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), closeBehavior },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/narrow-window-panel-mode — persist desktop narrow-window panel opening behavior
	app.put("/api/settings/narrow-window-panel-mode", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const mode = body.narrowWindowPanelMode;
		if (mode !== "expand" && mode !== "direct") {
			return honoJson(c, 400, { error: "narrowWindowPanelMode must be one of expand, direct" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), narrowWindowPanelMode: mode }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/window-bounds-preference — persist desktop main-window bounds restore toggle
	app.put("/api/settings/window-bounds-preference", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.rememberWindowBounds !== "boolean") {
			return honoJson(c, 400, { error: "rememberWindowBounds must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), rememberWindowBounds: body.rememberWindowBounds as boolean }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/ui-scale — persist UI typography scale preference
	app.put("/api/settings/ui-scale", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const uiScale = body.uiScale;
		if (uiScale !== "comfortable" && uiScale !== "compact") {
			return honoJson(c, 400, { error: "uiScale must be one of comfortable, compact" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), uiScale }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/reduce-motion — persist three-state motion preference (system | on | off)
	app.put("/api/settings/reduce-motion", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const reduceMotion = body.reduceMotion;
		if (reduceMotion !== "system" && reduceMotion !== "on" && reduceMotion !== "off") {
			return honoJson(c, 400, { error: "reduceMotion must be one of system, on, off" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), reduceMotion }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/task-process-display — persist chat task process timeline expansion preference
	app.put("/api/settings/task-process-display", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const taskProcessDisplay = body.taskProcessDisplay;
		if (taskProcessDisplay !== "summary" && taskProcessDisplay !== "expanded" && taskProcessDisplay !== "collapsed") {
			return honoJson(c, 400, { error: "taskProcessDisplay must be one of summary, expanded, collapsed" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), taskProcessDisplay }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/interaction-behavior — persist mid-turn composer submission behavior
	app.put("/api/settings/interaction-behavior", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const interactionBehavior = body.interactionBehavior;
		if (interactionBehavior !== "queue" && interactionBehavior !== "steer") {
			return honoJson(c, 400, { error: "interactionBehavior must be one of queue, steer" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), interactionBehavior }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/send-key-behavior — persist composer send shortcut preference
	app.put("/api/settings/send-key-behavior", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const sendKeyBehavior = body.sendKeyBehavior;
		if (sendKeyBehavior !== "enter" && sendKeyBehavior !== "mod-enter") {
			return honoJson(c, 400, { error: "sendKeyBehavior must be one of enter, mod-enter" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), sendKeyBehavior }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/markdown — persist user-facing Markdown parsing preferences
	app.put("/api/settings/markdown", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.mathSingleDollar !== "boolean") {
			return honoJson(c, 400, { error: "mathSingleDollar must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), mathSingleDollar: body.mathSingleDollar as boolean },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/update-preferences — persist developer skip-update-check preference
	app.put("/api/settings/update-preferences", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (typeof body.skipUpdateCheck !== "boolean") {
			return honoJson(c, 400, { error: "skipUpdateCheck must be a boolean" });
		}
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: normalizeUiConfig({ ...normalizeUiConfig(current.ui), skipUpdateCheck: body.skipUpdateCheck as boolean }),
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// GET /api/version/check — lightweight version check against GitHub Releases (respects developer skip flag)
	app.get("/api/version/check", async (c) => {
		const skipUpdateCheck = normalizeUiConfig(configStore.get().ui).skipUpdateCheck === true;
		const result = await checkLatestVersion({ skipUpdateCheck });
		return honoJson(c, 200, result);
	});

	// PUT /api/settings/home-shortcuts — persist pinned home shortcut cards across Electron/web restarts
	app.put("/api/settings/home-shortcuts", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (!Array.isArray(body.cards)) {
			return honoJson(c, 400, { error: "cards must be an array" });
		}
		const cards = normalizeHomeShortcuts(body.cards);
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), homeShortcuts: cards },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/home-quick-skills — persist per-workspace pinned welcome quick skills (or null to restore auto)
	app.put("/api/settings/home-quick-skills", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if ("workspaceKey" in body) {
			const workspaceKey = typeof body.workspaceKey === "string" ? body.workspaceKey.trim() : "";
			if (!workspaceKey || workspaceKey === "__proto__" || workspaceKey === "constructor" || workspaceKey === "prototype") {
				return honoJson(c, 400, { error: "workspaceKey must be a non-empty string" });
			}
			if (body.skills !== null && !Array.isArray(body.skills)) {
				return honoJson(c, 400, { error: "skills must be a string array or null" });
			}
			const nextSkills = body.skills === null ? null : normalizeHomeQuickSkillList(body.skills);
			const updatedConfig = await configStore.mutate((current) => {
				const currentUi = normalizeUiConfig(current.ui);
				const nextMap = { ...(currentUi.homeQuickSkills ?? {}) };
				if (nextSkills === null) {
					delete nextMap[workspaceKey];
				} else {
					nextMap[workspaceKey] = nextSkills;
				}
				const normalizedMap = normalizeHomeQuickSkills(nextMap);
				const { homeQuickSkills: _removed, ...restUi } = currentUi;
				return {
					...current,
					ui: normalizedMap ? { ...restUi, homeQuickSkills: normalizedMap } : restUi,
				};
			});
			return honoJson(c, 200, await buildSafeSettings(updatedConfig));
		}
		if (body.homeQuickSkills && typeof body.homeQuickSkills === "object" && !Array.isArray(body.homeQuickSkills)) {
			const normalizedMap = normalizeHomeQuickSkills(body.homeQuickSkills);
			const updatedConfig = await configStore.mutate((current) => {
				const currentUi = normalizeUiConfig(current.ui);
				const { homeQuickSkills: _removed, ...restUi } = currentUi;
				return {
					...current,
					ui: normalizedMap ? { ...restUi, homeQuickSkills: normalizedMap } : restUi,
				};
			});
			return honoJson(c, 200, await buildSafeSettings(updatedConfig));
		}
		return honoJson(c, 400, { error: "Provide workspaceKey + skills (array or null), or homeQuickSkills map" });
	});

	// PUT /api/settings/recent-files — persist workspace start-page recent file history
	app.put("/api/settings/recent-files", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		if (!Array.isArray(body.recentFiles)) {
			return honoJson(c, 400, { error: "recentFiles must be an array" });
		}
		const recentFiles = normalizeRecentFiles(body.recentFiles);
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			ui: { ...normalizeUiConfig(current.ui), recentFiles },
		}));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/sidebar-state — persist session sidebar expand/collapse state
	app.put("/api/settings/sidebar-state", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const patch = normalizeSidebarState(body);
		if (!patch) {
			return honoJson(c, 400, { error: "sidebarState patch must include collapsedGroups or collapsedSections" });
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
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});

	// PUT /api/settings/max-concurrent-sessions — persist and hot-apply max concurrent chat sessions
	app.put("/api/settings/max-concurrent-sessions", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const value = body.maxConcurrentSessions;
		if (value !== 1 && value !== 3 && value !== 5 && value !== "unlimited") {
			return honoJson(c, 400, { error: "maxConcurrentSessions must be one of 1, 3, 5, unlimited" });
		}
		const maxConcurrentSessions = value as MaxConcurrentSessions;
		const updatedConfig = await configStore.mutate((current) => ({
			...current,
			maxConcurrentSessions,
		}));
		getAgentExecutor().setMaxWorkers?.(resolveMaxWorkersLimit(maxConcurrentSessions));
		return honoJson(c, 200, await buildSafeSettings(updatedConfig));
	});
}
