import { describe, expect, it, vi } from "vitest";
import { createMemoryConfigStore } from "../config-store.js";
import { routeTestApp } from "../http-test-helpers.js";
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
