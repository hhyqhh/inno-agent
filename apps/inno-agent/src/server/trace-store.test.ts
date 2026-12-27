import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamEventEnvelope } from "../chat/stream-registry.js";
import type { SessionMessageSummary } from "../shared/session-model.js";
import {
	clearSessionTraces,
	clearSessionTracesAsync,
	getTraceCacheStatsForTests,
	MAX_CACHED_TRACE_SESSIONS,
	mergeSessionTraces,
	mergeSessionTracesAsync,
	readSessionTracesAsync,
	recordSessionTrace,
	resetTraceStoreForTests,
	traceMetadataPath,
	traceSessionPath,
	traceShardDir,
} from "./trace-store.js";
import { flushAllJsonWrites, readJson, writeJson } from "../storage/file-store.js";

let dataDir: string;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "inno-traces-"));
	resetTraceStoreForTests();
});

afterEach(async () => {
	await flushAllJsonWrites();
	resetTraceStoreForTests();
	rmSync(dataDir, { recursive: true, force: true });
});

function envelope(eventId: number, event: Record<string, unknown>): StreamEventEnvelope {
	return {
		eventId,
		sessionId: "session-1",
		turnId: "turn-1",
		clientRequestId: "request-1",
		traceId: "turn-1",
		occurredAt: `2026-09-01T00:00:0${eventId}.000Z`,
		event: { type: event.type as string, ...event },
	};
}

describe("session UI trace sidecar", () => {
	it("persists normalized events into compact per-session shards and merges them by assistant message id", async () => {
		recordSessionTrace(dataDir, "session-1", {
			assistantIndex: 1,
			assistantMessageId: "assistant-entry",
			startedAt: "2026-09-01T00:00:00.000Z",
			finishedAt: "2026-09-01T00:00:03.000Z",
			events: [envelope(1, { type: "thinking_start" }), envelope(2, { type: "thinking_end" })],
		});

		const messages: SessionMessageSummary[] = [
			{ role: "user", content: "hello", timestamp: 1 },
			{ role: "assistant", content: "answer", timestamp: 2, entryId: "assistant-entry" },
		];
		const merged = mergeSessionTraces(dataDir, "session-1", messages);

		expect(merged[0]?.traceEvents).toBeUndefined();
		expect(merged[1]).toMatchObject({
			traceStartedAt: "2026-09-01T00:00:00.000Z",
			traceFinishedAt: "2026-09-01T00:00:03.000Z",
		});
		expect(merged[1]?.traceEvents).toEqual([
			{ eventId: 1, traceId: "turn-1", occurredAt: "2026-09-01T00:00:01.000Z", event: { type: "thinking_start" } },
			{ eventId: 2, traceId: "turn-1", occurredAt: "2026-09-01T00:00:02.000Z", event: { type: "thinking_end" } },
		]);
		await flushAllJsonWrites();
		const shardPath = traceSessionPath(dataDir, "session-1");
		const raw = readFileSync(shardPath, "utf-8");
		expect(raw.trim().includes("\n")).toBe(false);
		expect(readJson(shardPath, null)).toBeTruthy();
		expect(existsSync(traceMetadataPath(dataDir))).toBe(false);
	});

	it("can be dropped without changing canonical messages", async () => {
		recordSessionTrace(dataDir, "session-1", {
			assistantIndex: 0,
			events: [envelope(1, { type: "text_delta", delta: "answer" })],
		});
		clearSessionTraces(dataDir, "session-1");

		const messages: SessionMessageSummary[] = [{ role: "assistant", content: "answer", timestamp: 1 }];
		expect(mergeSessionTraces(dataDir, "session-1", messages)).toEqual(messages);

		recordSessionTrace(dataDir, "session-2", {
			assistantIndex: 0,
			events: [envelope(1, { type: "text_delta", delta: "answer-2" })],
		});
		await flushAllJsonWrites();
		await clearSessionTracesAsync(dataDir, "session-2");
		expect(existsSync(traceSessionPath(dataDir, "session-2"))).toBe(false);
		expect(await mergeSessionTracesAsync(dataDir, "session-2", messages)).toEqual(messages);
	});

	it("persists the active workspace on trace events", () => {
		recordSessionTrace(dataDir, "session-1", {
			assistantIndex: 0,
			workspaceId: "workspace-1",
			events: [envelope(1, { type: "tool_start", toolName: "read_file", args: { path: "notes.md" } })],
		});

		const messages: SessionMessageSummary[] = [{ role: "assistant", content: "answer", timestamp: 1 }];
		expect(mergeSessionTraces(dataDir, "session-1", messages)[0]?.traceEvents?.[0]?.event.workspaceId)
			.toBe("workspace-1");
	});

	it("prefers the persisted PI message id when a branch changes message indexes", () => {
		recordSessionTrace(dataDir, "session-1", {
			assistantIndex: 4,
			assistantMessageId: "stable-assistant-entry",
			events: [envelope(1, { type: "text_delta", delta: "answer" })],
		});

		const messages: SessionMessageSummary[] = [
			{ role: "assistant", content: "answer", timestamp: 1, entryId: "stable-assistant-entry" },
		];
		expect(mergeSessionTraces(dataDir, "session-1", messages)[0]?.traceEvents).toHaveLength(1);
	});

	it("compacts consecutive delta runs into single events before persisting", () => {
		recordSessionTrace(dataDir, "session-1", {
			assistantIndex: 0,
			events: [
				envelope(1, { type: "thinking_start" }),
				envelope(2, { type: "thinking_delta", delta: "th" }),
				envelope(3, { type: "thinking_delta", delta: "inking" }),
				envelope(4, { type: "thinking_end" }),
				envelope(5, { type: "text_start" }),
				envelope(6, { type: "text_delta", delta: "an" }),
				envelope(7, { type: "text_delta", delta: "swer" }),
				envelope(8, { type: "tool_call_delta", toolCallId: "call-1", argsDelta: "{\"pa" }),
				envelope(9, { type: "tool_call_delta", toolCallId: "call-2", argsDelta: "{\"x" }),
				envelope(10, { type: "tool_call_delta", toolCallId: "call-1", argsDelta: "th\"}" }),
			],
		});

		const messages: SessionMessageSummary[] = [{ role: "assistant", content: "answer", timestamp: 1 }];
		const events = mergeSessionTraces(dataDir, "session-1", messages)[0]?.traceEvents ?? [];
		expect(events.map((item) => item.event.type)).toEqual([
			"thinking_start",
			"thinking_delta",
			"thinking_end",
			"text_start",
			"text_delta",
			"tool_call_delta",
			"tool_call_delta",
			"tool_call_delta",
		]);
		expect(events[1]?.event.delta).toBe("thinking");
		expect(events[4]?.event.delta).toBe("answer");
		expect(events[5]?.event.argsDelta).toBe("{\"pa");
		expect(events[6]?.event.argsDelta).toBe("{\"x");
		expect(events[7]?.event.argsDelta).toBe("th\"}");
		expect(events[1]?.eventId).toBe(2);
		expect(events[4]?.occurredAt).toBe("2026-09-01T00:00:06.000Z");
	});

	it("reloads externally modified shard files and isolates session writes", async () => {
		recordSessionTrace(dataDir, "session-local", {
			assistantIndex: 0,
			events: [envelope(1, { type: "text_delta", delta: "local" })],
		});
		await flushAllJsonWrites();

		const extShard = traceSessionPath(dataDir, "session-external");
		writeJson(extShard, {
			version: 1,
			sessionId: "session-external",
			entries: [{ assistantIndex: 0, events: [{ eventId: 1, event: { type: "text_delta", delta: "ext" } }] }],
		});

		const mergedExternal = mergeSessionTraces(dataDir, "session-external", [{ role: "assistant", content: "x", timestamp: 1 }]);
		expect(mergedExternal[0]?.traceEvents?.[0]?.event.delta).toBe("ext");

		recordSessionTrace(dataDir, "session-external", {
			assistantIndex: 1,
			events: [envelope(2, { type: "text_delta", delta: "ext-2" })],
		});
		await flushAllJsonWrites();
		expect((await readSessionTracesAsync(dataDir, "session-external")).map((e) => e.assistantIndex)).toEqual([0, 1]);
		expect((await readSessionTracesAsync(dataDir, "session-local")).map((e) => e.assistantIndex)).toEqual([0]);
	});

	it("auto-migrates legacy monolithic traces.json lazily per session and cleans up when empty", async () => {
		const legacyPath = traceMetadataPath(dataDir);
		const dir = join(dataDir, "sessions");
		writeJson(legacyPath, {
			"legacy-a": [{ assistantIndex: 0, events: [{ eventId: 1, event: { type: "text_delta", delta: "from-legacy-a" } }] }],
			"legacy-b": [{ assistantIndex: 0, events: [{ eventId: 2, event: { type: "text_delta", delta: "from-legacy-b" } }] }],
		});
		expect(existsSync(join(dir, "traces"))).toBe(false);

		const migratedA = await readSessionTracesAsync(dataDir, "legacy-a");
		await flushAllJsonWrites();
		expect(migratedA[0]?.events[0]?.event.delta).toBe("from-legacy-a");
		expect(existsSync(traceSessionPath(dataDir, "legacy-a"))).toBe(true);
		expect(Object.keys(readJson<Record<string, unknown>>(legacyPath, {}))).toEqual(["legacy-b"]);

		const migratedB = mergeSessionTraces(dataDir, "legacy-b", [{ role: "assistant", content: "b", timestamp: 1 }]);
		await flushAllJsonWrites();
		await vi.waitFor(() => expect(existsSync(legacyPath)).toBe(false));
		expect(migratedB[0]?.traceEvents?.[0]?.event.delta).toBe("from-legacy-b");
		expect(existsSync(traceSessionPath(dataDir, "legacy-b"))).toBe(true);
	});

	it("bounds the in-memory trace cache via LRU and contains unsafe session IDs inside traces dir", async () => {
		const total = MAX_CACHED_TRACE_SESSIONS + 10;
		for (let i = 0; i < total; i++) {
			recordSessionTrace(dataDir, `s-${i}`, {
				assistantIndex: 0,
				events: [envelope(1, { type: "text_delta", delta: `d-${i}` })],
			});
		}
		await flushAllJsonWrites();
		expect(getTraceCacheStatsForTests().entries).toBe(MAX_CACHED_TRACE_SESSIONS);

		const unsafeId = "../../etc/passwd:evil";
		const shardPath = traceSessionPath(dataDir, unsafeId);
		expect(shardPath.startsWith(traceShardDir(dataDir))).toBe(true);
		writeFileSync(shardPath, JSON.stringify({ version: 1, sessionId: unsafeId, entries: [] }), "utf-8");
		expect(await readSessionTracesAsync(dataDir, unsafeId)).toEqual([]);
	});
});
