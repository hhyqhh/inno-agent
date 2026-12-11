import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import {
	deleteManagedServer,
	getMcpOverview,
	setManagedServerDisabled,
	upsertManagedServer,
	type McpServerEntry,
} from "../../mcp/mcp-config-store.js";
import type { RuntimePaths } from "../../runtime.js";
import type { ConfigStore } from "../config-store.js";
import { json, matchRoute, readBody } from "../http-helpers.js";

export interface McpRouteContext {
	paths: RuntimePaths;
	configStore: ConfigStore;
	scheduleSkillsReload: () => void;
}

/**
 * /api/mcp* route domain (managed file: <configDir>/mcp-adapter.json).
 */
export async function handleMcpRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: McpRouteContext,
): Promise<boolean> {
	const { paths, configStore } = ctx;

	if (method === "GET" && url === "/api/mcp") {
		json(res, 200, await getMcpOverview(configStore.get(), paths));
		return true;
	}

	const mcpServerPutMatch = matchRoute("PUT", method, url, "/api/mcp/servers/:name");
	if (mcpServerPutMatch) {
		const name = mcpServerPutMatch.name;
		const body = (await readBody(req)) as McpServerEntry;
		try {
			await upsertManagedServer(paths, name, body);
		} catch (err) {
			json(res, 400, { error: err instanceof Error ? err.message : "Invalid server definition" });
			return true;
		}
		// Best-effort hot apply; if the runtime doesn't pick it up the UI
		// tells the user to restart (same fire-and-forget pattern as skills).
		ctx.scheduleSkillsReload();
		json(res, 200, await getMcpOverview(configStore.get(), paths));
		return true;
	}

	const mcpServerPatchMatch = matchRoute("PATCH", method, url, "/api/mcp/servers/:name");
	if (mcpServerPatchMatch) {
		const body = (await readBody(req)) as Record<string, unknown>;
		if (typeof body.disabled !== "boolean") {
			json(res, 400, { error: "disabled must be a boolean" });
			return true;
		}
		if (!await setManagedServerDisabled(paths, mcpServerPatchMatch.name, body.disabled)) {
			json(res, 404, { error: "Server not found in managed config (it may come from an external config file)" });
			return true;
		}
		ctx.scheduleSkillsReload();
		json(res, 200, await getMcpOverview(configStore.get(), paths));
		return true;
	}

	const mcpServerDeleteMatch = matchRoute("DELETE", method, url, "/api/mcp/servers/:name");
	if (mcpServerDeleteMatch) {
		if (!await deleteManagedServer(paths, mcpServerDeleteMatch.name)) {
			json(res, 404, { error: "Server not found in managed config (it may come from an external config file)" });
			return true;
		}
		ctx.scheduleSkillsReload();
		json(res, 200, await getMcpOverview(configStore.get(), paths));
		return true;
	}

	return false;
}
