import {
	deleteManagedServer,
	getMcpOverview,
	setManagedServerDisabled,
	upsertManagedServer,
	type McpServerEntry,
} from "../../mcp/mcp-config-store.js";
import type { RuntimePaths } from "../../runtime.js";
import type { ConfigStore } from "../config-store.js";
import { honoJson, parseHonoValidatedBody, type HttpApp } from "../hono-helpers.js";
import { PatchMcpServerSchema, UpdateMcpServerSchema } from "../route-schemas.js";

export interface McpRouteContext {
	paths: RuntimePaths;
	configStore: ConfigStore;
	scheduleSkillsReload: () => void;
}

export function registerMcpRoutes(app: HttpApp, ctx: McpRouteContext) {
	const { paths, configStore } = ctx;

	app.get("/api/mcp", async (c) => {
		return honoJson(c, 200, await getMcpOverview(configStore.get(), paths));
	});

	app.put("/api/mcp/servers/:name", async (c) => {
		const name = c.req.param("name");
		const body = await parseHonoValidatedBody(c, UpdateMcpServerSchema) as McpServerEntry;
		try {
			await upsertManagedServer(paths, name, body);
		} catch (err) {
			return honoJson(c, 400, { error: err instanceof Error ? err.message : "Invalid server definition" });
		}
		// Best-effort hot apply; if the runtime doesn't pick it up the UI
		// tells the user to restart (same fire-and-forget pattern as skills).
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, await getMcpOverview(configStore.get(), paths));
	});

	app.patch("/api/mcp/servers/:name", async (c) => {
		const name = c.req.param("name");
		const body = await parseHonoValidatedBody(c, PatchMcpServerSchema);
		if (typeof body.disabled !== "boolean") {
			return honoJson(c, 400, { error: "disabled must be a boolean" });
		}
		if (!await setManagedServerDisabled(paths, name, body.disabled)) {
			return honoJson(c, 404, { error: "Server not found in managed config (it may come from an external config file)" });
		}
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, await getMcpOverview(configStore.get(), paths));
	});

	app.delete("/api/mcp/servers/:name", async (c) => {
		const name = c.req.param("name");
		if (!await deleteManagedServer(paths, name)) {
			return honoJson(c, 404, { error: "Server not found in managed config (it may come from an external config file)" });
		}
		ctx.scheduleSkillsReload();
		return honoJson(c, 200, await getMcpOverview(configStore.get(), paths));
	});
}
