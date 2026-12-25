import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RunRecordStore } from "./run-record-store.js";

describe("RunRecordStore containment", () => {
	let runsDir: string;
	let store: RunRecordStore;

	beforeEach(() => {
		runsDir = mkdtempSync(join(tmpdir(), "inno-run-record-store-"));
		store = new RunRecordStore(runsDir);
	});

	afterEach(() => {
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
});
