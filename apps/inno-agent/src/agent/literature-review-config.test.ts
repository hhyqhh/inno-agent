import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import {
	applyLiteratureReviewSettingsPatch,
	getLiteratureReviewSettingsView,
	hasLiteratureReviewEmbedding,
	isLiteratureReviewRuntimeSupported,
	probeLiteratureReviewConnections,
} from "./literature-review-config.js";

afterEach(() => {
	vi.unstubAllGlobals();
});

function makeConfig(): InnoConfig {
	return {
		defaultProvider: "remote",
		defaultModel: "chat-default",
		providers: {
			remote: {
				baseUrl: "https://chat.example.com/v1",
				apiKey: "chat-secret",
				api: "openai-completions",
				models: [{ id: "chat-default", name: "Chat", reasoning: false, input: ["text"], contextWindow: 32768, maxTokens: 4096 }],
			},
		},
		plugins: { literatureReview: { enabled: true } },
		literatureReview: {
			embedding: { baseUrl: "https://embed.example.com/v1", model: "embed-v1", apiKey: "embed-secret" },
			semanticScholarApiKey: "scholar-secret",
			mailto: "research@example.com",
		},
	};
}

describe("literature review settings", () => {
	it("gates the upstream runtime at Node 22.19", () => {
		expect(isLiteratureReviewRuntimeSupported("22.18.9")).toBe(false);
		expect(isLiteratureReviewRuntimeSupported("22.19.0")).toBe(true);
		expect(isLiteratureReviewRuntimeSupported("24.0.0")).toBe(true);
	});

	it("masks credentials and reports a complete remote embeddings configuration", () => {
		const view = getLiteratureReviewSettingsView(makeConfig());
		expect(view).toMatchObject({
			enabled: true,
			chatProvider: "",
			chatModel: "",
			embedding: {
				baseUrl: "https://embed.example.com/v1",
				model: "embed-v1",
				apiKey: "****cret",
				configured: true,
			},
			semanticScholarApiKey: "****cret",
		});
		expect(JSON.stringify(view)).not.toContain("embed-secret");
		expect(JSON.stringify(view)).not.toContain("scholar-secret");
	});

	it("preserves masked secrets on same-origin updates and drops them when embedding origin changes", () => {
		const original = makeConfig();
		const next = applyLiteratureReviewSettingsPatch(original, {
			chatProvider: "remote",
			chatModel: "chat-default",
			embedding: { baseUrl: "https://embed.example.com/v2", model: "embed-v2", apiKey: "****cret" },
			semanticScholarApiKey: "****cret",
		});
		expect(next).not.toBe(original);
		expect(next.literatureReview).toMatchObject({
			chatProvider: "remote",
			chatModel: "chat-default",
			embedding: { baseUrl: "https://embed.example.com/v2", model: "embed-v2", apiKey: "embed-secret" },
			semanticScholarApiKey: "scholar-secret",
		});
		expect(original.literatureReview?.embedding?.baseUrl).toBe("https://embed.example.com/v1");

		// Switching embedding.baseUrl to a different origin must drop the stored key.
		const crossOrigin = applyLiteratureReviewSettingsPatch(original, {
			embedding: { baseUrl: "https://attacker.example.net/v1", model: "embed-v2", apiKey: "****cret" },
		});
		expect(crossOrigin.literatureReview?.embedding?.apiKey).toBeUndefined();
	});

	it("clears secrets with an explicit empty value and supports search-only mode", () => {
		const next = applyLiteratureReviewSettingsPatch(makeConfig(), {
			embedding: { baseUrl: "", model: "", apiKey: "" },
			semanticScholarApiKey: "",
		});
		expect(hasLiteratureReviewEmbedding(next)).toBe(false);
		expect(next.literatureReview?.semanticScholarApiKey).toBeUndefined();
		expect(getLiteratureReviewSettingsView(next).embedding.configured).toBe(false);
	});

	it("rejects partial or unknown model selections", () => {
		expect(() => applyLiteratureReviewSettingsPatch(makeConfig(), { chatProvider: "remote" })).toThrow("must be set together");
		expect(() => applyLiteratureReviewSettingsPatch(makeConfig(), {
			chatProvider: "missing",
			chatModel: "chat-default",
		})).toThrow("Unknown chat provider");
	});

	it("validates endpoints and contact email", () => {
		expect(() => applyLiteratureReviewSettingsPatch(makeConfig(), {
			embedding: { baseUrl: "file:///tmp/embed" },
		})).toThrow("http(s)://");
		expect(() => applyLiteratureReviewSettingsPatch(makeConfig(), { mailto: "not-an-email" })).toThrow("valid email");
	});

	it("probes remote chat and embeddings without exposing credentials in request URLs", async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		const result = await probeLiteratureReviewConnections(makeConfig(), {});
		expect(result).toEqual({
			chat: { ok: true, message: "连接成功（chat-default）" },
			embedding: { ok: true, message: "连接成功（3 维）", dimensions: 3 },
		});
		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
			"https://chat.example.com/v1/chat/completions",
			"https://embed.example.com/v1/embeddings",
		]);
		const embeddingInit = fetchMock.mock.calls[1][1] as RequestInit;
		expect(embeddingInit.headers).toMatchObject({ authorization: "Bearer embed-secret" });
		expect(embeddingInit.redirect).toBe("error");
		expect(JSON.parse(String(embeddingInit.body))).toMatchObject({ model: "embed-v1", input: expect.any(String) });
	});

	it("does not forward stored embedding secret to a changed origin and blocks metadata SSRF targets", async () => {
		const fetchMock = vi.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [0.1] }] }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);

		await probeLiteratureReviewConnections(makeConfig(), {
			embedding: { baseUrl: "https://evil.example.net/v1", model: "embed-v1", apiKey: "****cret" },
		});
		const embeddingHeaders = (fetchMock.mock.calls[1][1] as RequestInit).headers as Record<string, string>;
		expect(embeddingHeaders.authorization).toBeUndefined();

		fetchMock.mockClear();
		fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "OK" } }] }), { status: 200 }));
		const metadataProbe = await probeLiteratureReviewConnections(makeConfig(), {
			embedding: { baseUrl: "http://169.254.169.254/latest/meta-data", model: "embed-v1", apiKey: "k" },
		});
		expect(metadataProbe.embedding.ok).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(1); // Only chat probed; metadata IP rejected before fetch.
	});
});
