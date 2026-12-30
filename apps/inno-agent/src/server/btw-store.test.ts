import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import {
	BTW_INTERRUPTED_ERROR,
	btwGlobalStatePath,
	btwSessionStatePath,
	btwStatePath,
	clearSessionBtw,
	clearSessionBtwAsync,
	getBtwCacheStatsForTests,
	MAX_CACHED_BTW_SESSIONS,
	readBtwState,
	readBtwStateAsync,
	resetBtwStoreForTests,
	writeBtwState,
	writeBtwStateAsync,
} from "./btw-store.js";

let dataDir: string;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "btw-store-"));
	mkdirSync(join(dataDir, "sessions"), { recursive: true });
	resetBtwStoreForTests();
});

afterEach(async () => {
	await flushAllJsonWrites();
	resetBtwStoreForTests();
	rmSync(dataDir, { recursive: true, force: true });
});

describe("btw sidecar store", () => {
	it("returns an empty session and default geometry when no sidecar exists", () => {
		expect(readBtwState(dataDir, "s1")).toEqual({
			session: { nextTabNumber: 1, activeTabId: null, tabs: [] },
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
	});

	it("persists sessions independently in compact shards while sharing btw-global.json", async () => {
		const payload = {
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{ id: "tab-1", number: 1, draft: "草稿", scrollTop: 12, exchanges: [] }],
			},
			window: { x: 24, y: 30, width: 520, height: 420 },
			windowInitialized: true,
			minimized: true,
		};
		writeBtwState(dataDir, "s1", payload);
		await flushAllJsonWrites();

		expect(readBtwState(dataDir, "s1")).toEqual(payload);
		expect(readBtwState(dataDir, "s2").session).toEqual({ nextTabNumber: 1, activeTabId: null, tabs: [] });
		expect(btwStatePath(dataDir)).toBe(join(dataDir, "sessions", "btw.json"));
		expect(readFileSync(btwGlobalStatePath(dataDir), "utf-8").trim().includes("\n")).toBe(false);
		expect(readFileSync(btwSessionStatePath(dataDir, "s1"), "utf-8").trim().includes("\n")).toBe(false);
		expect(existsSync(btwStatePath(dataDir))).toBe(false);
	});

	it("restores pending exchanges as retryable errors after a store restart", async () => {
		writeBtwState(dataDir, "s1", {
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{
					id: "tab-1",
					number: 1,
					draft: "",
					scrollTop: 0,
					exchanges: [{ id: "exchange-1", question: "问题", answer: "", status: "pending" }],
				}],
			},
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		await flushAllJsonWrites();
		resetBtwStoreForTests();

		const restored = readBtwState(dataDir, "s1");
		expect(restored.session.tabs[0].exchanges[0]).toMatchObject({
			status: "error",
			error: BTW_INTERRUPTED_ERROR,
		});
	});

	it("falls back to defaults for malformed legacy or shard sidecars", () => {
		writeFileSync(btwStatePath(dataDir), "not-json");
		expect(readBtwState(dataDir, "s1").session.tabs).toEqual([]);
		mkdirSync(join(dataDir, "sessions", "btw"), { recursive: true });
		writeFileSync(btwSessionStatePath(dataDir, "s2"), "{broken");
		expect(readBtwState(dataDir, "s2").session.tabs).toEqual([]);
	});

	it("compacts legacy sparse tab numbers, restores pending errors, and auto-migrates btw.json", async () => {
		writeFileSync(btwStatePath(dataDir), JSON.stringify({
			version: 1,
			window: { x: 40, y: 50, width: 600, height: 480 },
			windowInitialized: true,
			minimized: false,
			sessions: {
				s1: {
					nextTabNumber: 6,
					activeTabId: "tab-5",
					tabs: [{
						id: "tab-5",
						number: 5,
						draft: "",
						scrollTop: 0,
						exchanges: [{ id: "ex-1", question: "q", answer: "", status: "pending" }],
					}],
				},
			},
		}));
		const restored = await readBtwStateAsync(dataDir, "s1");
		await flushAllJsonWrites();
		await vi.waitFor(() => expect(existsSync(btwStatePath(dataDir))).toBe(false));
		expect(restored.window).toEqual({ x: 40, y: 50, width: 600, height: 480 });
		expect(restored.windowInitialized).toBe(true);
		expect(restored.session).toEqual({
			nextTabNumber: 2,
			activeTabId: "tab-5",
			tabs: [{
				id: "tab-5",
				number: 1,
				draft: "",
				scrollTop: 0,
				exchanges: [{ id: "ex-1", question: "q", answer: "", status: "error", error: BTW_INTERRUPTED_ERROR }],
			}],
		});
		expect(existsSync(btwGlobalStatePath(dataDir))).toBe(true);
		expect(existsSync(btwSessionStatePath(dataDir, "s1"))).toBe(true);
	});

	it("persists modelConfig, modelSwitch, and sanitized per-model thinkingLevelOverrides", async () => {
		const payload = {
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{
					id: "tab-1",
					number: 1,
					draft: "",
					scrollTop: 0,
					thinkingLevelOverrides: {
						"deepseek:deepseek-flash": "low",
						"anthropic:claude-sonnet": "invalid" as string,
						__proto__: "high",
					},
					exchanges: [{
						id: "ex-2",
						question: "追问",
						answer: "回答",
						status: "done" as const,
						modelConfig: { provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" },
						modelSwitch: {
							fromProvider: "deepseek",
							fromModelId: "deepseek-flash",
							fromThinkingLevel: "medium",
							toProvider: "anthropic",
							toModelId: "claude-sonnet",
							toThinkingLevel: "high",
						},
					}],
				}],
			},
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		};
		writeBtwState(dataDir, "s1", payload);
		await flushAllJsonWrites();
		resetBtwStoreForTests();
		expect(readBtwState(dataDir, "s1").session.tabs[0].exchanges[0]).toMatchObject({
			modelConfig: payload.session.tabs[0].exchanges[0].modelConfig,
			modelSwitch: payload.session.tabs[0].exchanges[0].modelSwitch,
		});
		expect(readBtwState(dataDir, "s1").session.tabs[0].thinkingLevelOverrides).toEqual({
			"deepseek:deepseek-flash": "low",
		});
	});

	it("clears one session shard without removing another and bounds session LRU cache", async () => {
		const empty = readBtwState(dataDir, "s1");
		writeBtwState(dataDir, "s1", empty);
		writeBtwState(dataDir, "s2", empty);
		await flushAllJsonWrites();
		clearSessionBtw(dataDir, "s1");
		expect(readBtwState(dataDir, "s1").session.tabs).toEqual([]);
		expect(readBtwState(dataDir, "s2").session).toEqual(empty.session);

		await clearSessionBtwAsync(dataDir, "s2");
		expect(existsSync(btwSessionStatePath(dataDir, "s2"))).toBe(false);

		for (let i = 0; i < MAX_CACHED_BTW_SESSIONS + 8; i++) {
			await writeBtwStateAsync(dataDir, `lru-${i}`, empty);
		}
		await flushAllJsonWrites();
		expect(getBtwCacheStatsForTests().sessions).toBe(MAX_CACHED_BTW_SESSIONS);
	});
});
