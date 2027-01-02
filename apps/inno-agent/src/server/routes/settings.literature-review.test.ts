import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import type { ConfigStore } from "../config-store.js";
import { registerSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({
	getSessionIfInitialized: () => null,
	getAvailableModels: vi.fn(() => []),
	refreshConfiguredProviders: vi.fn(),
	switchModel: vi.fn(),
	syncConfig: vi.fn(),
}));

describe("literature review settings routes", () => {
	let home: string;
	let config: InnoConfig;
	let mutateMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		home = mkdtempSync(join(tmpdir(), "inno-literature-route-"));
		config = {
			defaultProvider: "remote",
			defaultModel: "chat-v1",
			providers: {
				remote: {
					baseUrl: "https://chat.example.com/v1",
					apiKey: "provider-secret",
					api: "openai-completions",
					models: [{ id: "chat-v1", name: "Chat", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
				},
			},
			plugins: { literatureReview: { enabled: false } },
			literatureReview: {
				embedding: { baseUrl: "https://embed.example.com/v1", model: "embed-v1", apiKey: "embedding-secret" },
				semanticScholarApiKey: "scholar-secret",
			},
		} as InnoConfig;
		mutateMock = vi.fn(async (updater: (current: InnoConfig) => InnoConfig) => {
			config = updater(config);
			return config;
		});
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		rmSync(home, { recursive: true, force: true });
	});

	async function request(method: string, url: string, body?: unknown): Promise<{ status: number; payload: any }> {
		const configStore = {
			get: () => config,
			mutate: mutateMock,
		} as unknown as ConfigStore;
		const ctx = {
			paths: { configPath: join(home, "config.json"), configDir: home } as RuntimePaths,
			configStore,
			reloadFeishuChannel: vi.fn(),
			scheduleSkillsReload: vi.fn(),
			invalidateContentSource: vi.fn(),
		};
		const app = routeTestApp((router) => registerSettingsRoutes(router, ctx));
		const result = await requestJson(app, method, url, body);
		return { status: result.status, payload: result.body };
	}

	it("never exposes literature credentials through the general settings response", async () => {
		const result = await request("GET", "/api/settings");
		expect(result.status).toBe(200);
		expect(result.payload.literatureReview).toMatchObject({
			embedding: { apiKey: "****cret", configured: true },
			semanticScholarApiKey: "****cret",
		});
		expect(JSON.stringify(result.payload)).not.toContain("embedding-secret");
		expect(JSON.stringify(result.payload)).not.toContain("scholar-secret");
	});

	it("persists enablement and remote model settings while preserving masked keys on same origin", async () => {
		const result = await request("PUT", "/api/settings/literature-review", {
			enabled: true,
			chatProvider: "remote",
			chatModel: "chat-v1",
			embedding: { baseUrl: "https://embed.example.com/v2", model: "embed-v2", apiKey: "****cret" },
			semanticScholarApiKey: "****cret",
		});
		expect(result.status).toBe(200);
		expect(config.plugins?.literatureReview?.enabled).toBe(true);
		expect(config.literatureReview).toMatchObject({
			chatProvider: "remote",
			chatModel: "chat-v1",
			embedding: { baseUrl: "https://embed.example.com/v2", model: "embed-v2", apiKey: "embedding-secret" },
			semanticScholarApiKey: "scholar-secret",
		});
		expect(mutateMock).toHaveBeenCalledOnce();
		expect(result.payload.embedding.apiKey).toBe("****cret");
	});

	it("drops stored embedding and OCR secrets when baseUrl changes to another origin", async () => {
		const lrResult = await request("PUT", "/api/settings/literature-review", {
			embedding: { baseUrl: "https://evil.example.net/v1", model: "embed-v2", apiKey: "****cret" },
		});
		expect(lrResult.status).toBe(200);
		expect(config.literatureReview?.embedding?.apiKey).toBeUndefined();

		// Seed OCR secret, verify same-origin update preserves it and cross-origin drops it.
		config.ocrApi = { baseUrl: "https://ocr.example.com/api", token: "ocr-secret-1234" };
		const sameOriginOcr = await request("PUT", "/api/settings/ocr", {
			baseUrl: "https://ocr.example.com/v2",
			token: "****1234",
		});
		expect(sameOriginOcr.status).toBe(200);
		expect(config.ocrApi?.token).toBe("ocr-secret-1234");

		const crossOriginOcr = await request("PUT", "/api/settings/ocr", {
			baseUrl: "https://evil.example.net/ocr",
			token: "****1234",
		});
		expect(crossOriginOcr.status).toBe(200);
		expect(config.ocrApi).toBeUndefined();

		const metadataOcr = await request("PUT", "/api/settings/ocr", {
			baseUrl: "http://169.254.169.254/latest/meta-data",
			token: "real-token",
		});
		expect(metadataOcr.status).toBe(400);
	});

	it("rejects invalid settings without saving", async () => {
		const result = await request("PUT", "/api/settings/literature-review", {
			embedding: { baseUrl: "not-a-url" },
		});
		expect(result.status).toBe(400);
		expect(result.payload.error).toContain("http(s)://");
		expect(mutateMock).toHaveBeenCalledOnce();
		expect(config.literatureReview?.embedding?.baseUrl).toBe("https://embed.example.com/v1");
	});

	it("exposes server-side chat and embedding probes", async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const result = await request("POST", "/api/settings/literature-review/test", {
			chatProvider: "remote",
			chatModel: "chat-v1",
			embedding: { apiKey: "****cret" },
		});
		expect(result.status).toBe(200);
		expect(result.payload).toMatchObject({ chat: { ok: true }, embedding: { ok: true, dimensions: 2 } });
		expect(mutateMock).not.toHaveBeenCalled();
	});
});
