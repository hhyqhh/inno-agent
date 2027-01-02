import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../config.js";
import {
	loadLiteratureReviewExtension,
	prepareLiteratureReviewEnvironment,
	registerLiteratureReviewModules,
	upstreamEmbeddingBaseUrl,
} from "./literature-review-extension.js";

const ENV_KEYS = [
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

function makeConfig(enabled = true, embedding = true): InnoConfig {
	return {
		defaultProvider: "remote",
		defaultModel: "chat-v1",
		providers: {
			remote: {
				baseUrl: "https://chat.example.com/v1",
				apiKey: "chat-secret",
				api: "openai-completions",
				models: [
					{ id: "chat-v1", name: "Chat", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
					{ id: "paper-v1", name: "Paper", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 },
				],
			},
		},
		plugins: { literatureReview: { enabled } },
		literatureReview: {
			chatProvider: "remote",
			chatModel: "paper-v1",
			...(embedding ? { embedding: { baseUrl: "https://embed.example.com/v1/embeddings", model: "embed-v1", apiKey: "embed-secret" } } : {}),
			semanticScholarApiKey: "scholar-secret",
			mailto: "research@example.com",
		},
	} as InnoConfig;
}

function fakePi() {
	const tools = new Map<string, ToolDefinition>();
	const commands: string[] = [];
	const active = new Set<string>();
	const pi = {
		registerTool: vi.fn((tool: ToolDefinition) => { tools.set(tool.name, tool); active.add(tool.name); }),
		registerCommand: vi.fn((name: string) => { commands.push(name); }),
		registerMessageRenderer: vi.fn(),
		registerEntryRenderer: vi.fn(),
		registerToolRenderer: vi.fn(),
		registerMarkdownTransformer: vi.fn(),
		on: vi.fn(() => () => undefined),
		getActiveTools: vi.fn(() => [...active]),
		setActiveTools: vi.fn((names: string[]) => {
			active.clear();
			for (const name of names) if (tools.has(name)) active.add(name);
		}),
		sendMessage: vi.fn(),
		sendUserMessage: vi.fn(),
		events: { on: vi.fn() },
	} as unknown as ExtensionAPI;
	return { pi, tools, commands };
}

function fakeModules(execute = vi.fn()) {
	const tool = (name: string): ToolDefinition => ({
		name,
		label: name,
		description: `upstream ${name}`,
		parameters: { type: "object", properties: { model: { type: "string" }, question: { type: "string" } } } as ToolDefinition["parameters"],
		execute,
	});
	return {
		modules: {
			search: (pi: ExtensionAPI) => {
				pi.registerTool(tool("pi-literature-search"));
				pi.registerCommand("lit-search", { description: "TUI", handler: vi.fn() });
			},
			selection: (pi: ExtensionAPI) => {
				pi.registerTool(tool("pi-literature-selection"));
				pi.registerCommand("lit-selection", { description: "TUI", handler: vi.fn() });
			},
			synthesis: (pi: ExtensionAPI) => {
				pi.registerTool(tool("pi-literature-synthesis"));
				pi.registerCommand("lit-synthesis", { description: "TUI", handler: vi.fn() });
			},
		},
		execute,
	};
}

function toolContext(model: unknown): ExtensionToolContext {
	const selected = { provider: "remote", id: "paper-v1" };
	return {
		model,
		modelRegistry: { find: vi.fn(() => selected) },
		hasUI: false,
	} as unknown as ExtensionToolContext;
}

describe("literature review extension adapter", () => {
	let home: string;
	let originalEnv: Record<string, string | undefined>;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "inno-literature-extension-"));
		originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
	});

	afterEach(() => {
		for (const key of ENV_KEYS) {
			const value = originalEnv[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		rmSync(home, { recursive: true, force: true });
	});

	it("registers search and selection without embeddings, but no synthesis or upstream commands", async () => {
		const { pi, tools, commands } = fakePi();
		const { modules } = fakeModules();
		await registerLiteratureReviewModules(pi, makeConfig(true, false), modules);
		expect([...tools.keys()]).toEqual(["pi-literature-search", "pi-literature-selection"]);
		expect(commands).toEqual([]);
		expect(tools.get("pi-literature-search")?.description).not.toContain("terminal wizard summarizing");
	});

	it("routes synthesis through the selected PI model and strips direct generator overrides", async () => {
		const { pi, tools } = fakePi();
		const { modules, execute } = fakeModules(vi.fn(async () => ({ content: [], details: undefined })));
		await registerLiteratureReviewModules(pi, makeConfig(), modules);
		const synthesis = tools.get("pi-literature-synthesis")!;
		expect(synthesis.parameters).not.toHaveProperty("properties.model");
		const active = { provider: "remote", id: "chat-v1" };
		const ctx = toolContext(active);
		await synthesis.execute("call", { question: "compare", model: "openscholar-8b" }, undefined, undefined, ctx);
		expect(execute).toHaveBeenCalledOnce();
		const [params, passedCtx] = [execute.mock.calls[0][1], execute.mock.calls[0][4]];
		expect(params).toEqual({ question: "compare" });
		expect(passedCtx.model).toEqual({ provider: "remote", id: "paper-v1" });
		expect(ctx.modelRegistry.find).toHaveBeenCalledWith("remote", "paper-v1");
		expect(synthesis.description).not.toContain("/lit-synthesis");
	});

	it("fails closed instead of using the upstream direct backend when no PI model exists", async () => {
		const { pi, tools } = fakePi();
		const { modules, execute } = fakeModules();
		const config = makeConfig();
		config.literatureReview!.chatProvider = undefined;
		config.literatureReview!.chatModel = undefined;
		await registerLiteratureReviewModules(pi, config, modules);
		await expect(tools.get("pi-literature-synthesis")!.execute(
			"call", { question: "hello" }, undefined, undefined, toolContext(undefined),
		)).rejects.toThrow("active PI chat model");
		expect(execute).not.toHaveBeenCalled();
	});

	it("writes isolated remote-only upstream configuration and normalizes embeddings URLs", async () => {
		const configPath = await prepareLiteratureReviewEnvironment(makeConfig(), {
			configDir: join(home, "config"),
			dataDir: join(home, "data"),
			workspaceDir: join(home, "workspace"),
		});
		const managed = JSON.parse(readFileSync(configPath, "utf8"));
		expect(managed.llm).toMatchObject({
			api: "openai",
			baseUrl: "https://embed.example.com",
			embedApi: "openai",
			embedBaseUrl: "https://embed.example.com",
			embedModel: "embed-v1",
			apiKey: "embed-secret",
		});
		expect(managed.llm).not.toHaveProperty("generateModel");
		expect(managed.llm).not.toHaveProperty("chatModel");
		expect(process.env.PI_LITERATURE_REVIEW_HOME).toBe(join(home, "data", "literature-review"));
		expect(process.env.PI_LITERATURE_REVIEW_EMBED_URL).toBe("https://embed.example.com");
		expect(upstreamEmbeddingBaseUrl("https://example.com/api/v1/")).toBe("https://example.com/api");
	});

	it("only binds environment variables in a Worker, leaving config persistence to Master", async () => {
		const paths = { configDir: join(home, "config"), dataDir: join(home, "data"), workspaceDir: home };
		const configPath = await prepareLiteratureReviewEnvironment(makeConfig(), paths, { managedByHost: true });
		expect(process.env.PI_LITERATURE_REVIEW_EMBED_URL).toBe("https://embed.example.com");
		expect(existsSync(configPath)).toBe(false);
	});

	it("does not load anything and restores process env when the integration is disabled", async () => {
		const prevXdg = process.env.XDG_CONFIG_HOME;
		const prevKey = process.env.PI_LITERATURE_REVIEW_LLM_API_KEY;
		const prevS2 = process.env.PI_LITERATURE_REVIEW_S2_API_KEY;
		await prepareLiteratureReviewEnvironment(makeConfig(), {
			configDir: join(home, "config"),
			dataDir: join(home, "data"),
			workspaceDir: home,
		});
		expect(process.env.XDG_CONFIG_HOME).toBe(join(home, "config"));
		expect(process.env.PI_LITERATURE_REVIEW_LLM_API_KEY).toBe("embed-secret");

		const { pi, tools } = fakePi();
		expect(await loadLiteratureReviewExtension(pi, makeConfig(false), {
			configDir: join(home, "config"), dataDir: join(home, "data"), workspaceDir: home,
		})).toBe(false);
		expect(tools.size).toBe(0);
		expect(process.env.XDG_CONFIG_HOME).toBe(prevXdg);
		expect(process.env.PI_LITERATURE_REVIEW_LLM_API_KEY).toBe(prevKey);
		expect(process.env.PI_LITERATURE_REVIEW_S2_API_KEY).toBe(prevS2);
	});

	it("loads the real synthesis module with remote embeddings and no direct model parameter", async () => {
		const { pi, tools, commands } = fakePi();
		const loaded = await loadLiteratureReviewExtension(pi, makeConfig(), {
			configDir: join(home, "config"), dataDir: join(home, "data"), workspaceDir: home,
		});
		expect(loaded).toBe(true);
		expect([...tools.keys()].sort()).toEqual([
			"pi-literature-citations", "pi-literature-search", "pi-literature-selection", "pi-literature-synthesis",
		]);
		expect(tools.get("pi-literature-synthesis")?.parameters).not.toHaveProperty("properties.model");
		expect(commands).toEqual([]);
	}, 30_000);
});
