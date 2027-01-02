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

	it("blocks unverified explicit chatIds unless allowlisted or approved by authorizeOutboundTarget", async () => {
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
		registry.setDefaultTarget({ channel: "feishu", chatId: "oc_owner" });
		registry.setDefaultTarget({ channel: "feishu", chatId: "oc_second_known" });

		// Fail-closed when no interactive authorizer is wired (e.g. non-web/CLI).
		const [noAuthTool] = createChannelTools({ channelRegistry: registry, workspaceDir });
		const blocked = await noAuthTool.execute("c1", { filePath: "report.md", channel: "feishu", chatId: "oc_stranger" }, undefined, undefined, undefined as never);
		expect(blocked.details).toMatchObject({ error: "unauthorized_target", chatId: "oc_stranger" });
		expect(sendFile).not.toHaveBeenCalled();

		// Prior verified chatId remains allowed even after defaultTarget moved on.
		const allowedKnown = await noAuthTool.execute("c2", { filePath: "report.md", channel: "feishu", chatId: "oc_owner" }, undefined, undefined, undefined as never);
		expect(allowedKnown.details).toMatchObject({ channel: "feishu", chatId: "oc_owner" });
		expect(sendFile).toHaveBeenCalledTimes(1);

		// Interactive authorizer can deny or allow explicit overrides.
		const authorizer = vi.fn()
			.mockResolvedValueOnce({ allowed: false, reason: "用户拒绝发送到外部群" })
			.mockResolvedValueOnce({ allowed: true });
		const [authTool] = createChannelTools({
			channelRegistry: registry,
			workspaceDir,
			authorizeOutboundTarget: authorizer,
		});
		const denied = await authTool.execute("c3", { filePath: "report.md", channel: "feishu", chatId: "oc_external" }, undefined, undefined, undefined as never);
		expect(denied.details).toMatchObject({ error: "unauthorized_target" });
		expect(sendFile).toHaveBeenCalledTimes(1);

		const approved = await authTool.execute("c4", { filePath: "report.md", channel: "feishu", chatId: "oc_external" }, undefined, undefined, undefined as never);
		expect(approved.details).toMatchObject({ channel: "feishu", chatId: "oc_external" });
		expect(sendFile).toHaveBeenCalledTimes(2);
		expect(authorizer).toHaveBeenCalledWith({ toolName: "send_file_to_channel", channel: "feishu", chatId: "oc_external" });
	});
});
