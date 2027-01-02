import { join } from "node:path";
import { writeJsonAsync } from "../storage/file-store.js";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isLiteratureReviewEnabled, type InnoConfig } from "../config.js";
import type { RuntimePaths } from "../runtime.js";
import { logger } from "../logger.js";
import {
	hasLiteratureReviewEmbedding,
	isLiteratureReviewRuntimeSupported,
} from "./literature-review-config.js";
import { getSharedPluginLoader } from "./plugin-loader.js";
import { loadLiteratureCitationTool } from "./literature-citation-tool.js";

const LITERATURE_SEARCH_TOOL = "pi-literature-search";
const LITERATURE_SELECTION_TOOL = "pi-literature-selection";
const LITERATURE_SYNTHESIS_TOOL = "pi-literature-synthesis";

type LiteraturePaths = Pick<RuntimePaths, "configDir" | "dataDir" | "workspaceDir">;
type LiteratureModule = (pi: ExtensionAPI) => void | Promise<void>;

export interface LiteratureReviewModules {
	search: LiteratureModule;
	selection: LiteratureModule;
	synthesis?: LiteratureModule;
}

/** The upstream OpenAI client appends /v1/embeddings itself. */
export function upstreamEmbeddingBaseUrl(baseUrl: string | undefined): string {
	return (baseUrl ?? "").trim().replace(/\/+$/, "").replace(/\/embeddings$/i, "").replace(/\/v1$/i, "");
}

/**
 * Keep upstream state and credentials inside Inno's runtime. In particular,
 * never read an unrelated user-level pi-literature-review config: its default
 * (or an old generateModel entry) could route generation to Ollama.
 */
export async function syncLiteratureReviewConfigAsync(config: InnoConfig, paths: LiteraturePaths): Promise<void> {
	const literature = config.literatureReview;
	const embedding = literature?.embedding;
	const embedBaseUrl = upstreamEmbeddingBaseUrl(embedding?.baseUrl);
	const configHome = join(paths.configDir, "pi-literature-review");
	const configPath = join(configHome, "config.json");
	const managed = {
		mailto: literature?.mailto || undefined,
		s2ApiKey: literature?.semanticScholarApiKey || undefined,
		pdfFolders: [paths.workspaceDir],
		llm: {
			// Generation still goes through PI (no generateModel/chatModel here).
			// These values only make an accidental direct backend call fail away
			// from Ollama rather than silently contacting the upstream default.
			api: "openai",
			baseUrl: embedBaseUrl || "http://127.0.0.1:1",
			embedApi: "openai",
			embedBaseUrl: embedBaseUrl || undefined,
			embedModel: embedding?.model || undefined,
			apiKey: embedding?.apiKey || undefined,
		},
	};
	await writeJsonAsync(configPath, managed, { mode: 0o600 });
}

const LITERATURE_ENV_KEYS = [
	"XDG_CONFIG_HOME",
	"APPDATA",
	"PI_LITERATURE_REVIEW_HOME",
	"PI_LITERATURE_REVIEW_PDF_FOLDERS",
	"PI_LITERATURE_REVIEW_MAILTO",
	"PI_LITERATURE_REVIEW_S2_API_KEY",
	"PI_LITERATURE_REVIEW_LLM_API",
	"PI_LITERATURE_REVIEW_LLM_URL",
	"PI_LITERATURE_REVIEW_LLM_API_KEY",
	"PI_LITERATURE_REVIEW_EMBED_API",
	"PI_LITERATURE_REVIEW_EMBED_URL",
	"PI_LITERATURE_REVIEW_EMBED_MODEL",
] as const;

let savedLiteratureEnv: Map<string, string | undefined> | null = null;

function captureLiteratureEnvOnce(): void {
	if (savedLiteratureEnv) return;
	savedLiteratureEnv = new Map(LITERATURE_ENV_KEYS.map((key) => [key, process.env[key]]));
}

/** Restore process-wide env vars mutated for upstream `pi-literature-review` when disabled. */
export function restoreLiteratureReviewEnvironment(): void {
	if (!savedLiteratureEnv) return;
	for (const [key, value] of savedLiteratureEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	savedLiteratureEnv = null;
}

export async function prepareLiteratureReviewEnvironment(
	config: InnoConfig,
	paths: LiteraturePaths,
	options?: { managedByHost?: boolean },
): Promise<string> {
	if (!options?.managedByHost) await syncLiteratureReviewConfigAsync(config, paths);
	const literature = config.literatureReview;
	const embedding = literature?.embedding;
	const embedBaseUrl = upstreamEmbeddingBaseUrl(embedding?.baseUrl);

	// Upstream resolves its config through these process-wide variables. This
	// is intentional: tool execution reads them lazily, after registration.
	captureLiteratureEnvOnce();
	process.env.XDG_CONFIG_HOME = paths.configDir;
	if (process.platform === "win32") process.env.APPDATA = paths.configDir;
	process.env.PI_LITERATURE_REVIEW_HOME = join(paths.dataDir, "literature-review");
	process.env.PI_LITERATURE_REVIEW_PDF_FOLDERS = paths.workspaceDir;
	process.env.PI_LITERATURE_REVIEW_MAILTO = literature?.mailto ?? "";
	process.env.PI_LITERATURE_REVIEW_S2_API_KEY = literature?.semanticScholarApiKey ?? "";
	process.env.PI_LITERATURE_REVIEW_LLM_API = "openai";
	process.env.PI_LITERATURE_REVIEW_LLM_URL = embedBaseUrl || "http://127.0.0.1:1";
	process.env.PI_LITERATURE_REVIEW_LLM_API_KEY = embedding?.apiKey ?? "";
	process.env.PI_LITERATURE_REVIEW_EMBED_API = "openai";
	process.env.PI_LITERATURE_REVIEW_EMBED_URL = embedBaseUrl;
	process.env.PI_LITERATURE_REVIEW_EMBED_MODEL = embedding?.model ?? "";
	return join(paths.configDir, "pi-literature-review", "config.json");
}

const SEARCH_DESCRIPTION =
	"Search arXiv, CrossRef, OpenAlex and Semantic Scholar for academic papers. " +
	"Runs directly without a terminal wizard. Returns a verified digest and writes HTML/JSON outputs. " +
	"Use pi-literature-selection to download papers the user selects. Copy titles and identifiers exactly; " +
	"never invent results or pad the list with loosely related papers. Propose group_terms for concept grouping.";

const SELECTION_DESCRIPTION =
	"Download DOI/arXiv papers from legal open-access sources into the managed literature library. " +
	"Runs directly without a terminal dialog. Copy identifiers exactly from the user's message or search digest; " +
	"never use generic web tools or shell commands for paper downloads. Report restricted papers with their links " +
	"instead of bypassing access controls.";

const SYNTHESIS_DESCRIPTION =
	"Answer questions and compare findings across LOCAL PDF papers using remote embeddings and the PI chat model. " +
	"Ground answers in the selected PDFs with page-exact citations. Use this for paper Q&A and cross-paper synthesis, " +
	"not online search or downloads. When no scope is remembered, show the real file list and ask the user to choose; " +
	"pass exact filenames in papers, or library:true for all papers. Relay the grounded answer and [n] citations exactly. " +
	"Do not pass a generator model override. This integration does not expose upstream terminal wizards or HTML report commands.";

function toolWithoutGeneratorOverride(tool: ToolDefinition, getConfig: () => InnoConfig): ToolDefinition {
	const properties = (tool.parameters as unknown as { properties?: Record<string, unknown> }).properties;
	const parameters = properties
		? {
			...tool.parameters,
			properties: Object.fromEntries(Object.entries(properties).filter(([name]) => name !== "model")),
		} as typeof tool.parameters
		: tool.parameters;
	return {
		...tool,
		description: SYNTHESIS_DESCRIPTION,
		promptSnippet: "Ground local-PDF Q&A and cross-paper comparisons in page-level citations through the PI model",
		parameters,
		execute: async (toolCallId, params, signal, onUpdate, ctx) => {
			const config = getConfig();
			const explicitProvider = config.literatureReview?.chatProvider;
			const explicitModel = config.literatureReview?.chatModel;
			let model = ctx.model;
			if (explicitProvider && explicitModel) {
				model = ctx.modelRegistry.find(explicitProvider, explicitModel);
				if (!model) throw new Error(`Configured literature model is unavailable: ${explicitProvider}/${explicitModel}`);
			}
			if (!model) throw new Error("Literature synthesis requires an active PI chat model");
			// Removing params.model is a security boundary: upstream treats it as
			// a direct backend model and would otherwise bypass PI (and potentially
			// contact Ollama). The managed config has no direct generation model.
			const safeParams = { ...(params as Record<string, unknown>) };
			delete safeParams.model;
			const scopedCtx = { ...ctx, model };
			return tool.execute(toolCallId, safeParams as Parameters<ToolDefinition["execute"]>[1], signal, onUpdate, scopedCtx);
		},
	};
}

const LITERATURE_NAMESPACE = {
	name: "literature",
	description: "Academic literature search, download, citation snowballing, and PDF synthesis",
} as const;

function adaptedExtensionApi(pi: ExtensionAPI, getConfig: () => InnoConfig): ExtensionAPI {
	return new Proxy(pi, {
		get(target, property, receiver) {
			if (property === "registerCommand") return () => undefined;
			if (property === "registerTool") {
				return (tool: ToolDefinition) => {
					const deferredMeta = { exposure: "deferred" as const, namespace: LITERATURE_NAMESPACE };
					if (tool.name === LITERATURE_SYNTHESIS_TOOL) {
						if (!hasLiteratureReviewEmbedding(getConfig())) return;
						target.registerTool({ ...toolWithoutGeneratorOverride(tool, getConfig), ...deferredMeta });
						return;
					}
					if (tool.name === LITERATURE_SEARCH_TOOL) {
						target.registerTool({
							...tool,
							...deferredMeta,
							description: SEARCH_DESCRIPTION,
							promptSnippet: "Search and verify academic papers across scholarly sources",
						});
						return;
					}
					if (tool.name === LITERATURE_SELECTION_TOOL) {
						target.registerTool({
							...tool,
							...deferredMeta,
							description: SELECTION_DESCRIPTION,
							promptSnippet: "Download selected papers from legal open-access sources into the literature library",
						});
						return;
					}
					target.registerTool({ ...tool, ...deferredMeta });
				};
			}
			const value = Reflect.get(target, property, receiver) as unknown;
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** Registration seam kept separate from jiti for focused adapter tests. */
export async function registerLiteratureReviewModules(
	pi: ExtensionAPI,
	config: InnoConfig,
	modules: LiteratureReviewModules,
	getConfig: () => InnoConfig = () => config,
): Promise<void> {
	const scoped = adaptedExtensionApi(pi, getConfig);
	await modules.search(scoped);
	await modules.selection(scoped);
	if (modules.synthesis && hasLiteratureReviewEmbedding(getConfig())) await modules.synthesis(scoped);
}

/** Load the pinned TS-only upstream package without its standalone browser app. */
export async function loadLiteratureReviewExtension(
	pi: ExtensionAPI,
	config: InnoConfig,
	paths: LiteraturePaths,
	options?: { managedByHost?: boolean; getConfig?: () => InnoConfig },
): Promise<boolean> {
	if (!isLiteratureReviewEnabled(config) || !isLiteratureReviewRuntimeSupported()) {
		restoreLiteratureReviewEnvironment();
		return false;
	}
	await prepareLiteratureReviewEnvironment(config, paths, options);
	const jiti = await getSharedPluginLoader();
	const load = async (subpath: string): Promise<LiteratureModule> => {
		const module = await jiti.import(`pi-literature-review/${subpath}`, { default: true }) as unknown;
		if (typeof module !== "function") throw new Error(`Invalid pi-literature-review module: ${subpath}`);
		return module as LiteratureModule;
	};
	const modules: LiteratureReviewModules = {
		search: await load("extensions/search.ts"),
		selection: await load("extensions/selection.ts"),
		...(hasLiteratureReviewEmbedding(config) ? { synthesis: await load("extensions/synthesis.ts") } : {}),
	};
	await registerLiteratureReviewModules(pi, config, modules, options?.getConfig ?? (() => config));
	pi.registerTool(await loadLiteratureCitationTool((subpath) => jiti.import(`pi-literature-review/${subpath}`)));
	logger.info({ synthesis: hasLiteratureReviewEmbedding(config) }, "pi-literature-review tools registered");
	return true;
}
