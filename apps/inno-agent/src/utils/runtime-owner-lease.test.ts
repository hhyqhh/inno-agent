import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	acquireRuntimeOwnerLease,
	parseLinuxProcStatStartTime,
	parseRuntimeOwnerLease,
	RUNTIME_OWNER_LEASE_FILENAME,
	RuntimeOwnerConflictError,
	serializeRuntimeOwnerLease,
} from "./runtime-owner-lease.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "inno-owner-lease-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await rm(dir, { recursive: true, force: true });
	}
});

describe("runtime-owner-lease", () => {
	it("parses Linux /proc/<pid>/stat starttime even when comm contains spaces and parens", () => {
		const tail = Array.from({ length: 25 }, (_, i) => (i === 19 ? "987654" : String(i)));
		const line = `4321 (node (worker 1)) S ${tail.slice(1).join(" ")}`;
		// tail[0] is field 3 (state); replace cleanly with explicit 20 fields.
		const fieldsAfterState = Array.from({ length: 20 }, (_, i) => (i === 18 ? "987654" : "0"));
		expect(parseLinuxProcStatStartTime(`4321 (node (worker 1)) S ${fieldsAfterState.join(" ")}`)).toBe("987654");
		expect(parseLinuxProcStatStartTime("broken-line")).toBeUndefined();
		expect(line).toContain("worker 1");
	});

	it("round-trips structured lease records and rejects malformed content", () => {
		const raw = serializeRuntimeOwnerLease({ pid: 4242, token: "tok-1", startToken: "boot-123" });
		expect(parseRuntimeOwnerLease(raw)).toEqual({
			format: "structured",
			pid: 4242,
			token: "tok-1",
			startToken: "boot-123",
		});
		expect(parseRuntimeOwnerLease(undefined)).toEqual({ format: "absent" });
		expect(parseRuntimeOwnerLease("4242\n")).toEqual({ format: "unreadable" });
		expect(parseRuntimeOwnerLease("not-a-pid\n{}")).toEqual({ format: "unreadable" });
		expect(parseRuntimeOwnerLease('4242\n{"schemaVersion":1,"pid":9999,"token":"x"}\n')).toEqual({
			format: "unreadable",
		});
	});

	it("blocks a second owner while the current PID is live and cleans up on release", async () => {
		const dir = await makeTempDir();
		const lease = await acquireRuntimeOwnerLease(dir, {
			pid: 1001,
			probeStartToken: async () => "start-a",
			isPidAlive: () => true,
		});

		await expect(
			acquireRuntimeOwnerLease(dir, {
				pid: 1002,
				probeStartToken: async (pid) => (pid === 1001 ? "start-a" : "start-b"),
				isPidAlive: () => true,
			}),
		).rejects.toMatchObject({
			name: "RuntimeOwnerConflictError",
			reason: "owner_alive",
			ownerPid: 1001,
		} satisfies Partial<RuntimeOwnerConflictError>);

		await lease.release();
		const second = await acquireRuntimeOwnerLease(dir, {
			pid: 1002,
			probeStartToken: async () => "start-b",
			isPidAlive: () => true,
		});
		expect(second.pid).toBe(1002);
		await second.release();
	});

	it("fails closed on unreadable lease files without deleting them", async () => {
		const dir = await makeTempDir();
		const leasePath = join(dir, RUNTIME_OWNER_LEASE_FILENAME);
		await writeFile(leasePath, "corrupted-content", "utf-8");

		await expect(acquireRuntimeOwnerLease(dir, { pid: 2001 })).rejects.toMatchObject({
			reason: "unreadable_lease",
		});
		expect(await readFile(leasePath, "utf-8")).toBe("corrupted-content");
	});

	it("reclaims leases for dead PIDs and mismatched startTokens (PID reuse), but refuses unknown probes", async () => {
		const dir = await makeTempDir();
		const leasePath = join(dir, RUNTIME_OWNER_LEASE_FILENAME);

		// 1. Dead PID -> reclaimed.
		await writeFile(leasePath, serializeRuntimeOwnerLease({ pid: 3001, token: "dead-tok", startToken: "s1" }), "utf-8");
		const deadReclaim = await acquireRuntimeOwnerLease(dir, {
			pid: 3002,
			probeStartToken: async () => "s2",
			isPidAlive: (pid) => pid !== 3001,
		});
		expect(deadReclaim.pid).toBe(3002);
		await deadReclaim.release();

		// 2. Live PID with mismatched startToken (PID reused) -> reclaimed.
		await writeFile(leasePath, serializeRuntimeOwnerLease({ pid: 3003, token: "reused-tok", startToken: "old-boot" }), "utf-8");
		const reusedReclaim = await acquireRuntimeOwnerLease(dir, {
			pid: 3004,
			probeStartToken: async (pid) => (pid === 3003 ? "new-boot" : "self-boot"),
			isPidAlive: () => true,
		});
		expect(reusedReclaim.pid).toBe(3004);
		await reusedReclaim.release();

		// 3. Live PID with unavailable probe (undefined) -> fail closed.
		await writeFile(leasePath, serializeRuntimeOwnerLease({ pid: 3005, token: "unknown-tok", startToken: "old-boot" }), "utf-8");
		await expect(
			acquireRuntimeOwnerLease(dir, {
				pid: 3006,
				probeStartToken: async () => undefined,
				isPidAlive: () => true,
			}),
		).rejects.toMatchObject({ reason: "owner_alive", ownerPid: 3005 });
	});

	it("never deletes a replacement lease belonging to a different token on release", async () => {
		const dir = await makeTempDir();
		const leasePath = join(dir, RUNTIME_OWNER_LEASE_FILENAME);
		const first = await acquireRuntimeOwnerLease(dir, {
			pid: 4001,
			probeStartToken: async () => "s1",
			isPidAlive: () => true,
		});
		const replacement = serializeRuntimeOwnerLease({ pid: 4002, token: "other-token", startToken: "s2" });
		await writeFile(leasePath, replacement, "utf-8");

		await first.release();
		expect(await readFile(leasePath, "utf-8")).toBe(replacement);
		first.releaseSync();
		expect(await readFile(leasePath, "utf-8")).toBe(replacement);
	});
});
