import { listSlashCommands } from "../../agent/pi-runner.js";
import { honoJson, requireAgent, type HttpApp } from "../hono-helpers.js";

/**
 * /api/commands route domain. Exposes the slash commands the agent session
 * can dispatch or expand (extension commands, prompt templates, skills) so
 * the web composer can offer Codex-style autocomplete. PI's builtin TUI
 * commands are not listed — the web UI surfaces those as app-level actions.
 */
export function registerCommandsRoutes(app: HttpApp) {
	app.get("/api/commands", requireAgent, (c) => honoJson(c, 200, { commands: listSlashCommands() }));
}
