import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	invalidateSessionSummaryCache,
	parseSessionContent,
	parseSessionSummaryCachedAsync,
} from "./session-parser.js";

let dataDir: string;
let sessionPath: string;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "inno-session-parser-"));
	mkdirSync(join(dataDir, "sessions"), { recursive: true });
	sessionPath = join(dataDir, "sessions", "s1.jsonl");
	invalidateSessionSummaryCache();
});

afterEach(() => {
	invalidateSessionSummaryCache();
	rmSync(dataDir, { recursive: true, force: true });
});

function writeSessionLines(messages: Array<{ id: string; parentId?: string; role: string; text: string; ts: string }>) {
	const lines = [
		JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: messages[0]?.ts ?? "2026-10-01T00:00:00.000Z" }),
		...messages.map((m) => JSON.stringify({
			type: "message",
			id: m.id,
			...(m.parentId ? { parentId: m.parentId } : {}),
			timestamp: m.ts,
			message: { role: m.role, content: [{ type: "text", text: m.text }] },
		})),
	];
	writeFileSync(sessionPath, lines.join("\n") + "\n", "utf-8");
}

describe("parseSessionSummaryCachedAsync", () => {
	it("caches lightweight summary by file revision and omits messages payload", async () => {
		writeSessionLines([
			{ id: "m1", role: "user", text: "你好", ts: "2026-10-01T00:00:01.000Z" },
			{ id: "m2", parentId: "m1", role: "assistant", text: "你好！", ts: "2026-10-01T00:00:02.000Z" },
		]);

		const first = await parseSessionSummaryCachedAsync(dataDir, sessionPath);
		expect(first).not.toBeNull();
		expect(first!.messageCount).toBe(2);
		expect(first!.summary.messageCount).toBe(2);
		expect("messages" in first!).toBe(false);

		const second = await parseSessionSummaryCachedAsync(dataDir, sessionPath);
		expect(second).toBe(first);
	});

	it("invalidates automatically when file revision changes and supports explicit invalidation", async () => {
		writeSessionLines([
			{ id: "m1", role: "user", text: "第一轮", ts: "2026-10-01T00:00:01.000Z" },
		]);
		const first = await parseSessionSummaryCachedAsync(dataDir, sessionPath);
		expect(first?.messageCount).toBe(1);

		writeSessionLines([
			{ id: "m1", role: "user", text: "第一轮", ts: "2026-10-01T00:00:01.000Z" },
			{ id: "m2", parentId: "m1", role: "assistant", text: "回复一", ts: "2026-10-01T00:00:02.000Z" },
		]);
		const updated = await parseSessionSummaryCachedAsync(dataDir, sessionPath);
		expect(updated).not.toBe(first);
		expect(updated?.messageCount).toBe(2);

		invalidateSessionSummaryCache(sessionPath);
		const reloaded = await parseSessionSummaryCachedAsync(dataDir, sessionPath);
		expect(reloaded).not.toBe(updated);
		expect(reloaded?.messageCount).toBe(2);
	});

	it("preserves empty assistant messages whose stopReason is aborted", () => {
		const raw = [
			JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({
				type: "message",
				id: "m1",
				timestamp: "2026-10-01T00:00:01.000Z",
				message: { role: "user", content: [{ type: "text", text: "你好" }] },
			}),
			JSON.stringify({
				type: "message",
				id: "m2",
				parentId: "m1",
				timestamp: "2026-10-01T00:00:02.000Z",
				message: { role: "assistant", content: [], stopReason: "aborted" },
			}),
		].join("\n");

		const parsed = parseSessionContent(sessionPath, raw, "2026-10-01T00:00:02.000Z", (messages) => messages);
		expect(parsed).not.toBeNull();
		expect(parsed!.messages).toHaveLength(2);
		expect(parsed!.messages[1]).toMatchObject({
			role: "assistant",
			content: "",
			stopReason: "aborted",
			entryId: "m2",
		});
	});
});
