import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunRecordStore } from "./run-record-store.js";

describe("RunRecordStore containment and async limits", () => {
	let runsDir: string;
	let store: RunRecordStore;

	beforeEach(() => {
		runsDir = mkdtempSync(join(tmpdir(), "inno-run-record-store-"));
		store = new RunRecordStore(runsDir);
	});

	afterEach(async () => {
		await store.flush();
		rmSync(runsDir, { recursive: true, force: true });
	});

	it("returns valid run records and rejects path traversal runIds", async () => {
		const record = store.start({
			sessionId: "sess-1",
			workspaceId: "ws-1",
			command: "echo ok",
			cwd: runsDir,
		});

		expect((await store.get(record.id))?.id).toBe(record.id);

		store.appendOutput(record, "one\n\u001b[31mtwo\u001b[0m\n__INNO_RUN_DONE_123\nthree");
		expect(await store.getOutputTail(record, 2)).toBe("two\nthree");
		expect((await store.getLatestForSession("sess-1"))?.id).toBe(record.id);
		expect(await store.listForSession("other")).toEqual([]);

		// Plant an outside JSON file right at runsDir root where `<dateDir>/../outside.json` points.
		writeFileSync(join(runsDir, "outside.json"), JSON.stringify({ id: "outside" }));

		expect(await store.get("../outside")).toBeNull();
		expect(await store.get("..\\outside")).toBeNull();
		expect(await store.get("nested/run_123")).toBeNull();
		expect(await store.get("%2e%2e/outside")).toBeNull();
		expect(await store.get(".")).toBeNull();
		expect(await store.get("..")).toBeNull();
	});

	it("enforces per-run byte caps and flushes finished metadata asynchronously", async () => {
		const capped = new RunRecordStore(runsDir, { maxLogBytes: 10 });
		const record = capped.start({
			sessionId: "sess-cap",
			workspaceId: "ws-1",
			command: "seq 100",
			cwd: runsDir,
		});
		capped.appendOutput(record, "123456");
		capped.appendOutput(record, "789012"); // exceeds 10 bytes -> dropped
		capped.finish(record, { exitCode: 0 });
		await capped.flush();

		expect(await readFile(record.logPath, "utf-8")).toBe("123456");
		expect((await capped.get(record.id))?.outputBytes).toBe(6);
		expect((await capped.get(record.id))?.exitCode).toBe(0);
	});

	it("prunes daily run directories older than retentionDays", async () => {
		const oldDir = join(runsDir, "2020-01-01");
		const recentDir = join(runsDir, "2026-12-20");
		mkdirSync(oldDir, { recursive: true });
		mkdirSync(recentDir, { recursive: true });
		const retained = new RunRecordStore(runsDir, { retentionDays: 14 });
		const removed = await retained.pruneExpiredDirs(new Date("2026-12-27T00:00:00Z"));
		expect(removed).toBe(1);
		await expect(stat(oldDir)).rejects.toMatchObject({ code: "ENOENT" });
		expect((await stat(recentDir)).isDirectory()).toBe(true);
	});
});
