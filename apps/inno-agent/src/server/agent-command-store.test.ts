import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import {
	clearSessionAgentCommands,
	clearSessionAgentCommandsAsync,
	mergeSessionAgentCommands,
	recordSessionAgentCommand,
	recordSessionAgentCommandAsync,
	resetAgentCommandStoreForTests,
} from "../shared/agent-command-store.js";

describe("Agent command sidecar store", () => {
	let dataDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-agent-command-store-"));
		mkdirSync(join(dataDir, "sessions"), { recursive: true });
		resetAgentCommandStoreForTests();
	});

	afterEach(async () => {
		resetAgentCommandStoreForTests(dataDir);
		// Drain async scheduleJsonWrite calls before removing the temporary directory.
		await flushAllJsonWrites();
		rmSync(dataDir, { recursive: true, force: true });
	});

	it("restores expanded Agent commands to their original text FIFO", () => {
		recordSessionAgentCommand(dataDir, "s1", {
			commandContent: "/recall",
			expandedContent: "请使用 l3_recall 工具回顾我们之前的对话，总结一下最近学过的重点。",
		});
		recordSessionAgentCommand(dataDir, "s1", {
			commandContent: "/recall 最近学了什么？",
			expandedContent: "请使用 l3_recall 工具检索我们过去的对话，并结合检索结果回答：最近学了什么？",
		});

		const merged = mergeSessionAgentCommands(dataDir, "s1", [
			{ role: "assistant", content: "好的", timestamp: 0 },
			{ role: "user", content: "请使用 l3_recall 工具回顾我们之前的对话，总结一下最近学过的重点。", timestamp: 1 },
			{ role: "assistant", content: "总结如下", timestamp: 2 },
			{ role: "user", content: "请使用 l3_recall 工具检索我们过去的对话，并结合检索结果回答：最近学了什么？", timestamp: 3 },
		]);

		expect(merged[1].content).toBe("/recall");
		expect(merged[3].content).toBe("/recall 最近学了什么？");
		expect(merged[0].content).toBe("好的");
	});

	it("clears metadata for only the deleted session", () => {
		const entry = {
			commandContent: "/wiki",
			expandedContent: "扩展后的 wiki 指令",
		};
		recordSessionAgentCommand(dataDir, "s1", entry);
		recordSessionAgentCommand(dataDir, "s2", entry);
		clearSessionAgentCommands(dataDir, "s1");

		expect(mergeSessionAgentCommands(dataDir, "s1", [
			{ role: "user", content: entry.expandedContent, timestamp: 1 },
		])[0].content).toBe(entry.expandedContent);
		expect(mergeSessionAgentCommands(dataDir, "s2", [
			{ role: "user", content: entry.expandedContent, timestamp: 1 },
		])[0].content).toBe("/wiki");
	});

	it("collapses legacy expanded command text without sidecar metadata", () => {
		const merged = mergeSessionAgentCommands(dataDir, "old-session", [
			{ role: "user", content: "请使用 l3_recall 工具回顾我们之前的对话，总结一下最近学过的重点。", timestamp: 1 },
			{ role: "user", content: "请将以下关于我的信息记录到学习者画像（L1），并简短确认你记住了什么：喜欢用图示学习", timestamp: 2 },
			{ role: "user", content: "普通文本", timestamp: 3 },
		]);

		expect(merged[0].content).toBe("/recall");
		expect(merged[1].content).toBe("/remember 喜欢用图示学习");
		expect(merged[2].content).toBe("普通文本");
	});

	it("persists and clears Agent commands across StateDb reopen via async helpers", async () => {
		await recordSessionAgentCommandAsync(dataDir, "s-async.jsonl", {
			commandContent: "/recall",
			expandedContent: "expanded async command",
		});
		await recordSessionAgentCommandAsync(dataDir, "s-keep.jsonl", {
			commandContent: "/wiki",
			expandedContent: "expanded keep command",
		});

		resetAgentCommandStoreForTests(dataDir);

		expect(mergeSessionAgentCommands(dataDir, "s-async.jsonl", [
			{ role: "user", content: "expanded async command", timestamp: 1 },
		])[0].content).toBe("/recall");

		await clearSessionAgentCommandsAsync(dataDir, "s-async.jsonl");
		expect(mergeSessionAgentCommands(dataDir, "s-async.jsonl", [
			{ role: "user", content: "expanded async command", timestamp: 1 },
		])[0].content).toBe("expanded async command");
		expect(mergeSessionAgentCommands(dataDir, "s-keep.jsonl", [
			{ role: "user", content: "expanded keep command", timestamp: 1 },
		])[0].content).toBe("/wiki");
	});
});
