import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDesktopLogger, redactDesktopText } from "./logger.js";

describe("electron/logger", () => {
	const tempDirs: string[] = [];

	function makeDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "inno-electron-logger-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("redacts secrets and OS home paths in desktop logs and error output", () => {
		const out = redactDesktopText(
			"Bearer tok_secret_12345 at /Users/bob/.innoagent-base/config.json?key=abc123456",
			"/Users/bob",
		);
		expect(out).not.toContain("tok_secret_12345");
		expect(out).not.toContain("/Users/bob");
		expect(out).not.toContain("abc123456");
		expect(out).toContain("~/.innoagent-base/config.json?key=[REDACTED]");
	});

	it("writes lazily, rotates on maxBytesPerFile, and sweeps expired/over-quota electron logs", async () => {
		const dir = makeDir();
		writeFileSync(join(dir, "electron-2026-05-01.log"), "old-expired\n");
		writeFileSync(join(dir, "server-2026-05-01.log"), "other-family\n");

		const log = createDesktopLogger({
			logDir: dir,
			maxBytesPerFile: 140,
			maxTotalBytes: 300,
			retentionDays: 14,
			now: () => new Date("2026-06-09T12:00:00.000Z"),
			homeDir: "/Users/bob",
		});

		for (let i = 0; i < 4; i++) {
			log.warn(`step ${i} token Bearer secret_token_${i}_999999`, { path: "/Users/bob/app.log" });
		}
		await log.flush();

		await expect.poll(() => readdirSync(dir).includes("electron-2026-05-01.log")).toBe(false);
		const files = readdirSync(dir);
		expect(files).toContain("server-2026-05-01.log");
		const electronFiles = files.filter((f) => f.startsWith("electron-2026-06-09"));
		expect(electronFiles.length).toBeGreaterThanOrEqual(2);
		const content = readFileSync(join(dir, electronFiles[0]), "utf-8");
		expect(content).not.toContain("secret_token_");
		expect(content).not.toContain("/Users/bob");
	});
});
