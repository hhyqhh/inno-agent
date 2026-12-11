import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import { createSessionMetadataStore } from "./session-metadata-store.js";

describe("SessionMetadataStore", () => {
	let dataDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-session-meta-"));
	});

	afterEach(async () => {
		await flushAllJsonWrites();
		rmSync(dataDir, { recursive: true, force: true });
	});

	it("persists and deletes session topics and immutable channel origins", async () => {
		const store = createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => join(dataDir, "sessions", "s1.jsonl"),
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => "贝叶斯入门"),
		});

		store.writeSessionTopic("s1.jsonl", "测试标题", false);
		expect(store.readSessionTopicMetadata()["s1.jsonl"]?.topic).toBe("测试标题");

		store.recordCurrentSessionChannel("web", "s1.jsonl", { setOriginIfEmpty: true });
		// Subsequent interaction tagging must preserve the original birthplace.
		store.recordCurrentSessionChannel("feishu", "s1.jsonl");
		expect(store.readSessionChannelMetadata()["s1.jsonl"]?.origin).toBe("web");
		expect(store.readSessionChannelMetadata()["s1.jsonl"]?.channels).toEqual(["feishu", "web"]);

		// Manual job run overrides origin to scheduler.
		store.recordJobRunSession("s1.jsonl");
		expect(store.readSessionChannelMetadata()["s1.jsonl"]?.origin).toBe("scheduler");

		await flushAllJsonWrites();
		const diskMeta = JSON.parse(readFileSync(store.sessionTopicMetadataPath(), "utf-8"));
		expect(diskMeta["s1.jsonl"].topic).toBe("测试标题");

		store.deleteSessionTopic("s1.jsonl");
		store.deleteSessionChannel("s1.jsonl");
		expect(store.readSessionTopicMetadata()["s1.jsonl"]).toBeUndefined();
		expect(store.readSessionChannelMetadata()["s1.jsonl"]).toBeUndefined();
	});

	it("serializes concurrent question metadata updates under cross-process lock", async () => {
		const store = createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => null,
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => ""),
		});

		const q1 = { questionId: "q1", title: "Q1", questions: [], createdAt: "2026-01-01T00:00:00Z" } as any;
		const q2 = { questionId: "q2", title: "Q2", questions: [], createdAt: "2026-01-01T00:00:01Z" } as any;

		await Promise.all([
			store.updateSessionQuestionMetadata((meta) => ({ ...meta, "a.jsonl": { pending: q1 } })),
			store.updateSessionQuestionMetadata((meta) => ({ ...meta, "b.jsonl": { pending: q2 } })),
		]);

		const loaded = await store.readSessionQuestionMetadata();
		expect(loaded["a.jsonl"]?.pending?.questionId).toBe("q1");
		expect(loaded["b.jsonl"]?.pending?.questionId).toBe("q2");
	});
});
