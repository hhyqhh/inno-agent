import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import { syncProvidersForSubagentsAsync } from "./provider-sync.js";

describe("provider-sync", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "inno-provider-sync-"));
		vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(agentDir, { recursive: true, force: true });
	});

	function sampleConfig(apiKey = "sk-test-1234"): InnoConfig {
		return {
			defaultProvider: "openai",
			defaultModel: "gpt-4o",
			providers: {
				openai: {
					baseUrl: "https://api.openai.com/v1",
					apiKey,
					api: "openai-completions",
					models: [{ id: "gpt-4o", name: "GPT-4o", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
				},
			},
		} as unknown as InnoConfig;
	}

	it("writes models.json with 0o600 and merges settings.json while preserving existing custom entries", async () => {
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { custom: { baseUrl: "http://127.0.0.1:8000" } } }));
		writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));

		await syncProvidersForSubagentsAsync(sampleConfig());

		const models = JSON.parse(readFileSync(join(agentDir, "models.json"), "utf-8"));
		expect(models.providers.custom).toEqual({ baseUrl: "http://127.0.0.1:8000" });
		expect(models.providers.openai.apiKey).toBe("sk-test-1234");
		if (process.platform !== "win32") {
			expect(statSync(join(agentDir, "models.json")).mode & 0o777).toBe(0o600);
		}

		const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(settings).toMatchObject({ theme: "dark", defaultProvider: "openai", defaultModel: "gpt-4o" });
	});

	it("removes credentials of deleted managed providers without deleting user providers", async () => {
		const path = join(agentDir, "models.json");
		writeFileSync(path, JSON.stringify({ __inno_managed: true, providers: { custom: { apiKey: "user-key" } } }));
		await syncProvidersForSubagentsAsync(sampleConfig());
		await syncProvidersForSubagentsAsync({ ...sampleConfig(), providers: {} });
		const models = JSON.parse(readFileSync(path, "utf-8"));
		expect(models.providers).toEqual({ custom: { apiKey: "user-key" } });
		expect(readFileSync(path, "utf-8")).not.toContain("sk-test-1234");
	});

	it("leaves corrupt global models.json and settings.json untouched instead of clobbering them", async () => {
		mkdirSync(agentDir, { recursive: true });
		writeFileSync(join(agentDir, "models.json"), "{ invalid json");
		writeFileSync(join(agentDir, "settings.json"), "{ invalid json");

		await syncProvidersForSubagentsAsync(sampleConfig());

		expect(readFileSync(join(agentDir, "models.json"), "utf-8")).toBe("{ invalid json");
		expect(readFileSync(join(agentDir, "settings.json"), "utf-8")).toBe("{ invalid json");
	});

	it("removes only matching legacy copies on the first boot with subagents disabled", async () => {
		const path = join(agentDir, "models.json");
		const config = sampleConfig();
		const owned = config.providers.openai;
		const custom = { baseUrl: owned.baseUrl, apiKey: "manual", models: [] };
		writeFileSync(path, JSON.stringify({
			__inno_managed: true,
			providers: { openai: owned, custom, unknown: { apiKey: "user" } },
		}));
		config.providers.custom = { ...owned };
		await syncProvidersForSubagentsAsync(config, agentDir, false);
		expect(JSON.parse(readFileSync(path, "utf8")).providers).toEqual({ custom, unknown: { apiKey: "user" } });
		expect(readFileSync(path, "utf8")).not.toContain(owned.apiKey);
	});
});
