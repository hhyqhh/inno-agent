import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { syncProgressiveDefaultToolsAsync } from "./pi-runner.js";

function readSettings(dir: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(dir, "settings.json"), "utf-8")) as Record<string, unknown>;
}

function writeSettings(dir: string, settings: Record<string, unknown>): void {
	writeFileSync(join(dir, "settings.json"), JSON.stringify(settings), "utf-8");
}

describe("syncProgressiveDefaultToolsAsync codemode settings", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-codemode-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("creates defaultTools with +codemode when enabling with no settings file", async () => {
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		expect(readSettings(dir).defaultTools).toEqual(["+codemode"]);
	});

	it("appends +codemode to an existing adjust-form list", async () => {
		writeSettings(dir, { defaultTools: ["+grep", "-write"] });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		expect(readSettings(dir).defaultTools).toEqual(["+grep", "-write", "+codemode"]);
	});

	it("appends plain codemode to a plain-name list (forms cannot mix)", async () => {
		writeSettings(dir, { defaultTools: ["read", "bash"] });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		expect(readSettings(dir).defaultTools).toEqual(["read", "bash", "codemode"]);
	});

	it("is a no-op when already active", async () => {
		writeSettings(dir, { defaultTools: ["+codemode"] });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		expect(readSettings(dir).defaultTools).toEqual(["+codemode"]);
	});

	it("removes the managed entries when disabling and deletes an emptied key", async () => {
		writeSettings(dir, { defaultTools: ["+codemode"], retry: { provider: { timeoutMs: 600000 } } });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: false });
		const settings = readSettings(dir);
		expect(settings.defaultTools).toBeUndefined();
		expect(settings.retry).toEqual({ provider: { timeoutMs: 600000 } });
	});

	it("keeps other entries when disabling", async () => {
		writeSettings(dir, { defaultTools: ["+grep", "+codemode"] });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: false });
		expect(readSettings(dir).defaultTools).toEqual(["+grep"]);
	});

	it("is a no-op when disabling with nothing to remove", async () => {
		writeSettings(dir, { defaultTools: ["read"] });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: false });
		expect(readSettings(dir).defaultTools).toEqual(["read"]);
	});

	it("preserves a corrupt settings file instead of overwriting recovery evidence", async () => {
		writeFileSync(join(dir, "settings.json"), "{ not json", "utf-8");
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		expect(readFileSync(join(dir, "settings.json"), "utf-8")).toBe("{ not json");
	});

	it("round-trips enable → disable back to a clean file", async () => {
		await syncProgressiveDefaultToolsAsync(dir, { codemode: true });
		await syncProgressiveDefaultToolsAsync(dir, { codemode: false });
		expect(readSettings(dir).defaultTools).toBeUndefined();
	});
});
