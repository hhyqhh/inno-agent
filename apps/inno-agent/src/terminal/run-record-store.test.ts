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

	it("returns valid run records and rejects path traversal runIds", () => {
		const record = store.start({
			sessionId: "sess-1",
			workspaceId: "ws-1",
			command: "echo ok",
			cwd: runsDir,
		});

		expect(store.get(record.id)?.id).toBe(record.id);

		// Plant an outside JSON file right at runsDir root where `<dateDir>/../outside.json` points.
		writeFileSync(join(runsDir, "outside.json"), JSON.stringify({ id: "outside" }));

		expect(store.get("../outside")).toBeNull();
		expect(store.get("..\\outside")).toBeNull();
		expect(store.get("nested/run_123")).toBeNull();
		expect(store.get("%2e%2e/outside")).toBeNull();
		expect(store.get(".")).toBeNull();
		expect(store.get("..")).toBeNull();
	});
});
