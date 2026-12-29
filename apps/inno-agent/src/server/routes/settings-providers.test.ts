import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerSettingsProviderRoutes } from "./settings-providers.js";

vi.mock("../../agent/pi-runner.js", () => ({ getSessionIfInitialized: () => null }));

function setup() {
	const configStore = createMemoryConfigStore({
		defaultProvider: "", defaultModel: "",
		providers: {
			"custom%2Fteam": {
				apiKey: "", baseUrl: "https://example.com",
				models: ["a/b%2Fc", "keep"].map((id) => ({
					id, name: id, reasoning: false, input: ["text"], contextWindow: 8192, maxTokens: 2048,
				})),
			},
		},
	});
	const app = routeTestApp((router) => registerSettingsProviderRoutes(router, {
		configStore, buildSafeSettings: async () => ({ ok: true }),
	}));
	return { configStore, remove: (path: string) => app.request("/api/settings/providers/" + path, { method: "DELETE" }) };
}

describe("provider and model deletion", () => {
	it("decodes each ID once and excludes the query from both IDs", async () => {
		const { configStore, remove } = setup();
		expect((await remove("custom%252Fteam/models/a%2Fb%252Fc?from=settings")).status).toBe(200);
		expect(configStore.get().providers["custom%2Fteam"].models.map((model) => model.id)).toEqual(["keep"]);
		expect((await remove("custom%252Fteam?from=settings")).status).toBe(200);
		expect(configStore.get().providers).not.toHaveProperty("custom%2Fteam");
	});

	it("rejects malformed escapes and extra segments before mutating config", async () => {
		const { configStore, remove } = setup();
		const mutate = vi.spyOn(configStore, "mutate");
		expect((await remove("bad%")).status).toBe(400);
		expect((await remove("custom%252Fteam/models/%FF")).status).toBe(400);
		expect((await remove("custom%252Fteam/models/keep/extra")).status).toBe(404);
		expect(mutate).not.toHaveBeenCalled();
	});
});

describe("provider model probe security", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("reuses stored apiKey only for same-origin probes and blocks metadata SSRF", async () => {
		const configStore = createMemoryConfigStore({
			defaultProvider: "",
			defaultModel: "",
			providers: {
				openai: {
					apiKey: "sk-real-secret-9999",
					baseUrl: "https://api.example.com/v1",
					models: [],
				},
			},
		});
		const app = routeTestApp((router) =>
			registerSettingsProviderRoutes(router, {
				configStore,
				buildSafeSettings: async () => ({ ok: true }),
			}),
		);

		const fetchMock = vi.fn().mockImplementation(async () =>
			new Response(JSON.stringify({ data: [{ id: "m1" }] }), { status: 200 }),
		);
		vi.stubGlobal("fetch", fetchMock);

		// Same origin reuses stored secret and disables redirects.
		const sameOrigin = await requestJson(app, "POST", "/api/settings/providers/probe-models", {
			providerId: "openai",
			baseUrl: "https://api.example.com/v2",
			apiKey: "****9999",
		});
		expect(sameOrigin.status).toBe(200);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [, sameInit] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(sameInit.redirect).toBe("error");
		expect((sameInit.headers as Record<string, string>).authorization).toBe("Bearer sk-real-secret-9999");

		// Cross origin must NOT reuse stored apiKey or contact the foreign host with a masked placeholder.
		const crossOrigin = await requestJson(app, "POST", "/api/settings/providers/probe-models", {
			providerId: "openai",
			baseUrl: "https://evil.example.net/v1",
			apiKey: "****9999",
		});
		expect(crossOrigin.status).toBe(400);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// Metadata IP is rejected before any outbound request even with a fresh apiKey.
		const blocked = await requestJson(app, "POST", "/api/settings/providers/probe-models", {
			providerId: "openai",
			baseUrl: "http://169.254.169.254/latest/meta-data",
			apiKey: "sk-fresh-key",
		});
		expect(blocked.status).toBe(400);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
