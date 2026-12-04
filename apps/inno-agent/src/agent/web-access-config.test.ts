import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ensureWebAccessConfigAsync,
	getWebAccessSettingsViewAsync,
	updateWebAccessSettingsAsync,
	WEB_ACCESS_CONFIG_FILE,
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
