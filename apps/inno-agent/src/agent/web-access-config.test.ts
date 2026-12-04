import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ensureWebAccessConfigAsync,
	getWebAccessSettingsView,
	getWebAccessSettingsViewAsync,
	readWebAccessConfig,
	updateWebAccessSettings,
	updateWebAccessSettingsAsync,
	WEB_ACCESS_CONFIG_FILE,
	WEB_ACCESS_PROVIDERS,
} from "./web-access-config.js";

describe("web-access-config async store", () => {
	let configDir: string;

	beforeEach(() => {
		configDir = mkdtempSync(join(tmpdir(), "inno-web-access-"));
	});

	afterEach(() => {
		rmSync(configDir, { recursive: true, force: true });
	});

	it("preserves concurrent credential updates and masks values on read", async () => {
		await Promise.all([
			updateWebAccessSettingsAsync(configDir, { provider: "tavily", values: { tavily: "tvly-secret-1234" } }),
			updateWebAccessSettingsAsync(configDir, { values: { brave: "bsa-secret-5678" } }),
		]);

		const view = await getWebAccessSettingsViewAsync(configDir);
		expect(view.defaultProvider).toBe("tavily");
		expect(view.providers.find((p) => p.id === "tavily")).toMatchObject({ configured: true, maskedValue: "****1234" });
		expect(view.providers.find((p) => p.id === "brave")).toMatchObject({ configured: true, maskedValue: "****5678" });

		const raw = JSON.parse(readFileSync(join(configDir, WEB_ACCESS_CONFIG_FILE), "utf-8"));
		expect(raw.tavilyApiKey).toBe("tvly-secret-1234");
		expect(raw.braveApiKey).toBe("bsa-secret-5678");
	});

	it("writes default web-search.json atomically with 0o600 and preserves corrupt or customized files", async () => {
		await ensureWebAccessConfigAsync(configDir);
		const configPath = join(configDir, WEB_ACCESS_CONFIG_FILE);
		expect(JSON.parse(readFileSync(configPath, "utf-8")).toolNames?.webSearch).toBe("web_research");
		if (process.platform !== "win32") {
			expect(statSync(configPath).mode & 0o777).toBe(0o600);
		}

		writeFileSync(configPath, "{ broken", "utf-8");
		await ensureWebAccessConfigAsync(configDir);
		expect(readFileSync(configPath, "utf-8")).toBe("{ broken");
	});
});

describe("web-access settings: keenable", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-web-access-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("lists keenable as a key provider whose key is optional", () => {
		const spec = WEB_ACCESS_PROVIDERS.find((p) => p.id === "keenable");
		expect(spec).toEqual({ id: "keenable", kind: "key", field: "keenableApiKey", keyOptional: true });
		const others = getWebAccessSettingsView(dir).providers.filter((p) => p.id !== "keenable");
		expect(others.every((p) => p.keyOptional === false)).toBe(true);
	});

	it("does not change the default provider", () => {
		writeFileSync(join(dir, WEB_ACCESS_CONFIG_FILE), JSON.stringify({ tavilyApiKey: "tvly-1234" }));
		const view = getWebAccessSettingsView(dir);
		expect(view.defaultProvider).toBe("auto");
		const keenable = view.providers.find((p) => p.id === "keenable");
		expect(keenable).toMatchObject({ configured: false, maskedValue: "", keyOptional: true });
	});

	it("stores, masks and clears keenableApiKey without touching other keys", () => {
		writeFileSync(join(dir, WEB_ACCESS_CONFIG_FILE), JSON.stringify({ tavilyApiKey: "tvly-1234" }));
		let view = updateWebAccessSettings(dir, { values: { keenable: "kn-secret-9876" } });
		expect(readWebAccessConfig(dir)).toEqual({ tavilyApiKey: "tvly-1234", keenableApiKey: "kn-secret-9876" });
		expect(view.providers.find((p) => p.id === "keenable")).toMatchObject({ configured: true, maskedValue: "****9876" });

		// A masked echo keeps the stored key.
		updateWebAccessSettings(dir, { values: { keenable: "****9876" } });
		expect(readWebAccessConfig(dir).keenableApiKey).toBe("kn-secret-9876");

		view = updateWebAccessSettings(dir, { values: { keenable: "" } });
		expect(readWebAccessConfig(dir)).toEqual({ tavilyApiKey: "tvly-1234" });
		expect(view.providers.find((p) => p.id === "keenable")?.configured).toBe(false);
	});

	it("can be picked as the default provider without a key", () => {
		const view = updateWebAccessSettings(dir, { provider: "keenable" });
		expect(view.defaultProvider).toBe("keenable");
		expect(readWebAccessConfig(dir)).toEqual({ provider: "keenable" });
	});
});
