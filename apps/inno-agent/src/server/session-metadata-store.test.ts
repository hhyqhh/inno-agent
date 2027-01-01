import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import { closeStateDb, openStateDb } from "../storage/state-db.js";
import { createSessionMetadataStore } from "./session-metadata-store.js";

describe("SessionMetadataStore", () => {
	let dataDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-session-meta-"));
	});

	afterEach(async () => {
		await flushAllJsonWrites();
		closeStateDb(dataDir);
		rmSync(dataDir, { recursive: true, force: true });
	});

	it("persists and deletes session topics, archives, and immutable channel origins across restarts", async () => {
		const createStore = () => createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => join(dataDir, "sessions", "s1.jsonl"),
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => "贝叶斯入门"),
		});
		const store = createStore();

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

		await store.setSessionArchivedAsync("s1.jsonl", true);
		expect((await store.readSessionArchiveMetadataAsync())["s1.jsonl"]).toBe(true);

		// Simulate process restart by closing SQLite + constructing a fresh store instance.
		await flushAllJsonWrites();
		closeStateDb(dataDir);
		const reloaded = createStore();
		expect(reloaded.readSessionTopicMetadata()["s1.jsonl"]?.topic).toBe("测试标题");
		expect(reloaded.readSessionChannel("s1.jsonl")?.origin).toBe("scheduler");
		expect(reloaded.readSessionChannel("missing.jsonl")).toBeUndefined();
		expect(reloaded.readSessionChannelMetadata()["s1.jsonl"]?.origin).toBe("scheduler");
		expect((await reloaded.readSessionArchiveMetadataAsync())["s1.jsonl"]).toBe(true);

		reloaded.deleteSessionTopic("s1.jsonl");
		reloaded.deleteSessionChannel("s1.jsonl");
		await reloaded.deleteSessionArchiveAsync("s1.jsonl");
		expect(reloaded.readSessionTopicMetadata()["s1.jsonl"]).toBeUndefined();
		expect(reloaded.readSessionChannel("s1.jsonl")).toBeUndefined();
		expect(reloaded.readSessionChannelMetadata()["s1.jsonl"]).toBeUndefined();
		expect((await reloaded.readSessionArchiveMetadataAsync())["s1.jsonl"]).toBeUndefined();
	});

	it("imports legacy JSON metadata automatically on first open", async () => {
		mkdirSync(join(dataDir, "sessions"), { recursive: true });
		writeFileSync(join(dataDir, "sessions", "meta.json"), JSON.stringify({
			"old.jsonl": { topic: "遗留主题", generated: true, updatedAt: "2026-01-01T00:00:00Z" },
		}));
		writeFileSync(join(dataDir, "sessions", "archives.json"), JSON.stringify({ "old.jsonl": true }));

		await openStateDb(dataDir);
		const store = createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => null,
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => ""),
		});

		expect((await store.readSessionTopicMetadataAsync())["old.jsonl"]?.topic).toBe("遗留主题");
		expect((await store.readSessionArchiveMetadataAsync())["old.jsonl"]).toBe(true);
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

		const cancelled = { ...q1, sessionId: "a.jsonl", turnId: "t1", params: { questions: [] }, anchorEntryId: "entry-1" };
		await store.updateSessionQuestionMetadata((meta) => ({
			...meta,
			"a.jsonl": { cancelled: [cancelled] },
		}));
		const reopenedStore = createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => null,
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => ""),
		});
		const reloaded = await reopenedStore.readSessionQuestionMetadata();
		expect(reloaded["a.jsonl"]).toEqual({ cancelled: [cancelled] });
	});

	it("persists session context usage across restarts, invalidates on model mismatch, and skips inactive payloads", () => {
		const createStore = () => createSessionMetadataStore({
			dataDir,
			getActiveSessionFile: () => null,
			resolveSessionFile: () => null,
			completePromptOnce: vi.fn(async () => ""),
		});
		const store = createStore();
		const snapshot = {
			sessionId: "s1.jsonl",
			status: "ready" as const,
			source: "sdk" as const,
			tokens: 4200,
			contextWindow: 128000,
			percent: 3.28125,
			breakdown: [
				{ id: "system" as const, tokens: 1200, percent: 0.9375 },
				{ id: "messages" as const, tokens: 3000, percent: 2.34375 },
			],
			cache: {
				hitPercent: 84.5,
				latestHitPercent: 91.2,
				readTokens: 12000,
				writeTokens: 1200,
				inputTokens: 1000,
				outputTokens: 850,
				turns: 3,
			},
			speed: {
				latestTokensPerSec: 64.2,
				avgTokensPerSec: 58.7,
				latestTtftMs: 1120,
				avgTtftMs: 1340,
				samples: 3,
			},
		};

		store.writeSessionContextUsage(snapshot, "deepseek:v4");
		// Non-ready/non-pending status must never clobber a saved snapshot.
		store.writeSessionContextUsage({
			sessionId: "s1.jsonl",
			status: "inactive",
			source: "sdk",
			tokens: null,
			contextWindow: null,
			percent: null,
			breakdown: [],
		}, "deepseek:v4");

		closeStateDb(dataDir);
		const reloaded = createStore();
		expect(reloaded.readSessionContextUsage("s1.jsonl", "deepseek:v4")).toEqual(snapshot);
		// Model mismatch forces caller to recompute with the new model's context window.
		expect(reloaded.readSessionContextUsage("s1.jsonl", "openai:gpt-5")).toBeNull();

		reloaded.deleteSessionContextUsage("s1.jsonl");
		expect(reloaded.readSessionContextUsage("s1.jsonl", "deepseek:v4")).toBeNull();
	});
});
