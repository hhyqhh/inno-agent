import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	appendJsonl,
	appendJsonlAsync,
	flushAllJsonWrites,
	flushJsonWrite,
	getFileRevision,
	getFileRevisionAsync,
	readJson,
	readJsonAsync,
	readJsonl,
	readJsonlAsync,
	readJsonlTail,
	readTextAsync,
	scheduleJsonUpdate,
	scheduleJsonWrite,
	updateJsonLockedAsync,
	withFileLockAsync,
	writeJson,
	writeJsonAsync,
	writeTextAsync,
} from "./file-store.js";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "inno-filestore-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("asynchronous readers", () => {
	it("uses defaults for missing files and malformed JSON", async () => {
		expect(await readTextAsync(join(dir, "missing"), "default")).toBe("default");
		expect(await readJsonAsync(join(dir, "missing"), { fallback: true })).toEqual({ fallback: true });
		writeFileSync(join(dir, "broken.json"), "not JSON");
		expect(await readJsonAsync(join(dir, "broken.json"), [])).toEqual([]);
	});
	it("reads JSON and skips malformed JSONL records without losing valid entries", async () => {
		writeJson(join(dir, "valid.json"), { value: "你好" });
		expect(await readJsonAsync(join(dir, "valid.json"), {})).toEqual({ value: "你好" });
		writeFileSync(join(dir, "records.jsonl"), '{"n":1}\ninvalid\n{"n":2}\n');
		expect(await readJsonlAsync(join(dir, "records.jsonl"))).toEqual([{ n: 1 }, { n: 2 }]);
	});
});

describe("appendJsonl rotation", () => {
	it("appends without rotation when maxBytes is not set", () => {
		const file = join(dir, "log.jsonl");
		appendJsonl(file, { n: 1 });
		appendJsonl(file, { n: 2 });
		expect(readJsonl<{ n: number }>(file).map((r) => r.n)).toEqual([1, 2]);
		expect(readdirSync(dir)).toEqual(["log.jsonl"]);
	});

	it("rolls the file to a timestamped archive once it exceeds maxBytes", () => {
		const file = join(dir, "log.jsonl");
		const record = { payload: "x".repeat(100) };
		appendJsonl(file, record);
		appendJsonl(file, record);
		// File now holds ~230 bytes; a maxBytes below that must trigger rotation
		// before the next append.
		appendJsonl(file, record, { maxBytes: 200 });

		const archives = readdirSync(dir).filter((f) => f.endsWith(".archive"));
		expect(archives).toHaveLength(1);
		expect(archives[0]).toMatch(/^log\.jsonl\..*\.archive$/);
		// The archive holds the pre-rotation content; the live file holds the new record.
		expect(readJsonl<{ payload: string }>(join(dir, archives[0]))).toHaveLength(2);
		expect(readJsonl<{ payload: string }>(file)).toHaveLength(1);
	});

	it("does not rotate while the file is still below maxBytes", () => {
		const file = join(dir, "log.jsonl");
		appendJsonl(file, { n: 1 }, { maxBytes: 1024 * 1024 });
		appendJsonl(file, { n: 2 }, { maxBytes: 1024 * 1024 });
		expect(readdirSync(dir).filter((f) => f.endsWith(".archive"))).toHaveLength(0);
		expect(readJsonl<{ n: number }>(file)).toHaveLength(2);
	});
});

describe("readJsonlTail", () => {
	it("returns empty array for a missing file", () => {
		expect(readJsonlTail(join(dir, "nope.jsonl"), 1024)).toEqual([]);
	});

	it("reads everything when the file is smaller than maxBytes", () => {
		const file = join(dir, "small.jsonl");
		appendJsonl(file, { n: 1 });
		appendJsonl(file, { n: 2 });
		expect(readJsonlTail<{ n: number }>(file, 1024 * 1024).map((r) => r.n)).toEqual([1, 2]);
	});

	it("reads only the tail and drops the possibly-partial first line", () => {
		const file = join(dir, "big.jsonl");
		for (let n = 0; n < 50; n++) {
			appendJsonl(file, { n, pad: "y".repeat(50) });
		}
		const tail = readJsonlTail<{ n: number }>(file, 400);
		expect(tail.length).toBeGreaterThan(0);
		expect(tail.length).toBeLessThan(50);
		// Every returned record is intact (the partial line was dropped) and
		// they are the newest records in original order.
		expect(tail[tail.length - 1].n).toBe(49);
		expect(tail.map((r) => r.n)).toEqual([...tail.map((r) => r.n)].sort((a, b) => a - b));
	});

	it("skips malformed lines without failing the whole read", () => {
		const file = join(dir, "mixed.jsonl");
		writeFileSync(file, '{"n":1}\nnot json\n{"n":2}\n', "utf-8");
		expect(readJsonlTail<{ n: number }>(file, 1024).map((r) => r.n)).toEqual([1, 2]);
	});
});

describe("writeJson mode option", () => {
	it.skipIf(process.platform === "win32")("writes secret files with 0o600 and fixes pre-existing 0644 files", () => {
		const file = join(dir, "secret.json");

		writeJson(file, { key: "v1" }, { mode: 0o600 });
		expect(statSync(file).mode & 0o777).toBe(0o600);

		// Simulate a file written before the mode option existed.
		writeFileSync(file, "{}", "utf-8");
		chmodSync(file, 0o644);
		writeJson(file, { key: "v2" }, { mode: 0o600 });
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	it("leaves permissions alone when no mode is given", () => {
		const file = join(dir, "plain.json");
		writeJson(file, { a: 1 });
		expect(readJson(file, null)).toEqual({ a: 1 });
	});
});

describe("serialized async JSON writes", () => {
	it("coalesces bursts of scheduleJsonWrite calls and persists the latest snapshot", async () => {
		const file = join(dir, "coalesced.json");
		for (let i = 1; i <= 20; i++) {
			void scheduleJsonWrite(file, { version: i });
		}
		await flushJsonWrite(file);
		expect(await readJsonAsync(file, null)).toEqual({ version: 20 });
		expect(readdirSync(dir)).toEqual(["coalesced.json"]);
	});

	it("serializes concurrent writeJsonAsync calls on the same file without .tmp races", async () => {
		const file = join(dir, "concurrent.json");
		await Promise.all([
			writeJsonAsync(file, { step: 1 }),
			writeJsonAsync(file, { step: 2 }),
			writeJsonAsync(file, { step: 3 }),
		]);
		await flushAllJsonWrites();
		expect(await readJsonAsync(file, null)).toEqual({ step: 3 });
		expect(readdirSync(dir)).toEqual(["concurrent.json"]);
	});

	it("awaits the follow-up drain when scheduleJsonWrite runs during an active writeJsonAsync", async () => {
		const file = join(dir, "followup.json");
		const explicit = writeJsonAsync(file, { version: 1 });
		const scheduled = scheduleJsonWrite(file, { version: 2 });
		await Promise.all([explicit, scheduled]);
		expect(await readJsonAsync(file, null)).toEqual({ version: 2 });
	});

	it("handles concurrent writeTextAsync calls on the same file without .tmp collisions", async () => {
		const file = join(dir, "concurrent.txt");
		await Promise.all(
			Array.from({ length: 12 }, (_, idx) => writeTextAsync(file, `payload-${idx}`)),
		);
		const content = await readTextAsync(file);
		expect(content).toMatch(/^payload-\d+$/);
		expect(readdirSync(dir)).toEqual(["concurrent.txt"]);
	});

	it("refuses to replace corrupt JSON during both queued and locked updates", async () => {
		const file = join(dir, "broken.json");
		const raw = '{"partial":"private marker"';
		writeFileSync(file, raw);
		let runs = 0;
		const update = () => ({ count: ++runs });
		await expect(updateJsonLockedAsync(file, { count: 0 }, update)).rejects.toThrow(/invalid JSON/i);
		await scheduleJsonUpdate(file, { count: 0 }, update);
		await flushJsonWrite(file);
		expect(readFileSync(file, "utf8")).toBe(raw);
		expect(runs).toBe(0);
	});

	it("merges scheduleJsonUpdate onto the latest on-disk JSON so external process writes are preserved", async () => {
		const file = join(dir, "channels.json");
		// Simulate another process having already written s1 and s2 to disk.
		writeJson(file, {
			s1: { channels: ["web"], origin: "web" },
			s2: { channels: ["scheduler"], origin: "scheduler" },
		});
		let persisted: Record<string, unknown> | undefined;
		void scheduleJsonUpdate<Record<string, unknown>>(
			file,
			{},
			(disk) => ({ ...disk, s3: { channels: ["scheduler"], origin: "scheduler" } }),
			(merged) => { persisted = merged; },
		);
		void scheduleJsonUpdate<Record<string, unknown>>(
			file,
			{},
			(disk) => ({ ...disk, s4: { channels: ["web"], origin: "web" } }),
		);
		await flushJsonWrite(file);
		const expected = {
			s1: { channels: ["web"], origin: "web" },
			s2: { channels: ["scheduler"], origin: "scheduler" },
			s3: { channels: ["scheduler"], origin: "scheduler" },
			s4: { channels: ["web"], origin: "web" },
		};
		expect(await readJsonAsync(file, {})).toEqual(expected);
		expect(persisted).toEqual(expected);
		expect(readdirSync(dir)).toEqual(["channels.json"]);
	});
});

describe("cross-process file lock and locked updates", () => {
	it("enforces mutual exclusion in withFileLockAsync and cleans up lockfiles", async () => {
		const file = join(dir, "locked.json");
		let active = 0;
		let maxConcurrent = 0;
		const order: string[] = [];

		await Promise.all([
			withFileLockAsync(file, async () => {
				active++;
				maxConcurrent = Math.max(maxConcurrent, active);
				order.push("start-1");
				await new Promise((r) => setTimeout(r, 25));
				order.push("end-1");
				active--;
			}, { retryDelayMs: 5 }),
			withFileLockAsync(file, async () => {
				active++;
				maxConcurrent = Math.max(maxConcurrent, active);
				order.push("start-2");
				await new Promise((r) => setTimeout(r, 25));
				order.push("end-2");
				active--;
			}, { retryDelayMs: 5 }),
		]);

		expect(maxConcurrent).toBe(1);
		expect(order[1]).toBe(order[0] === "start-1" ? "end-1" : "end-2");
		expect(readdirSync(dir)).toEqual([]);
	});

	it("reclaims stale orphaned lockfiles past staleMs", async () => {
		const file = join(dir, "stale.json");
		const lockFile = `${file}.lock`;
		writeFileSync(lockFile, JSON.stringify({ pid: 999999, token: "orphan", createdAt: 0 }), "utf-8");
		const oldTime = new Date(Date.now() - 10_000);
		utimesSync(lockFile, oldTime, oldTime);

		const value = await withFileLockAsync(file, async () => "acquired", {
			staleMs: 500,
			timeoutMs: 2_000,
			retryDelayMs: 5,
		});
		expect(value).toBe("acquired");
		expect(readdirSync(dir)).toEqual([]);
	});

	it("serializes updateJsonLockedAsync so concurrent updaters preserve all keys and updates file revision", async () => {
		const file = join(dir, "state.json");
		expect(getFileRevision(file)).toBe("missing");
		expect(await getFileRevisionAsync(file)).toBe("missing");

		writeJson(file, { external: "keep" });
		const revBefore = getFileRevision(file);
		expect(revBefore).not.toBe("missing");

		await Promise.all([
			updateJsonLockedAsync<Record<string, unknown>>(file, {}, async (cur) => {
				await new Promise((r) => setTimeout(r, 15));
				return { ...cur, alpha: 1 };
			}, { mode: 0o600 }),
			updateJsonLockedAsync<Record<string, unknown>>(file, {}, async (cur) => {
				await new Promise((r) => setTimeout(r, 10));
				return { ...cur, beta: 2 };
			}, { mode: 0o600 }),
		]);

		const saved = await readJsonAsync<Record<string, unknown>>(file, {});
		expect(saved).toEqual({ external: "keep", alpha: 1, beta: 2 });
		expect(await getFileRevisionAsync(file)).not.toBe(revBefore);
		if (process.platform !== "win32") {
			expect(statSync(file).mode & 0o777).toBe(0o600);
		}
		expect(readdirSync(dir)).toEqual(["state.json"]);
	});

	it("serializes writeJsonAsync and scheduleJsonWrite against an active cross-process file lock", async () => {
		const file = join(dir, "locked-write.json");
		const timeline: string[] = [];

		await withFileLockAsync(file, async () => {
			timeline.push("lock-enter");
			const pendingWrite = writeJsonAsync(file, { source: "writeJsonAsync" }).then(() => {
				timeline.push("writeJsonAsync-done");
			});
			await new Promise((r) => setTimeout(r, 30));
			timeline.push("lock-exit");
			// pendingWrite must remain blocked behind the active file lock until we return.
			expect(timeline).toEqual(["lock-enter", "lock-exit"]);
			void pendingWrite;
		}, { retryDelayMs: 5 });

		await flushJsonWrite(file);
		expect(timeline).toEqual(["lock-enter", "lock-exit", "writeJsonAsync-done"]);
		expect(await readJsonAsync(file, null)).toEqual({ source: "writeJsonAsync" });

		const scheduledTimeline: string[] = [];
		let scheduledPromise!: Promise<void>;
		await withFileLockAsync(file, async () => {
			scheduledTimeline.push("lock-enter");
			scheduledPromise = scheduleJsonWrite(file, { source: "scheduleJsonWrite" }).then(() => {
				scheduledTimeline.push("scheduleJsonWrite-done");
			});
			await new Promise((r) => setTimeout(r, 30));
			scheduledTimeline.push("lock-exit");
			expect(scheduledTimeline).toEqual(["lock-enter", "lock-exit"]);
		}, { retryDelayMs: 5 });

		await scheduledPromise;
		expect(scheduledTimeline).toEqual(["lock-enter", "lock-exit", "scheduleJsonWrite-done"]);
		expect(await readJsonAsync(file, null)).toEqual({ source: "scheduleJsonWrite" });
	});

	it("preserves mutual exclusion when multiple waiters race to reclaim a stale lock", async () => {
		const file = join(dir, "stale-race.json");
		const lockFile = `${file}.lock`;
		writeFileSync(lockFile, JSON.stringify({ pid: 999999, token: "orphan", createdAt: 0 }), "utf-8");
		const oldTime = new Date(Date.now() - 10_000);
		utimesSync(lockFile, oldTime, oldTime);

		let active = 0;
		let maxConcurrent = 0;
		await Promise.all(
			Array.from({ length: 4 }, () =>
				withFileLockAsync(file, async () => {
					active += 1;
					maxConcurrent = Math.max(maxConcurrent, active);
					await new Promise((r) => setTimeout(r, 20));
					active -= 1;
				}, { staleMs: 500, timeoutMs: 2_000, retryDelayMs: 5 }),
			),
		);
		expect(maxConcurrent).toBe(1);
		expect(readdirSync(dir)).toEqual([]);
	});

	it("writes compact single-line JSON when compact: true while keeping pretty default", async () => {
		const prettyFile = join(dir, "pretty.json");
		const compactSync = join(dir, "compact-sync.json");
		const compactAsync = join(dir, "compact-async.json");
		const compactSched = join(dir, "compact-sched.json");
		const compactUpd = join(dir, "compact-upd.json");
		const compactLocked = join(dir, "compact-locked.json");

		writeJson(prettyFile, { a: 1, b: [2, 3] });
		writeJson(compactSync, { a: 1, b: [2, 3] }, { compact: true });
		await writeJsonAsync(compactAsync, { a: 1, b: [2, 3] }, { compact: true });
		await scheduleJsonWrite(compactSched, { a: 1, b: [2, 3] }, { compact: true });
		await scheduleJsonUpdate(compactUpd, { a: 0 }, (cur) => ({ ...cur, a: 1, b: [2, 3] }), undefined, { compact: true });
		await updateJsonLockedAsync(compactLocked, { a: 0 }, (cur) => ({ ...cur, a: 1, b: [2, 3] }), { compact: true });

		expect(readFileSync(prettyFile, "utf-8")).toContain("\n  \"a\": 1");
		for (const file of [compactSync, compactAsync, compactSched, compactUpd, compactLocked]) {
			const raw = readFileSync(file, "utf-8");
			expect(raw.trim().includes("\n")).toBe(false);
			expect(JSON.parse(raw)).toEqual({ a: 1, b: [2, 3] });
		}
	});

	it("prunes rotated JSONL .archive siblings by maxArchives and maxArchiveAgeMs", async () => {
		const syncLog = join(dir, "sync.jsonl");
		for (let i = 0; i < 8; i++) {
			appendJsonl(syncLog, { i, pad: "x".repeat(40) }, { maxBytes: 20, maxArchives: 2 });
		}
		const syncArchives = readdirSync(dir).filter((name) => name.startsWith("sync.jsonl.") && name.endsWith(".archive"));
		expect(syncArchives).toHaveLength(2);

		const asyncLog = join(dir, "async.jsonl");
		const staleArchive = join(dir, "async.jsonl.2020-01-01T00-00-00-000Z-aaaaaa.archive");
		writeFileSync(staleArchive, "{\"old\":true}\n", "utf-8");
		const oldTime = new Date(Date.now() - 86_400_000 * 10);
		utimesSync(staleArchive, oldTime, oldTime);

		for (let i = 0; i < 7; i++) {
			await appendJsonlAsync(asyncLog, { i, pad: "y".repeat(40) }, {
				maxBytes: 20,
				maxArchiveAgeMs: 86_400_000,
			});
		}
		const asyncArchives = readdirSync(dir).filter((name) => name.startsWith("async.jsonl.") && name.endsWith(".archive"));
		expect(asyncArchives).toHaveLength(5);
		expect(asyncArchives.some((name) => name.includes("2020-01-01"))).toBe(false);
	});

	it("immediately reclaims a lock owned by a dead PID even before staleMs expires", async () => {
		const file = join(dir, "dead-pid.json");
		const lockFile = `${file}.lock`;
		// PID 2147483647 is guaranteed non-existent; mtime is fresh (now).
		writeFileSync(lockFile, JSON.stringify({ pid: 2147483647, token: "dead-proc", createdAt: Date.now() }), "utf-8");

		const started = Date.now();
		const value = await withFileLockAsync(file, async () => "reclaimed-fast", {
			staleMs: 60_000,
			timeoutMs: 3_000,
			retryDelayMs: 5,
		});
		expect(value).toBe("reclaimed-fast");
		expect(Date.now() - started).toBeLessThan(2_000);
		expect(readdirSync(dir)).toEqual([]);
	});

	it("preserves FIFO ordering when scheduleJsonWrite is followed by scheduleJsonUpdate", async () => {
		const file = join(dir, "fifo.json");
		void scheduleJsonWrite(file, { a: 1 });
		void scheduleJsonUpdate<Record<string, number>>(file, {}, (disk) => ({ ...disk, b: 2 }));
		await flushJsonWrite(file);
		expect(await readJsonAsync(file, {})).toEqual({ a: 1, b: 2 });
	});
});
