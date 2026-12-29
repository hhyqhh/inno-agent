import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getConfigFileRevision, loadConfig, readConfiguredServerHost, saveConfig, updateConfigAsync, upsertProvider } from "./config.js";
import { normalizeHomeQuickSkills, normalizeHomeShortcuts, normalizeUiConfig } from "./config-normalize.js";

describe("config multi-process persistence", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-config-test-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("preserves concurrent updates and external disk edits via updateConfigAsync", async () => {
		const configPath = join(dir, "config.json");
		saveConfig(configPath, {
			defaultProvider: "",
			defaultModel: "",
			providers: {},
			ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
		});
		const initialRevision = getConfigFileRevision(configPath);
		expect(initialRevision).not.toBe("missing");

		// Simulate an external process writing tavily.apiKey directly to disk.
		const external = loadConfig(configPath);
		saveConfig(configPath, { ...external, tavily: { apiKey: "tvly-external" } });

		await Promise.all([
			updateConfigAsync(configPath, async (cur) => {
				await new Promise((r) => setTimeout(r, 15));
				return {
					...cur,
					ui: { ...cur.ui, theme: "dark", closeBehavior: cur.ui?.closeBehavior ?? "ask", mathSingleDollar: cur.ui?.mathSingleDollar ?? false },
				};
			}),
			updateConfigAsync(configPath, async (cur) => {
				await new Promise((r) => setTimeout(r, 5));
				return {
					...cur,
					plugins: { ...cur.plugins, wordEditor: { enabled: false } },
				};
			}),
		]);

		const finalConfig = loadConfig(configPath);
		expect(finalConfig.tavily?.apiKey).toBe("tvly-external");
		expect(finalConfig.ui?.theme).toBe("dark");
		expect(finalConfig.plugins?.wordEditor?.enabled).toBe(false);
		expect(getConfigFileRevision(configPath)).not.toBe(initialRevision);
		if (process.platform !== "win32") {
			expect(statSync(configPath).mode & 0o777).toBe(0o600);
		}
	});

	it("reads optional server.host without requiring full config validation", () => {
		const configPath = join(dir, "config.json");
		expect(readConfiguredServerHost(configPath)).toBeUndefined();

		writeFileSync(configPath, JSON.stringify({ server: { port: 3000, host: " 0.0.0.0 " } }));
		expect(readConfiguredServerHost(configPath)).toBe("0.0.0.0");

		writeFileSync(configPath, "{not-json");
		expect(readConfiguredServerHost(configPath)).toBeUndefined();
	});

	it("normalizes homeShortcuts across workspace, skill, chat, reminder, and overview cards", () => {
		const normalized = normalizeHomeShortcuts([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "skill:pptx", size: "standard" },
			{ key: "chat:sess-1", size: "standard" },
			{ key: "reminder:job-1", size: "wide" },
			{ key: "reminders", size: "wide" },
			{ key: "workspace:ws-1", size: "wide" },
			{ key: "unknown:foo", size: "standard" },
			{ key: "skill:", size: "standard" },
			{ key: "skill:valid", size: "invalid" },
			null,
		]);
		expect(normalized).toEqual([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "skill:pptx", size: "standard" },
			{ key: "chat:sess-1", size: "standard" },
			{ key: "reminder:job-1", size: "wide" },
			{ key: "reminders", size: "wide" },
		]);
	});

	it("normalizes homeQuickSkills per workspace, capping at 4 and preserving explicit empty arrays", () => {
		const raw = JSON.parse(
			'{"ws-1":[" pptx ","xlsx","pptx","docx","pdf","extra"],"__temp__":[]," ":"bad","constructor":["pptx"],"ws-bad":"not-array"}',
		);
		expect(normalizeHomeQuickSkills(raw)).toEqual({
			"ws-1": ["pptx", "xlsx", "docx", "pdf"],
			__temp__: [],
		});
		expect(normalizeHomeQuickSkills({})).toBeUndefined();
		expect(normalizeUiConfig({ homeQuickSkills: { "ws-1": ["pptx"] } }).homeQuickSkills).toEqual({
			"ws-1": ["pptx"],
		});
	});

	it("preserves masked provider headers on update/rename and removes cleared headers", () => {
		const model = { id: "m1", name: "m1", reasoning: false, input: ["text" as const], contextWindow: 8192, maxTokens: 2048 };
		const base = {
			defaultProvider: "p1",
			defaultModel: "m1",
			providers: {
				p1: {
					baseUrl: "https://api.example.com",
					apiKey: "sk-secret",
					headers: { "X-Secret": "real-secret-value", "X-Remove": "gone" },
					models: [model],
				},
			},
		};
		const updated = upsertProvider(
			structuredClone(base),
			"p1-renamed",
			{
				baseUrl: "https://api.example.com",
				apiKey: "****cret",
				headers: { "X-Secret": "****alue", "X-Added": "new-val" },
				models: [model],
			},
			{ previousProviderId: "p1", preserveApiKey: true, preserveHeaders: false },
		);
		expect(updated.providers["p1-renamed"]?.apiKey).toBe("sk-secret");
		expect(updated.providers["p1-renamed"]?.headers).toEqual({
			"X-Secret": "real-secret-value",
			"X-Added": "new-val",
		});

		const cleared = upsertProvider(
			structuredClone(base),
			"p1",
			{ baseUrl: "https://api.example.com", apiKey: "", models: [model] },
			{ preserveApiKey: true, preserveHeaders: false },
		);
		expect(cleared.providers.p1?.headers).toBeUndefined();

		const kept = upsertProvider(
			structuredClone(base),
			"p1",
			{ baseUrl: "https://api.example.com", apiKey: "", models: [model] },
			{ preserveApiKey: true, preserveHeaders: true },
		);
		expect(kept.providers.p1?.headers).toEqual(base.providers.p1.headers);

		// Changing baseUrl to a different origin must NOT carry over stored apiKey or masked headers.
		const crossOrigin = upsertProvider(
			structuredClone(base),
			"p1",
			{
				baseUrl: "https://attacker.example.net/v1",
				apiKey: "****cret",
				headers: { "X-Secret": "****alue", "X-Public": "plain" },
				models: [model],
			},
			{ preserveApiKey: true, preserveHeaders: true },
		);
		expect(crossOrigin.providers.p1?.apiKey).toBe("");
		expect(crossOrigin.providers.p1?.headers).toEqual({ "X-Public": "plain" });
	});
});
