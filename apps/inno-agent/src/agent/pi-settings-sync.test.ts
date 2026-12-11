import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyDefaultProviderTimeout, syncCodemodeDefaultTools } from "./pi-settings-sync.js";

describe("pi-settings-sync", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "inno-pi-settings-"));
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("sets default provider timeout without overwriting an existing explicit value", () => {
		applyDefaultProviderTimeout(agentDir, 600_000);
		const first = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(first.retry?.provider?.timeoutMs).toBe(600_000);

		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ retry: { provider: { timeoutMs: 120_000 } } }),
			"utf-8",
		);
		applyDefaultProviderTimeout(agentDir, 600_000);
		const second = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(second.retry?.provider?.timeoutMs).toBe(120_000);
	});

	it("toggles +codemode in defaultTools and deletes the key when empty", () => {
		syncCodemodeDefaultTools(agentDir, true);
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).defaultTools).toEqual(["+codemode"]);

		syncCodemodeDefaultTools(agentDir, false);
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).defaultTools).toBeUndefined();
	});
});
