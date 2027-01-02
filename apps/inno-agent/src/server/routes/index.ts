import type { HttpApp } from "../hono-helpers.js";
import { registerBtwRoutes, type BtwRouteContext } from "./btw.js";
import { registerChannelsRoutes, type ChannelsRouteContext } from "./channels.js";
import { registerChatStreamRoutes } from "./chat-stream.js";
import { registerChatRoutes, type ChatRouteContext } from "./chat.js";
import { registerCheckInsRoutes, type CheckInsRouteContext } from "./checkins.js";
import { registerCommandsRoutes } from "./commands.js";
import { registerFontRoutes } from "./fonts.js";
import { registerJobsRoutes, type JobsRouteContext } from "./jobs.js";
import { registerLearnerRoutes, type LearnerRouteContext } from "./learner.js";
import { registerMcpRoutes, type McpRouteContext } from "./mcp.js";
import { registerPluginsRoutes, type PluginsRouteContext } from "./plugins.js";
import { registerPracticeRoutes, type PracticeRouteContext } from "./practice.js";
import { registerPresetsRoutes, type PresetsRouteContext } from "./presets.js";
import { registerPromptAssistRoutes, type PromptAssistRouteContext } from "./prompt-assist.js";
import { registerSearchRoutes, type SearchRouteContext } from "./search.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";
import { registerSettingsProviderRoutes, type SettingsProvidersDeps } from "./settings-providers.js";
import { registerSettingsUiRoutes, type SettingsUiDeps } from "./settings-ui.js";
import { registerSettingsRoutes, type SettingsRouteContext } from "./settings.js";
import { registerSkillsRoutes, type SkillsRouteContext } from "./skills.js";
import { registerSubagentsRoutes, type SubagentsRouteContext } from "./subagents.js";
import { registerWikiRoutes, type WikiRouteContext } from "./wiki.js";
import { registerWorkspacesRoutes, type WorkspacesRouteContext } from "./workspaces.js";

/**
 * Aggregated contexts for all business API route modules.
 *
 * Reuses each domain module's own context interface verbatim so callers can
 * pass lazy getters for stores initialized during `ensureBootstrapped()`.
 */
export interface RouteContexts {
	fonts?: Parameters<typeof registerFontRoutes>[1];
	presets: PresetsRouteContext;
	mcp: McpRouteContext;
	settingsUi: SettingsUiDeps;
	settingsProviders: SettingsProvidersDeps;
	settings: SettingsRouteContext;
	sessions: SessionsRouteContext;
	workspaces: WorkspacesRouteContext;
	practice: PracticeRouteContext;
	learner: LearnerRouteContext;
	checkIns: CheckInsRouteContext;
	channels: ChannelsRouteContext;
	search: SearchRouteContext;
	jobs: JobsRouteContext;
	plugins: PluginsRouteContext;
	btw: BtwRouteContext;
	promptAssist?: PromptAssistRouteContext;
	chat: ChatRouteContext;
	skills: SkillsRouteContext;
	subagents?: SubagentsRouteContext;
	wiki: WikiRouteContext;
}

/**
 * Single production registration entry point for all `/api/*` business routes.
 * Shared by `server-app.ts` and the route boundary / registration test suites.
 */
export function registerRoutes(app: HttpApp, ctx: RouteContexts): void {
	registerFontRoutes(app, ctx.fonts);
	registerCommandsRoutes(app);
	registerPresetsRoutes(app, ctx.presets);
	registerMcpRoutes(app, ctx.mcp);
	registerSettingsUiRoutes(app, ctx.settingsUi);
	registerSettingsProviderRoutes(app, ctx.settingsProviders);
	registerSettingsRoutes(app, ctx.settings);
	registerSessionsRoutes(app, ctx.sessions);
	registerWorkspacesRoutes(app, ctx.workspaces);
	registerPracticeRoutes(app, ctx.practice);
	registerLearnerRoutes(app, ctx.learner);
	registerCheckInsRoutes(app, ctx.checkIns);
	registerChannelsRoutes(app, ctx.channels);
	registerSearchRoutes(app, ctx.search);
	registerJobsRoutes(app, ctx.jobs);
	registerPluginsRoutes(app, ctx.plugins);
	registerBtwRoutes(app, ctx.btw);
	registerPromptAssistRoutes(app, ctx.promptAssist ?? {
		configStore: ctx.settings.configStore,
		paths: ctx.settings.paths,
		sessionFileFromId: ctx.btw.sessionFileFromId,
		parseSessionFile: ctx.btw.parseSessionFile,
		parseSessionFileAsync: ctx.btw.parseSessionFileAsync,
	});
	registerChatRoutes(app, ctx.chat);
	registerChatStreamRoutes(app, ctx.chat);
	registerSkillsRoutes(app, ctx.skills);
	if (ctx.subagents) registerSubagentsRoutes(app, ctx.subagents);
	registerWikiRoutes(app, ctx.wiki);
}
