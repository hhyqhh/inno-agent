import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import { saveConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { handleSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({
	getSessionIfInitialized: () => null,
	getAvailableModels: vi.fn(() => []),
	refreshConfiguredProviders: vi.fn(),
	switchModel: vi.fn(),
	syncConfig: vi.fn(),
}));
vi.mock("../../config.js", async (original) => ({
	...await original<typeof import("../../config.js")>(),
	saveConfig: vi.fn((_path, config) => config),
}));

describe("literature review settings routes", () => {
	let home: string;
	let config: InnoConfig;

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
		vi.mocked(saveConfig).mockClear();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		rmSync(home, { recursive: true, force: true });
	});

	async function request(method: string, url: string, body?: unknown): Promise<{ status: number; payload: any }> {
		const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as IncomingMessage;
		req.headers = {};
		let status = 0;
		let responseBody = "";
		const res = {
			writeHead: vi.fn((code: number) => { status = code; }),
			end: vi.fn((chunk?: string) => { responseBody = chunk ?? ""; }),
		} as unknown as ServerResponse;
		const ctx = {
			paths: { configPath: join(home, "config.json"), configDir: home } as RuntimePaths,
			getConfig: () => config,
			setConfig: (next: InnoConfig) => { config = next; },
			reloadFeishuChannel: vi.fn(),
			scheduleSkillsReload: vi.fn(),
			invalidateContentSource: vi.fn(),
		};
		expect(await handleSettingsRoutes(req, res, method, url, ctx)).toBe(true);
		return { status, payload: responseBody ? JSON.parse(responseBody) : {} };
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

	it("persists enablement and remote model settings while preserving masked keys", async () => {
		const result = await request("PUT", "/api/settings/literature-review", {
			enabled: true,
			chatProvider: "remote",
			chatModel: "chat-v1",
			embedding: { baseUrl: "https://new.example.com/v1", model: "embed-v2", apiKey: "****cret" },
			semanticScholarApiKey: "****cret",
		});
		expect(result.status).toBe(200);
		expect(config.plugins?.literatureReview?.enabled).toBe(true);
		expect(config.literatureReview).toMatchObject({
			chatProvider: "remote",
			chatModel: "chat-v1",
			embedding: { baseUrl: "https://new.example.com/v1", model: "embed-v2", apiKey: "embedding-secret" },
			semanticScholarApiKey: "scholar-secret",
		});
		expect(saveConfig).toHaveBeenCalledOnce();
		expect(result.payload.embedding.apiKey).toBe("****cret");
	});

	it("rejects invalid settings without saving", async () => {
		const result = await request("PUT", "/api/settings/literature-review", {
			embedding: { baseUrl: "not-a-url" },
		});
		expect(result.status).toBe(400);
		expect(result.payload.error).toContain("http(s)://");
		expect(saveConfig).not.toHaveBeenCalled();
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
		expect(saveConfig).not.toHaveBeenCalled();
	});
});
