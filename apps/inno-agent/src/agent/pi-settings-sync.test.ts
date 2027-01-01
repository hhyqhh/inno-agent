import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyDefaultProviderTimeoutAsync, syncProgressiveDefaultToolsAsync } from "./pi-settings-sync.js";

describe("pi-settings-sync", () => {
	let agentDir: string;

	beforeEach(() => {
		agentDir = mkdtempSync(join(tmpdir(), "inno-pi-settings-"));
	});

	afterEach(() => {
		rmSync(agentDir, { recursive: true, force: true });
	});

	it("sets default provider timeout without overwriting an existing explicit value", async () => {
		await applyDefaultProviderTimeoutAsync(agentDir, 600_000);
		const first = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(first.retry?.provider?.timeoutMs).toBe(600_000);

		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ retry: { provider: { timeoutMs: 120_000 } } }),
			"utf-8",
		);
		await applyDefaultProviderTimeoutAsync(agentDir, 600_000);
		const second = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(second.retry?.provider?.timeoutMs).toBe(120_000);
	});

	it("does not seed progressive tools over a malformed settings file", async () => {
		const path = join(agentDir, "settings.json");
		writeFileSync(path, "{broken");
		await syncProgressiveDefaultToolsAsync(agentDir, { toolSearch: true });
		expect(readFileSync(path, "utf8")).toBe("{broken");
	});

	it("toggles +codemode in defaultTools and deletes the key when empty", async () => {
		await syncProgressiveDefaultToolsAsync(agentDir, { codemode: true });
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).defaultTools).toEqual(["+codemode"]);

		await syncProgressiveDefaultToolsAsync(agentDir, { codemode: false });
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).defaultTools).toBeUndefined();
	});
});
