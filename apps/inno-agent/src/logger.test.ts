import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanupExpiredLogs,
	createAppLogger,
	DailyRotateStream,
	DEFAULT_LOG_RETENTION_DAYS,
	enforceLogQuota,
	getLogContext,
	resolveLogRetentionDays,
	runWithLogContext,
	sanitizeHomePath,
} from "./logger.js";

function createMemoryStream(): { stream: Writable; lines: () => string[]; entries: () => Array<Record<string, unknown>> } {
	const chunks: string[] = [];
	const stream = new Writable({
		write(chunk, _encoding, callback) {
			chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
			callback();
		},
	});
	return {
		stream,
		lines: () => chunks.join("").split("\n").filter(Boolean),
		entries: () => chunks.join("").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>),
	};
}

describe("logger", () => {
	const tempDirs: string[] = [];

	function makeTempDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "inno-logger-test-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("redacts top-level, nested, and header secrets", () => {
		const { stream, entries } = createMemoryStream();
		const log = createAppLogger({ stream, level: "debug" });

		log.warn(
			{
				apiKey: "sk-top-secret",
				config: { token: "tok-123", appSecret: "app-sec", safe: "visible" },
				headers: { authorization: "Bearer abc", "x-api-key": "key-xyz", "content-type": "application/json" },
			},
			"redaction check",
		);

		const [entry] = entries();
		expect(entry.apiKey).toBe("[REDACTED]");
		expect(entry.config).toEqual({ token: "[REDACTED]", appSecret: "[REDACTED]", safe: "visible" });
		expect(entry.headers).toEqual({
			authorization: "[REDACTED]",
			"x-api-key": "[REDACTED]",
			"content-type": "application/json",
		});
		expect(entry.msg).toBe("redaction check");
	});

	it("injects AsyncLocalStorage context without duplicating explicit fields", () => {
		const { stream, lines, entries } = createMemoryStream();
		const log = createAppLogger({ stream, level: "debug" });
		const child = log.child({ module: "test-mod" });

		runWithLogContext({ requestId: "req-1", channel: "feishu" }, () => {
			expect(getLogContext()).toEqual({ requestId: "req-1", channel: "feishu" });

			runWithLogContext({ sessionId: "sess-1", turnId: "turn-1", requestId: undefined }, () => {
				child.info({ extra: 1 }, "nested context");
				child.info({ requestId: "req-override" }, "explicit override");
			});
		});

		expect(getLogContext()).toBeUndefined();

		const rawLines = lines();
		const parsed = entries();
		expect(parsed).toHaveLength(2);
		expect(parsed[0]).toMatchObject({
			module: "test-mod",
			requestId: "req-1",
			channel: "feishu",
			sessionId: "sess-1",
			turnId: "turn-1",
			extra: 1,
		});
		expect(parsed[1]).toMatchObject({
			module: "test-mod",
			requestId: "req-override",
			channel: "feishu",
			sessionId: "sess-1",
			turnId: "turn-1",
		});
		// Ensure explicit field was not emitted twice in raw JSON
		expect(rawLines[1].match(/"requestId"/g)).toHaveLength(1);
	});

	it("sanitizes local home directory paths to ~", () => {
		expect(sanitizeHomePath("/Users/alice/project/file.ts", "/Users/alice")).toBe("~/project/file.ts");
		expect(sanitizeHomePath("/Users/alice", "/Users/alice")).toBe("~");
		expect(sanitizeHomePath("/Users/alice2/file.ts", "/Users/alice")).toBe("/Users/alice2/file.ts");
		expect(sanitizeHomePath("/tmp/other.ts", "/Users/alice")).toBe("/tmp/other.ts");
	});

	it("resolves LOG_RETENTION_DAYS with 30-day default and disable support", () => {
		expect(resolveLogRetentionDays(undefined)).toBe(DEFAULT_LOG_RETENTION_DAYS);
		expect(resolveLogRetentionDays("")).toBe(30);
		expect(resolveLogRetentionDays("invalid")).toBe(30);
		expect(resolveLogRetentionDays("14")).toBe(14);
		expect(resolveLogRetentionDays("0")).toBe(0);
		expect(resolveLogRetentionDays("-5")).toBe(0);
	});

	it("cleans up only expired server-YYYY-MM-DD.log files", async () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "server-2026-05-01.log"), "old\n");
		writeFileSync(join(dir, "server-2026-05-09.log"), "expired-by-1-day\n");
		writeFileSync(join(dir, "server-2026-05-10.log"), "boundary-keep\n");
		writeFileSync(join(dir, "server-2026-06-09.log"), "today\n");
		writeFileSync(join(dir, "notes.txt"), "unrelated\n");

		const removed = await cleanupExpiredLogs(dir, "2026-06-09", 30);
		expect(removed).toBe(2);

		const remaining = readdirSync(dir).sort();
		expect(remaining).toEqual(["notes.txt", "server-2026-05-10.log", "server-2026-06-09.log"]);
	});

	it("rotates daily and triggers async retention cleanup without throwing on stream error", async () => {
		const dir = makeTempDir();
		writeFileSync(join(dir, "server-2026-04-01.log"), "very-old\n");

		let current = new Date("2026-06-09T10:00:00.000Z");
		const rotateStream = new DailyRotateStream({
			resolveDir: () => dir,
			resolveRetentionDays: () => 30,
			now: () => current,
		});

		const log = createAppLogger({ stream: rotateStream, level: "info", withCaller: false });
		log.info("day 1");

		current = new Date("2026-06-10T01:00:00.000Z");
		log.info("day 2");

		await new Promise<void>((resolve) => rotateStream.end(() => resolve()));
		// Wait briefly for fire-and-forget async cleanup
		await expect.poll(() => readdirSync(dir).sort()).toEqual([
			"server-2026-06-09.log",
			"server-2026-06-10.log",
		]);
	});

	it("swallows directory creation errors gracefully via onStreamError", async () => {
		const dir = makeTempDir();
		const blockingFile = join(dir, "not-a-dir");
		writeFileSync(blockingFile, "x");

		const errors: Error[] = [];
		const rotateStream = new DailyRotateStream({
			resolveDir: () => join(blockingFile, "nested"),
			onStreamError: (err) => errors.push(err),
		});

		await new Promise<void>((resolve) => {
			rotateStream.write("hello\n", () => resolve());
		});
		expect(errors.length).toBeGreaterThan(0);
	});

	it("scrubs secrets inside error messages and omits caller stacks by default", () => {
		const { stream, entries } = createMemoryStream();
		const log = createAppLogger({ stream, level: "info" });

		log.error({ err: new Error("upstream rejected sk-proj-1234567890abcdef1234567890") }, "request failed");

		const [entry] = entries();
		expect(entry.caller).toBeUndefined();
		expect(JSON.stringify(entry)).not.toContain("sk-proj-1234567890");
		expect(JSON.stringify(entry)).toContain("[REDACTED]");
	});

	it("rotates same-day shards when maxBytesPerFile is exceeded and enforces maxTotalBytes per prefix", async () => {
		const dir = makeTempDir();
		// Unrelated prefix must never be touched by server quota enforcement.
		writeFileSync(join(dir, "channels-2026-06-08.log"), "x".repeat(500));

		const rotateStream = new DailyRotateStream({
			prefix: "server",
			resolveDir: () => dir,
			resolveRetentionDays: () => 30,
			resolveMaxBytesPerFile: () => 120,
			resolveMaxTotalBytes: () => 260,
			now: () => new Date("2026-06-09T10:00:00.000Z"),
		});

		const log = createAppLogger({ stream: rotateStream, level: "info", withCaller: false });
		for (let i = 0; i < 6; i++) {
			log.info({ seq: i, pad: "a".repeat(60) }, "size rotation check");
		}
		await rotateStream.flush();

		// Wait for both same-day shard creation and the stream's async quota sweep
		// rather than racing against it with a second manual enforceLogQuota call.
		await expect.poll(() => {
			const serverFiles = readdirSync(dir).filter((name) => /^server-2026-06-09(?:\.\d+)?\.log$/.test(name));
			const hasNumberedShard = serverFiles.some((name) => /^server-2026-06-09\.\d+\.log$/.test(name));
			const totalBytes = serverFiles.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
			return hasNumberedShard && totalBytes > 0 && totalBytes <= 260;
		}).toBe(true);
		expect(readdirSync(dir)).toContain("channels-2026-06-08.log");

		// Deterministic unit check for enforceLogQuota itself: deletes oldest shards
		// first, preserves the active shard, and leaves unrelated prefixes intact.
		const quotaDir = makeTempDir();
		writeFileSync(join(quotaDir, "channels-2026-06-08.log"), "x".repeat(500));
		writeFileSync(join(quotaDir, "server-2026-06-09.log"), "a".repeat(120));
		writeFileSync(join(quotaDir, "server-2026-06-09.1.log"), "b".repeat(120));
		writeFileSync(join(quotaDir, "server-2026-06-09.2.log"), "c".repeat(120));

		const removed = await enforceLogQuota(quotaDir, 200, "server", "server-2026-06-09.2.log");
		expect(removed).toBe(2);
		expect(readdirSync(quotaDir).sort()).toEqual([
			"channels-2026-06-08.log",
			"server-2026-06-09.2.log",
		]);
	});

	it("protects Pino reserved envelope keys from being overwritten by payload objects", () => {
		const { stream, lines, entries } = createMemoryStream();
		const log = createAppLogger({ stream, level: "info" });

		log.info({ level: "xhigh", pid: 99999, time: "fake", hostname: "other", msg: "inner" }, "outer message");
		log.info({ msg: "solo-msg-only", level: "high" });

		const rawLines = lines();
		const parsed = entries();
		expect(parsed).toHaveLength(2);

		// First entry: numeric level, process pid, and outer msg stay intact; colliding keys are renamed.
		expect(parsed[0].level).toBe(30);
		expect(parsed[0].pid).toBe(process.pid);
		expect(parsed[0].msg).toBe("outer message");
		expect(parsed[0].payloadLevel).toBe("xhigh");
		expect(parsed[0].payloadPid).toBe(99999);
		expect(parsed[0].payloadTime).toBe("fake");
		expect(parsed[0].payloadHostname).toBe("other");
		expect(parsed[0].payloadMsg).toBe("inner");
		expect(rawLines[0].match(/"level":/g)).toHaveLength(1);
		expect(rawLines[0].match(/"pid":/g)).toHaveLength(1);
		expect(rawLines[0].match(/"msg":/g)).toHaveLength(1);

		// Second entry: solo { msg } without a message string still sets msg normally, while level is protected.
		expect(parsed[1].level).toBe(30);
		expect(parsed[1].msg).toBe("solo-msg-only");
		expect(parsed[1].payloadLevel).toBe("high");
	});
});
