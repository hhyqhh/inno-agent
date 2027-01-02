import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	invalidateSessionSummaryCache,
	parseSessionContent,
	parseSessionFileAsync,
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

	it("records modelSwitch only when model or thinking level actually changed on a subsequent user turn", () => {
		const raw = [
			JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "model_change", id: "mc1", parentId: null, provider: "p1", modelId: "model-a", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "thinking_level_change", id: "tc1", parentId: "mc1", thinkingLevel: "medium", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "message", id: "u1", parentId: "tc1", timestamp: "2026-10-01T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "第一轮" }] } }),
			JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-10-01T00:00:02.000Z", message: { role: "assistant", content: [{ type: "text", text: "答1" }] } }),
			// Switch away and switch back before sending -> no net change
			JSON.stringify({ type: "model_change", id: "mc2", parentId: "a1", provider: "p2", modelId: "model-b", timestamp: "2026-10-01T00:00:03.000Z" }),
			JSON.stringify({ type: "model_change", id: "mc3", parentId: "mc2", provider: "p1", modelId: "model-a", timestamp: "2026-10-01T00:00:04.000Z" }),
			JSON.stringify({ type: "message", id: "u2", parentId: "mc3", timestamp: "2026-10-01T00:00:05.000Z", message: { role: "user", content: [{ type: "text", text: "第二轮" }] } }),
			JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-10-01T00:00:06.000Z", message: { role: "assistant", content: [{ type: "text", text: "答2" }] } }),
			// Change both model and thinking level before third user message
			JSON.stringify({ type: "model_change", id: "mc4", parentId: "a2", provider: "p2", modelId: "model-b", timestamp: "2026-10-01T00:00:07.000Z" }),
			JSON.stringify({ type: "thinking_level_change", id: "tc2", parentId: "mc4", thinkingLevel: "high", timestamp: "2026-10-01T00:00:08.000Z" }),
			JSON.stringify({ type: "message", id: "u3", parentId: "tc2", timestamp: "2026-10-01T00:00:09.000Z", message: { role: "user", content: [{ type: "text", text: "第三轮" }] } }),
			JSON.stringify({ type: "message", id: "a3", parentId: "u3", timestamp: "2026-10-01T00:00:10.000Z", message: { role: "assistant", content: [{ type: "text", text: "答3" }] } }),
			// Change only thinking level before fourth user message
			JSON.stringify({ type: "thinking_level_change", id: "tc3", parentId: "a3", thinkingLevel: "low", timestamp: "2026-10-01T00:00:11.000Z" }),
			JSON.stringify({ type: "message", id: "u4", parentId: "tc3", timestamp: "2026-10-01T00:00:12.000Z", message: { role: "user", content: [{ type: "text", text: "第四轮" }] } }),
			// Trailing unsent model change must not produce any extra message
			JSON.stringify({ type: "model_change", id: "mc5", parentId: "u4", provider: "p3", modelId: "model-c", timestamp: "2026-10-01T00:00:13.000Z" }),
		].join("\n");

		const parsed = parseSessionContent(sessionPath, raw, "2026-10-01T00:00:13.000Z", (messages) => messages)!;
		const users = parsed.messages.filter((m) => m.role === "user");
		expect(users).toHaveLength(4);
		expect(users[0].modelSwitch).toBeUndefined();
		expect(users[0].modelConfig).toEqual({ provider: "p1", modelId: "model-a", thinkingLevel: "medium" });
		expect(users[1].modelSwitch).toBeUndefined();
		expect(users[2].modelSwitch).toEqual({
			fromProvider: "p1",
			fromModelId: "model-a",
			fromThinkingLevel: "medium",
			toProvider: "p2",
			toModelId: "model-b",
			toThinkingLevel: "high",
		});
		expect(users[3].modelSwitch).toEqual({
			fromProvider: "p2",
			fromModelId: "model-b",
			fromThinkingLevel: "high",
			toProvider: "p2",
			toModelId: "model-b",
			toThinkingLevel: "low",
		});
	});

	it("reconciles stale model_change entries from actual assistant responses so switch dividers do not repeat", () => {
		const raw = [
			JSON.stringify({ type: "session", version: 3, id: "s-stale", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "model_change", id: "mc1", parentId: null, provider: "ecnu", modelId: "Qwen3.6-35B-inno", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "thinking_level_change", id: "tc1", parentId: "mc1", thinkingLevel: "xhigh", timestamp: "2026-10-01T00:00:00.000Z" }),
			JSON.stringify({ type: "message", id: "u1", parentId: "tc1", timestamp: "2026-10-01T00:00:01.000Z", message: { role: "user", content: "第一问" } }),
			JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-10-01T00:00:02.000Z", message: { role: "assistant", provider: "deepseek", model: "deepseek-flash", thinkingLevel: "xhigh", content: [{ type: "text", text: "答1" }] } }),
			JSON.stringify({ type: "message", id: "u2", parentId: "a1", timestamp: "2026-10-01T00:00:03.000Z", message: { role: "user", content: "第二问" } }),
			JSON.stringify({ type: "message", id: "a2", parentId: "u2", timestamp: "2026-10-01T00:00:04.000Z", message: { role: "assistant", provider: "deepseek", model: "deepseek-flash", thinkingLevel: "xhigh", content: [{ type: "text", text: "答2" }] } }),
		].join("\n");

		const parsed = parseSessionContent(sessionPath, raw, "2026-10-01T00:00:04.000Z", (messages) => messages)!;
		const users = parsed.messages.filter((m) => m.role === "user");
		expect(users).toHaveLength(2);
		expect(users[0].modelConfig).toEqual({ provider: "deepseek", modelId: "deepseek-flash", thinkingLevel: "xhigh" });
		expect(users[0].modelSwitch).toBeUndefined();
		expect(users[1].modelConfig).toEqual({ provider: "deepseek", modelId: "deepseek-flash", thinkingLevel: "xhigh" });
		expect(users[1].modelSwitch).toBeUndefined();
	});

	it("reuses ParsedSession LRU cache on unchanged file revision and re-parses when updated (P8)", async () => {
		const line1 = JSON.stringify({
			type: "message",
			id: "m1",
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "first question" },
		});
		writeFileSync(sessionPath, `${line1}\n`, "utf-8");

		const first = await parseSessionFileAsync(dataDir, sessionPath);
		const second = await parseSessionFileAsync(dataDir, sessionPath);
		expect(first?.messages).toHaveLength(1);
		expect(second?.messages).toHaveLength(1);
		expect(second?.messages[0]?.content).toBe("first question");

		const line2 = JSON.stringify({
			type: "message",
			id: "m2",
			parentId: "m1",
			timestamp: "2026-01-01T00:00:05.000Z",
			message: { role: "assistant", content: "updated reply" },
		});
		writeFileSync(sessionPath, `${line1}\n${line2}\n`, "utf-8");
		const third = await parseSessionFileAsync(dataDir, sessionPath);
		expect(third?.messages).toHaveLength(2);
		expect(third?.messages[1]?.content).toBe("updated reply");
	});
});
