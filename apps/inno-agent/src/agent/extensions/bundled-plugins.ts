/**
 * Bundled third-party TS-source PI extensions loader.
 *
 * Centralizes loading of `pi-subagents`, `rpiv-ask-user-question`, `rpiv-todo`,
 * `pi-web-access`, `pi-permission-system`, `pi-computer-use`, and
 * `pi-literature-review` via the shared `jiti` plugin loader (`plugin-loader.ts`)
 * so multi-worker startups avoid redundant TS transpilation.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isComputerUseEnabled } from "../../config.js";
import type { ConfigHolder } from "../config-holder.js";
import { loadLiteratureReviewExtension } from "../literature-review-extension.js";
import {
	permissionBridge as defaultPermissionBridge,
	type PermissionAskDetails,
	type PermissionBridge,
} from "../permission-bridge.js";
import { assertManagedPermissionModeAsync, ensurePermissionSystemConfigAsync, INNO_WEB_AUTHORIZER_NAME, resolvePluginFile } from "../permission-system-config.js";
import type { WorkerHostServices } from "../capabilities.js";
import { getSharedPluginLoader, importTsPlugin } from "../plugin-loader.js";
import { syncProvidersForSubagentsAsync } from "../provider-sync.js";
import { questionBridge as defaultQuestionBridge, type QuestionBridge } from "../question-bridge.js";
import { ensureWebAccessConfigAsync } from "../web-access-config.js";
import { SUBAGENT_GUARDED_TOOLS } from "../../shared/subagent-tools.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";

export interface SubagentEventBus {
	on(channel: string, handler: (data: unknown) => void): () => void;
	emit(channel: string, data: unknown): void;
}

export interface BundledPluginsDeps {
	workerHost?: WorkerHostServices;
	questionBridge?: QuestionBridge;
	permissionBridge?: PermissionBridge;
	/** Called after `pi-subagents` registers so host observability bridges can attach to `pi.events`. */
	onSubagentEventBus?: (events: SubagentEventBus) => void;
}

export const INNO_QUESTION_MAX_HEADER_LENGTH = 12;

const INNO_QUESTION_HEADER_DESCRIPTION =
	`Short chip/tag shown on tabs and summaries (max ${INNO_QUESTION_MAX_HEADER_LENGTH} chars — hard limit). Prefer 2-4 Chinese characters (e.g. "文档内容", "练习形式", "复习节奏") or 1-2 short English words (e.g. "Scope", "Format"). Do not write full sentences.`;

/** Clone rpiv-ask-user-question's JSON Schema so we tighten `header` guidance
 *  without mutating the upstream module export or vendored dependencies. */
export function buildInnoQuestionParamsSchema(baseSchema: Record<string, unknown>): Record<string, unknown> {
	const cloned = structuredClone(baseSchema);
	const properties = cloned.properties as Record<string, unknown> | undefined;
	const questions = properties?.questions as Record<string, unknown> | undefined;
	const items = questions?.items as Record<string, unknown> | undefined;
	const itemProperties = items?.properties as Record<string, unknown> | undefined;
	const header = itemProperties?.header as Record<string, unknown> | undefined;
	if (header) {
		header.maxLength = INNO_QUESTION_MAX_HEADER_LENGTH;
		header.description = INNO_QUESTION_HEADER_DESCRIPTION;
	}
	return cloned;
}

async function registerAskUserQuestionTool(pi: ExtensionAPI, qBridge: QuestionBridge): Promise<void> {
	const jiti = await getSharedPluginLoader();
	const rpivEntry = import.meta.resolve("@juicesharp/rpiv-ask-user-question");
	const rpivDir = dirname(fileURLToPath(rpivEntry));

	const [typesModule, envelopeModule, validateModule] = (await Promise.all([
		jiti.import(`${rpivDir}/tool/types.ts`),
		jiti.import(`${rpivDir}/tool/response-envelope.ts`),
		jiti.import(`${rpivDir}/tool/validate-questionnaire.ts`),
	])) as Array<Record<string, unknown>>;

	const QuestionParamsSchema = buildInnoQuestionParamsSchema(
		typesModule.QuestionParamsSchema as Record<string, unknown>,
	);
	const buildQuestionnaireResponse = envelopeModule.buildQuestionnaireResponse as (
		result: unknown,
		params: unknown,
	) => { content: Array<{ type: string; text: string }>; details: unknown };
	const buildToolResult = envelopeModule.buildToolResult as (
		text: string,
		details: unknown,
	) => { content: Array<{ type: string; text: string }>; details: unknown };
	const validateQuestionnaire = validateModule.validateQuestionnaire as (
		params: unknown,
	) => { ok: boolean; error?: string; message?: string };

	let tuiModulesLoaded = false;
	let QuestionnaireSession: unknown;
	let buildItemsForQuestion: unknown;

	async function ensureTuiModules() {
		if (tuiModulesLoaded) return;
		const [sessionModule, askModule] = (await Promise.all([
			jiti.import(`${rpivDir}/state/questionnaire-session.ts`),
			jiti.import(`${rpivDir}/ask-user-question.ts`),
		])) as Array<Record<string, unknown>>;
		QuestionnaireSession = sessionModule.QuestionnaireSession;
		buildItemsForQuestion = askModule.buildItemsForQuestion;
		tuiModulesLoaded = true;
	}

	pi.registerTool({
		name: "ask_user_question",
		label: "Ask User Question",
		description:
			"Ask the user one or more questions with predefined options. Supports single-select, multi-select, free text input, and option previews.",
		parameters: QuestionParamsSchema,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const typed = params as {
				questions: Array<{
					question: string;
					header: string;
					options: Array<{ label: string; description: string; preview?: string }>;
					multiSelect?: boolean;
				}>;
			};

			const validation = validateQuestionnaire(typed);
			if (!validation.ok) {
				return buildToolResult(validation.message ?? "Invalid questionnaire", {
					answers: [],
					cancelled: true,
					error: validation.error,
				});
			}

			if (ctx.hasUI) {
				await ensureTuiModules();
				const buildItems = buildItemsForQuestion as (q: unknown) => unknown[];
				const itemsByTab = typed.questions.map((q) => buildItems(q));
				const ui = ctx.ui as {
					custom: <T>(fn: (tui: unknown, theme: unknown, kb: unknown, done: (r: T) => void) => unknown) => Promise<T>;
				};
				const SessionClass = QuestionnaireSession as new (config: unknown) => { component: unknown };

				const result = await ui.custom((tui: unknown, theme: unknown, _kb: unknown, done: (r: unknown) => void) => {
					const session = new SessionClass({
						tui,
						theme,
						params: typed,
						itemsByTab,
						done,
					});
					return session.component;
				});
				return buildQuestionnaireResponse(result, typed);
			}

			const bridgeResult = await qBridge.ask(typed, _toolCallId);
			return buildQuestionnaireResponse(bridgeResult, typed);
		},
	} as Parameters<typeof pi.registerTool>[0]);
}

async function registerPermissionSystemPlugin(
	pi: ExtensionAPI,
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	pBridge: PermissionBridge,
	managedByHost: boolean,
): Promise<void> {
	if (managedByHost) {
		await assertManagedPermissionModeAsync(paths.configDir, configHolder.current.plugins?.permissionSystem?.mode ?? "default");
	} else {
		await ensurePermissionSystemConfigAsync(paths.configDir, configHolder.current.plugins?.permissionSystem?.mode);
	}
	const permExtensionEntry = resolvePluginFile(import.meta.url, "@gotgenes/pi-permission-system", "src/index.ts");
	const permServiceEntry = resolvePluginFile(import.meta.url, "@gotgenes/pi-permission-system", "src/service.ts");
	const [mod, serviceMod] = await Promise.all([
		importTsPlugin<unknown>(permExtensionEntry, { default: true }),
		importTsPlugin<Record<string, unknown>>(permServiceEntry),
	]);
	if (typeof mod === "function") {
		(mod as (pi: ExtensionAPI) => void)(pi);
	}
	const getPermissionsService = serviceMod.getPermissionsService as
		| ((sessionId: string | null) =>
				| {
						registerAuthorizer: (
							name: string,
							authorize: (details: PermissionAskDetails) => Promise<{ kind: string; reason?: string }>,
						) => () => void;
						registerToolAccessExtractor?: (
							toolName: string,
							extractor: (input: Record<string, unknown>) => string | undefined,
						) => () => void;
				  }
				| undefined)
		| undefined;
	if (typeof getPermissionsService !== "function") {
		throw new Error("getPermissionsService export not found");
	}
	const CUSTOM_TOOL_PATH_EXTRACTORS: ReadonlyArray<[string, (input: Record<string, unknown>) => string | undefined]> = [
		["parse_document", (input) => (typeof input.filePath === "string" ? input.filePath : undefined)],
		["ocr_image", (input) => (typeof input.filePath === "string" ? input.filePath : undefined)],
		["l2_archive", (input) => (typeof input.filePath === "string" ? input.filePath : undefined)],
		["send_file_to_channel", (input) => (typeof input.filePath === "string" ? input.filePath : undefined)],
		["office_edit_document", (input) => (typeof input.saveAs === "string" ? input.saveAs : undefined)],
	];
	const WIRED_SESSIONS_MAX = 256;
	const wiredSessions = new Set<string | null>();
	pi.events.on("permissions:ready", (data: unknown) => {
		try {
			const sessionId = (data as { sessionId?: string | null } | null)?.sessionId ?? null;
			if (wiredSessions.has(sessionId)) return;
			const service = getPermissionsService(sessionId);
			if (!service) return;
			service.registerAuthorizer(INNO_WEB_AUTHORIZER_NAME, (details: PermissionAskDetails) => {
				if (configHolder.current.plugins?.permissionSystem?.mode === "yolo") {
					return Promise.resolve({ kind: "allow" });
				}
				return pBridge.authorize(details);
			});
			if (typeof service.registerToolAccessExtractor === "function") {
				for (const [toolName, extractor] of CUSTOM_TOOL_PATH_EXTRACTORS) {
					try {
						service.registerToolAccessExtractor(toolName, extractor);
					} catch (extractorErr) {
						logger.debug({ err: extractorErr, toolName }, "skipped duplicate permission path extractor registration");
					}
				}
			}
			if (wiredSessions.size >= WIRED_SESSIONS_MAX) {
				const oldest = wiredSessions.values().next().value;
				if (oldest !== undefined) wiredSessions.delete(oldest);
			}
			wiredSessions.add(sessionId);
		} catch (err) {
			logger.warn({ err }, "Failed to register inno-web permission authorizer");
		}
	});
	pi.events.on("permissions:decision", (data: unknown) => {
		logger.child({ module: "observability" }).debug({ permissionDecision: data }, "permission decision");
	});
}

const PERMISSION_FAIL_CLOSED_TOOLS = new Set([
	"bash",
	...SUBAGENT_GUARDED_TOOLS,
	"act_ui",
	"launch_browser",
	"navigate_browser",
	"evaluate_browser",
	"skill_generator_save",
	"create_practice_lab",
	"office_create_document",
	"office_edit_document",
	"office_render_document",
	"send_file_to_channel",
	"create_scheduled_job",
	"web_fetch",
	"write",
	"edit",
]);

/** Install a fail-closed fallback tool guard when pi-permission-system fails to load. */
export function installPermissionFailClosedGuard(pi: ExtensionAPI): void {
	pi.on("tool_call", async (event) => {
		if (!PERMISSION_FAIL_CLOSED_TOOLS.has(event.toolName) && !event.toolName.startsWith("mcp__")) return undefined;
		return {
			block: true,
			reason: "Permission system failed to load; high-risk tool execution is blocked fail-closed. Check server logs and restart.",
		};
	});
}

const COMPUTER_USE_NAMESPACE = {
	name: "computer_use",
	description: "Desktop GUI automation, UI inspection, text reading, and browser control tools",
} as const;

function withDeferredNamespace(pi: ExtensionAPI, namespace: { name: string; description: string }): ExtensionAPI {
	return new Proxy(pi, {
		get(target, property, receiver) {
			if (property === "registerTool") {
				return (tool: ToolDefinition) => {
					target.registerTool({
						...tool,
						exposure: tool.exposure ?? "deferred",
						namespace: tool.namespace ?? namespace,
					});
				};
			}
			const value = Reflect.get(target, property, receiver) as unknown;
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Load and register all enabled bundled third-party PI extensions. */
export async function registerBundledPlugins(
	pi: ExtensionAPI,
	configHolder: ConfigHolder,
	paths: RuntimePaths,
	deps?: BundledPluginsDeps,
): Promise<void> {
	const config = configHolder.current;
	const qBridge = deps?.questionBridge ?? defaultQuestionBridge;
	const pBridge = deps?.permissionBridge ?? defaultPermissionBridge;
	const managedByHost = Boolean(deps?.workerHost);

	if (config.subagents?.enabled) {
		try {
			if (!managedByHost && !await syncProvidersForSubagentsAsync(config, paths.configDir)) {
				throw new Error("Subagent providers unavailable, check PI models.json");
			}
			const mod = (await import("pi-subagents")).default as unknown;
			if (typeof mod === "function") {
				(mod as (pi: ExtensionAPI) => void)(pi);
				deps?.onSubagentEventBus?.(pi.events as unknown as SubagentEventBus);
			}
		} catch (err) {
			logger.warn({ err }, "Failed to load pi-subagents extension");
		}
	}

	try {
		await registerAskUserQuestionTool(pi, qBridge);
	} catch (err) {
		logger.warn({ err }, "Failed to register ask_user_question tool");
	}

	if (config.plugins?.todo?.enabled !== false) {
		try {
			const mod = await importTsPlugin<unknown>("@juicesharp/rpiv-todo/index.ts", { default: true });
			if (typeof mod === "function") {
				(mod as (pi: ExtensionAPI) => void)(pi);
			}
		} catch (err) {
			logger.warn({ err }, "Failed to load rpiv-todo extension");
		}
	}

	if (config.plugins?.webAccess?.enabled !== false) {
		try {
			if (!managedByHost) await ensureWebAccessConfigAsync(paths.configDir);
			const webAccessEntry = "pi-web-access/dist/index.js";
			const mod = ((await import(webAccessEntry)) as { default?: unknown }).default;
			if (typeof mod === "function") {
				(mod as (pi: ExtensionAPI) => void)(pi);
			}
		} catch (err) {
			logger.warn({ err }, "Failed to load pi-web-access extension");
		}
	}

	if (config.plugins?.permissionSystem?.enabled !== false) {
		try {
			await registerPermissionSystemPlugin(pi, configHolder, paths, pBridge, managedByHost);
		} catch (err) {
			logger.error({ err }, "Failed to load pi-permission-system extension; installing fail-closed tool guard");
			installPermissionFailClosedGuard(pi);
		}
	}

	if (isComputerUseEnabled(config)) {
		try {
			const mod = await importTsPlugin<unknown>("@injaneity/pi-computer-use/extensions/computer-use.ts", { default: true });
			if (typeof mod === "function") {
				(mod as (pi: ExtensionAPI) => void)(withDeferredNamespace(pi, COMPUTER_USE_NAMESPACE));
				logger.info("pi-computer-use extension registered (deferred)");
			}
		} catch (err) {
			logger.warn({ err }, "Failed to load pi-computer-use extension");
		}
	}

	try {
		await loadLiteratureReviewExtension(pi, config, paths, {
			managedByHost,
			getConfig: () => configHolder.current,
		});
	} catch (err) {
		logger.warn({ err }, "Failed to load pi-literature-review extension");
	}
}
