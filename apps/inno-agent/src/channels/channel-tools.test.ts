import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeAllStateDbs, openStateDb } from "../storage/state-db.js";
import { ChannelRegistry, type ChatChannel } from "./channel.js";
import { createChannelTools, createStateDbChannelOutbox } from "./channel-tools.js";

describe("createChannelTools outbox idempotency", () => {
	let dataDir: string;
	let workspaceDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-ch-outbox-data-"));
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-ch-outbox-ws-"));
		writeFileSync(join(workspaceDir, "report.md"), "# Report\n");
	});

	afterEach(() => {
		closeAllStateDbs();
		rmSync(dataDir, { recursive: true, force: true });
		rmSync(workspaceDir, { recursive: true, force: true });
	});

	it("records pending/completed outbox state in state.db and deduplicates replayed toolCallId", async () => {
		const db = await openStateDb(dataDir);
		if (!db) return;

		const sendFile = vi.fn().mockResolvedValue(undefined);
		const channel: ChatChannel = {
			name: "feishu",
			verify: async () => true,
			parse: async () => null,
			reply: async () => {},
			push: async () => {},
			sendFile,
		};
		const registry = new ChannelRegistry();
		registry.register(channel);
		registry.setDefaultTarget({ channel: "feishu", chatId: "oc_123" });

		const [tool] = createChannelTools({
			channelRegistry: registry,
			workspaceDir,
			getCurrentSessionId: () => "session-1.jsonl",
			outbox: createStateDbChannelOutbox(() => db),
		});

		const first = await tool.execute("call-1", { filePath: "report.md" }, undefined, undefined, undefined as never);
		expect(sendFile).toHaveBeenCalledTimes(1);
		expect(first.details).toMatchObject({ channel: "feishu", chatId: "oc_123", filePath: "report.md" });

		// Even if the workspace file is later deleted, replaying the completed toolCallId
		// returns the committed outbox completion without re-sending.
		rmSync(join(workspaceDir, "report.md"));
		const replay = await tool.execute("call-1", { filePath: "report.md" }, undefined, undefined, undefined as never);
		expect(sendFile).toHaveBeenCalledTimes(1);
		expect(replay).toEqual(first);
	});
});
