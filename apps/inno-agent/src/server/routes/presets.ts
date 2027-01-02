import { logger } from "../../logger.js";
import { listPresets } from "../../presets/preset-store.js";
import type { PresetMeta } from "../../presets/preset-store.js";
import type { RuntimePaths } from "../../runtime.js";
import { honoJson, type HttpApp } from "../hono-helpers.js";

export interface PresetsRouteContext {
	paths: RuntimePaths;
	listPresetLibrary: (forceRefresh?: boolean) => Promise<PresetMeta[]>;
}

export function registerPresetsRoutes(app: HttpApp, ctx: PresetsRouteContext) {
	const { paths, listPresetLibrary } = ctx;
	app.get("/api/presets", async (c) => honoJson(c, 200, await listPresets(paths)));

	app.get("/api/preset-library", async (c) => {
		const forceRefresh = c.req.query("refresh") === "1";
		try {
			return honoJson(c, 200, await listPresetLibrary(forceRefresh));
		} catch (err) {
			// Explicit refresh errors let the UI retain its previous snapshot.
			logger.warn({ err, forceRefresh }, "failed to list preset library");
			if (forceRefresh) {
				return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to refresh preset library" });
			}
			return honoJson(c, 200, await listPresets(paths));
		}
	});
}
