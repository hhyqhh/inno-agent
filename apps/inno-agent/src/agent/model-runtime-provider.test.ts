import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../config.js";
import { ModelRuntimeProvider } from "./model-runtime-provider.js";
import { PiSessionRuntime } from "./pi-session-runtime.js";
import { createSideCompletionRunner } from "./side-completion.js";

describe("ModelRuntimeProvider (standalone & attached)", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		vi.unstubAllGlobals();
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
		}
	});

	async function makeTempDir(): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), "inno-model-provider-"));
		tempDirs.push(dir);
		return dir;
	}

	it("initializes standalone without AgentSession and refreshes/unregisters providers", async () => {
		const dir = await makeTempDir();
		const provider = new ModelRuntimeProvider();
		const initialConfig = normalizeConfig({
			defaultProvider: "alpha",
			defaultModel: "alpha-1",
			providers: {
				alpha: {
					baseUrl: "https://alpha.example.invalid/v1",
					apiKey: "alpha-key",
					models: [{ id: "alpha-1", name: "Alpha 1", reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 4096 }],
				},
			},
		});

		await provider.initStandalone(initialConfig, { agentDir: dir, modelsPath: null });
		expect(provider.getDefaultModel()).toMatchObject({ provider: "alpha", id: "alpha-1" });
		expect(provider.getAvailableModels().some((m) => m.provider === "alpha" && m.id === "alpha-1")).toBe(true);

		const updatedConfig = normalizeConfig({
			defaultProvider: "beta",
			defaultModel: "beta-fast",
			providers: {
				beta: {
					baseUrl: "https://beta.example.invalid/v1",
					apiKey: "beta-key",
					models: [{ id: "beta-fast", name: "Beta Fast", reasoning: false, input: ["text"], contextWindow: 64_000, maxTokens: 4096 }],
				},
			},
		});
		await provider.refreshConfiguredProviders(updatedConfig);

		const models = provider.getAvailableModels();
		expect(models.some((m) => m.provider === "alpha")).toBe(false);
		expect(models.some((m) => m.provider === "beta" && m.id === "beta-fast")).toBe(true);
		expect(provider.getDefaultModel()).toMatchObject({ provider: "beta", id: "beta-fast" });
	});

	it("powers side-completion (including modelRouting.fastSide) with zero AgentSession", async () => {
		const dir = await makeTempDir();
		const fetchStub = vi.fn(async (_url: unknown, init?: RequestInit) => {
			const payload = JSON.parse(String(init?.body));
			const chunk = {
				choices: [{
					index: 0,
					delta: { content: `served-by:${payload.model}` },
					finish_reason: "stop",
				}],
			};
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "Content-Type": "text/event-stream" },
			});
		});
		vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
			// Model catalog discovery shares global fetch; keep its GETs out of completion assertions.
			if (!init?.body) return new Response("not found", { status: 404 });
			return fetchStub(input, init);
		});

		const provider = new ModelRuntimeProvider();
		const config = normalizeConfig({
			defaultProvider: "main",
			defaultModel: "main-heavy",
			modelRouting: { fastSide: { provider: "fast", model: "mini-1" } },
			providers: {
				main: {
					baseUrl: "https://main.example.invalid/v1",
					apiKey: "main-key",
					models: [{ id: "main-heavy", name: "Main Heavy", reasoning: false, input: ["text"], contextWindow: 128_000, maxTokens: 4096 }],
				},
				fast: {
					baseUrl: "https://fast.example.invalid/v1",
					apiKey: "fast-key",
					models: [{ id: "mini-1", name: "Mini 1", reasoning: false, input: ["text"], contextWindow: 64_000, maxTokens: 4096 }],
				},
			},
		});

		await provider.initStandalone(config, { agentDir: dir, modelsPath: null });
		const side = createSideCompletionRunner({ modelProvider: provider });

		const title = await side.completePromptOnce("summarize", 32, 10_000);
		expect(title).toBe("served-by:mini-1");

		const btw = await side.completeSideQuestionDetailed({
			contextDigest: "Main thread",
			thread: [],
			question: "quick question",
		});
		expect(btw.answer).toBe("served-by:mini-1");
		expect(fetchStub).toHaveBeenCalledTimes(2);
	});

	it("isolates state across separate PiSessionRuntime instances", () => {
		const first = new PiSessionRuntime();
		const second = new PiSessionRuntime();

		first.syncConfig(normalizeConfig({
			defaultProvider: "one",
			defaultModel: "m1",
			providers: {
				one: {
					baseUrl: "https://one.example.invalid/v1",
					apiKey: "one-key",
					models: [{ id: "m1", name: "M1", reasoning: false, input: ["text"], contextWindow: 64_000, maxTokens: 4096 }],
				},
			},
		}));

		expect(first.modelProvider.getConfig()?.defaultProvider).toBe("one");
		expect(second.modelProvider.getConfig()).toBeNull();
		expect(first.getSessionIfInitialized()).toBeNull();
		expect(second.getSessionIfInitialized()).toBeNull();
	});
});
