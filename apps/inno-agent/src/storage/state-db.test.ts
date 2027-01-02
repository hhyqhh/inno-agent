import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	closeAllStateDbs,
	closeStateDb,
	getOrOpenStateDbSync,
	openStateDb,
	STATE_DB_SCHEMA_VERSION,
	stateDbPath,
} from "./state-db.js";

describe("StateDb (node:sqlite)", () => {
	let dataDir: string;

	beforeEach(() => {
		dataDir = mkdtempSync(join(tmpdir(), "inno-state-db-"));
	});

	afterEach(() => {
		closeAllStateDbs();
		rmSync(dataDir, { recursive: true, force: true });
	});

	it("initializes schema v1, rolls back failed write transactions, and persists across reopen", async () => {
		const db = await openStateDb(dataDir);
		if (!db) return;

		expect(existsSync(stateDbPath(dataDir))).toBe(true);
		expect(db.getSchemaVersion()).toBe(STATE_DB_SCHEMA_VERSION);

		db.upsertSessionTopic("s1.jsonl", { topic: "First", generated: false, updatedAt: "2026-01-01T00:00:00Z" });
		expect(() => {
			db.runInWriteTransaction(() => {
				db.upsertSessionTopic("s2.jsonl", { topic: "RolledBack", generated: false, updatedAt: "2026-01-01T00:00:01Z" });
				throw new Error("boom");
			});
		}).toThrow("boom");

		expect(db.getAllSessionTopics()["s1.jsonl"]?.topic).toBe("First");
		expect(db.getAllSessionTopics()["s2.jsonl"]).toBeUndefined();

		closeStateDb(dataDir);
		const reopened = await openStateDb(dataDir);
		expect(reopened?.getAllSessionTopics()["s1.jsonl"]?.topic).toBe("First");
	});

	it("tracks turn lifecycle, reconciles interrupted turns on restart, and prunes old terminal rows", async () => {
		const db = await openStateDb(dataDir);
		if (!db) return;

		db.upsertTurnCreated({
			turnId: "t-done",
			sessionId: "s-done.jsonl",
			clientRequestId: "req-1",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:00:00.000Z",
			promptPreview: "finished turn",
		});
		db.markTurnRunning("t-done", "2026-01-01T00:00:01.000Z");
		db.markTurnFinished({
			turnId: "t-done",
			status: "completed",
			finishedAt: "2026-01-01T00:00:05.000Z",
			persisted: true,
			finalMessageCount: 4,
			finalSessionRevision: "40:1",
		});

		db.upsertTurnCreated({
			turnId: "t-crash",
			sessionId: "s-crash.jsonl",
			clientRequestId: "req-2",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:01:00.000Z",
			promptPreview: "crashed mid-stream",
		});
		db.markTurnRunning("t-crash", "2026-01-01T00:01:01.000Z");
		db.updateTurnPendingQuestion("t-crash", "q-42", JSON.stringify({ questionId: "q-42", createdAt: "2026-01-01T00:01:02.000Z" }));

		// Simulate ungraceful process death and fresh startup.
		closeStateDb(dataDir);
		const rebooted = await openStateDb(dataDir);
		expect(rebooted).not.toBeNull();

		const recovered = rebooted!.recoverInterruptedTurns();
		expect(recovered.count).toBe(1);
		expect(recovered.turns[0]).toMatchObject({
			turnId: "t-crash",
			sessionId: "s-crash.jsonl",
			status: "interrupted",
			pendingQuestionId: "q-42",
		});
		expect(rebooted!.getLatestInterruptedTurn("s-crash.jsonl")?.turnId).toBe("t-crash");
		expect(rebooted!.getLatestInterruptedTurn("s-done.jsonl")).toBeNull();
		expect(rebooted!.getTurnStatusCounts()).toEqual({ completed: 1, interrupted: 1 });

		// Record error, non-user abort, and user-stopped abort on distinct sessions.
		rebooted!.upsertTurnCreated({
			turnId: "t-error",
			sessionId: "s-error.jsonl",
			clientRequestId: "req-e",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:01:10.000Z",
			promptPreview: "failed prompt",
		});
		rebooted!.markTurnRunning("t-error", "2026-01-01T00:01:11.000Z");
		rebooted!.markTurnFinished({
			turnId: "t-error",
			status: "error",
			finishedAt: "2026-01-01T00:01:12.000Z",
			terminalReason: "boom",
			persisted: false,
		});
		rebooted!.upsertTurnCreated({
			turnId: "t-auto-abort",
			sessionId: "s-auto-abort.jsonl",
			clientRequestId: "req-aa",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:01:15.000Z",
			promptPreview: "shutdown abort",
		});
		rebooted!.markTurnFinished({
			turnId: "t-auto-abort",
			status: "aborted",
			finishedAt: "2026-01-01T00:01:16.000Z",
			terminalReason: "Prompt aborted: shutdown",
			persisted: false,
		});
		rebooted!.upsertTurnCreated({
			turnId: "t-user-stop",
			sessionId: "s-user-stop.jsonl",
			clientRequestId: "req-us",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:01:20.000Z",
			promptPreview: "stopped by user",
		});
		rebooted!.markTurnFinished({
			turnId: "t-user-stop",
			status: "aborted",
			finishedAt: "2026-01-01T00:01:21.000Z",
			terminalReason: "Stopped by user",
			persisted: false,
		});

		expect(rebooted!.getLatestUnfinishedTurnsBySession()).toEqual({
			"s-crash.jsonl": { turnId: "t-crash", status: "interrupted" },
			"s-error.jsonl": { turnId: "t-error", status: "error" },
			"s-auto-abort.jsonl": { turnId: "t-auto-abort", status: "aborted" },
		});

		// Starting a newer turn on the same session supersedes the old interrupted state.
		rebooted!.upsertTurnCreated({
			turnId: "t-newer",
			sessionId: "s-crash.jsonl",
			clientRequestId: "req-3",
			workspaceId: "w1",
			createdAt: "2026-01-01T00:02:00.000Z",
			promptPreview: "retry prompt",
		});
		rebooted!.markTurnRunning("t-newer", "2026-01-01T00:02:01.000Z");
		rebooted!.markTurnFinished({
			turnId: "t-newer",
			status: "completed",
			finishedAt: "2026-01-01T00:02:05.000Z",
			persisted: true,
		});
		expect(rebooted!.getLatestInterruptedTurn("s-crash.jsonl")).toBeNull();
		expect(rebooted!.getLatestUnfinishedTurnsBySession()["s-crash.jsonl"]).toBeUndefined();

		// Pruning keeps only the newest N terminal rows.
		expect(rebooted!.pruneOldTurns(2)).toBe(4);
		expect(rebooted!.getTurn("t-done")).toBeNull();
		expect(rebooted!.getTurn("t-newer")?.status).toBe("completed");
	});

	it("auto-imports legacy JSON sidecars once without deleting original files or overwriting newer SQLite edits", async () => {
		const sessionsDir = join(dataDir, "sessions");
		mkdirSync(sessionsDir, { recursive: true });
		writeFileSync(join(sessionsDir, "meta.json"), JSON.stringify({
			"legacy.jsonl": { topic: "旧标题", generated: true, updatedAt: "2026-01-01T00:00:00Z" },
		}));
		writeFileSync(join(sessionsDir, "channels.json"), JSON.stringify({
			"legacy.jsonl": { origin: "feishu", channels: ["feishu", "web"], updatedAt: "2026-01-01T00:00:00Z" },
		}));
		writeFileSync(join(sessionsDir, "questions.json"), JSON.stringify({
			"legacy.jsonl": { questionId: "q-legacy", title: "Legacy", questions: [], createdAt: "2026-01-01T00:00:00Z" },
			"cancelled.jsonl": { cancelled: [{ questionId: "q-cancelled", sessionId: "cancelled.jsonl", turnId: "t1", params: { questions: [] }, createdAt: "2026-01-01T00:00:00Z" }] },
		}));
		writeFileSync(join(sessionsDir, "archives.json"), JSON.stringify({
			"legacy.jsonl": true,
		}));
		writeFileSync(join(sessionsDir, "workspace-activity.json"), JSON.stringify({
			"legacy.jsonl": {
				trackingIncomplete: true,
				files: [{
					sessionId: "legacy.jsonl",
					workspaceId: "w1",
					path: "notes/draft.md",
					access: "write",
					firstSeenAt: "2026-01-01T00:00:00Z",
					lastSeenAt: "2026-01-02T00:00:00Z",
				}],
			},
		}));

		const db = await openStateDb(dataDir);
		if (!db) return;

		// All 5 legacy files are imported and preserved untouched on disk.
		expect(existsSync(join(sessionsDir, "meta.json"))).toBe(true);
		expect(db.getAllSessionTopics()["legacy.jsonl"]?.topic).toBe("旧标题");
		expect(db.getAllSessionChannels()["legacy.jsonl"]).toMatchObject({ origin: "feishu", channels: ["feishu", "web"] });
		expect((db.getAllSessionQuestions()["legacy.jsonl"]?.pending as { questionId?: string } | undefined)?.questionId).toBe("q-legacy");
		expect((db.getAllSessionQuestions()["cancelled.jsonl"]?.cancelled as Array<{ questionId?: string }> | undefined)?.[0]?.questionId).toBe("q-cancelled");
		expect(db.getAllSessionArchives()["legacy.jsonl"]).toBe(true);
		expect(db.listWorkspaceWriteActivity("w1")).toEqual({
			files: [{ path: "notes/draft.md", lastSeenAt: "2026-01-02T00:00:00Z", sessionId: "legacy.jsonl" }],
			trackingIncomplete: true,
		});

		// Updating in SQLite and reopening must NOT re-import stale legacy JSON.
		db.upsertSessionTopic("legacy.jsonl", { topic: "新标题", generated: false, updatedAt: "2026-02-01T00:00:00Z" });
		closeStateDb(dataDir);
		const reopened = await openStateDb(dataDir);
		expect(reopened?.getAllSessionTopics()["legacy.jsonl"]?.topic).toBe("新标题");
	});

	it("tracks operation_ledger pending/completed decisions, prunes only terminal rows, and cleans up by session", async () => {
		const db = await openStateDb(dataDir);
		if (!db) return;

		db.upsertOperationPending({
			kind: "channel_outbox",
			sessionId: "s1.jsonl",
			operationId: "send_file_to_channel:s1.jsonl:call-1",
			payloadJson: JSON.stringify({ filePath: "report.pdf", channel: "feishu" }),
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const pending = db.getOperation("channel_outbox", "s1.jsonl", "send_file_to_channel:s1.jsonl:call-1");
		expect(pending?.status).toBe("pending");

		db.completeOperation({
			kind: "channel_outbox",
			sessionId: "s1.jsonl",
			operationId: "send_file_to_channel:s1.jsonl:call-1",
			status: "completed",
			resultJson: JSON.stringify({ text: "sent", details: { channel: "feishu" } }),
			completedAt: "2026-01-01T00:00:02.000Z",
		});
		const completed = db.getOperation("channel_outbox", "s1.jsonl", "send_file_to_channel:s1.jsonl:call-1");
		expect(completed?.status).toBe("completed");
		expect(completed?.payloadJson).toContain("report.pdf");
		expect(completed?.resultJson).toContain("sent");

		// A still-pending row from the same timestamp must survive pruning.
		db.upsertOperationPending({
			kind: "question",
			sessionId: "s1.jsonl",
			operationId: "ask_user_question:s1.jsonl:call-2",
			payloadJson: JSON.stringify({ questionId: "q-2" }),
			createdAt: "2026-01-01T00:00:00.000Z",
		});
		const pruned = db.pruneCompletedOperations("2026-01-02T00:00:00.000Z");
		expect(pruned).toBe(1);
		expect(db.getOperation("channel_outbox", "s1.jsonl", "send_file_to_channel:s1.jsonl:call-1")).toBeNull();
		expect(db.getOperation("question", "s1.jsonl", "ask_user_question:s1.jsonl:call-2")?.status).toBe("pending");

		// Session delete removes all rows regardless of status.
		expect(db.deleteOperationsForSession("s1.jsonl")).toBe(1);
		expect(db.listOperationsBySession("s1.jsonl")).toEqual([]);
	});

	it("persists cancelled session questions in archived_json across database close and reopen", async () => {
		const db = await openStateDb(dataDir);
		expect(db).not.toBeNull();
		if (!db) return;

		const pending = { questionId: "q-cold", sessionId: "s1.jsonl", turnId: "t1", params: { questions: [] }, createdAt: "2026-01-01T00:00:00Z" };
		const cancelled = { ...pending, anchorEntryId: "entry-1" };

		db.updateSessionQuestionsInTransaction((current) => ({
			...current,
			"s1.jsonl": { pending },
		}));
		db.updateSessionQuestionsInTransaction((current) => ({
			...current,
			"s1.jsonl": { cancelled: [cancelled] },
		}));

		closeStateDb(dataDir);
		const reopened = await openStateDb(dataDir);
		expect(reopened?.getAllSessionQuestions()["s1.jsonl"]).toEqual({
			cancelled: [cancelled],
		});

		// Removing pending when none exists or clearing everything deletes the row cleanly.
		reopened?.updateSessionQuestionsInTransaction((current) => {
			const next = { ...current };
			delete next["s1.jsonl"];
			return next;
		});
		expect(reopened?.getAllSessionQuestions()["s1.jsonl"]).toBeUndefined();
	});

	it("persists, updates, and deletes session context usage snapshots", async () => {
		const db = await openStateDb(dataDir);
		expect(db).not.toBeNull();
		if (!db) return;

		expect(db.getSessionContextUsage("s1.jsonl")).toBeNull();
		db.upsertSessionContextUsage("s1.jsonl", JSON.stringify({ status: "ready", tokens: 1200 }), "deepseek:flash");
		expect(db.getSessionContextUsage("s1.jsonl")).toMatchObject({
			modelKey: "deepseek:flash",
			payloadJson: JSON.stringify({ status: "ready", tokens: 1200 }),
		});

		db.upsertSessionContextUsage("s1.jsonl", JSON.stringify({ status: "ready", tokens: 2400 }), "openai:gpt-5");
		expect(db.getSessionContextUsage("s1.jsonl")).toMatchObject({
			modelKey: "openai:gpt-5",
			payloadJson: JSON.stringify({ status: "ready", tokens: 2400 }),
		});

		db.deleteSessionContextUsage("s1.jsonl");
		expect(db.getSessionContextUsage("s1.jsonl")).toBeNull();
	});

	it("imports legacy workspace registry and session mappings and mutates workspaces atomically", async () => {
		mkdirSync(join(dataDir, "workspaces"), { recursive: true });
		mkdirSync(join(dataDir, "sessions"), { recursive: true });
		writeFileSync(
			join(dataDir, "workspaces", "registry.json"),
			JSON.stringify({
				workspaces: [
					{
						id: "ws-legacy",
						name: "Legacy Workspace",
						relPath: "legacy-a1b2c3d4",
						icon: "book",
						skillScope: "selected",
						skillNames: ["notes"],
						linkedWorkspaceIds: ["ws-linked"],
						isTemp: false,
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-02T00:00:00.000Z",
					},
					{
						id: "ws-linked",
						name: "Linked Workspace",
						relPath: "linked-11223344",
						isTemp: false,
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
					},
				],
				migratedUnboundToDefault: true,
			}),
		);
		writeFileSync(
			join(dataDir, "sessions", "workspaces.json"),
			JSON.stringify({
				"s-legacy.jsonl": "ws-legacy",
				"s-linked.jsonl": "ws-linked",
			}),
		);

		const db = await openStateDb(dataDir);
		expect(db).not.toBeNull();
		if (!db) return;

		expect(db.hasLegacyImport("workspaces/registry.json")).toBe(true);
		expect(db.hasLegacyImport("sessions/workspaces.json")).toBe(true);
		expect(db.workspaces.get("ws-legacy")).toMatchObject({
			name: "Legacy Workspace",
			icon: "book",
			skillScope: "selected",
			skillNames: ["notes"],
			linkedWorkspaceIds: ["ws-linked"],
		});
		expect(db.workspaces.getSessionWorkspaceId("s-legacy.jsonl")).toBe("ws-legacy");

		// Re-binding fails cleanly when workspace does not exist.
		expect(db.workspaces.bindSession("s-x.jsonl", "missing-ws")).toBe(false);
		expect(db.workspaces.hasSessionMapping("s-x.jsonl")).toBe(false);

		// Deleting linked workspace clears both dangling linkedWorkspaceIds and bound sessions atomically.
		const deleted = db.workspaces.deleteAtomic("ws-linked");
		expect(deleted?.id).toBe("ws-linked");
		expect(db.workspaces.get("ws-legacy")?.linkedWorkspaceIds).toEqual([]);
		expect(db.workspaces.getSessionWorkspaceId("s-linked.jsonl")).toBeNull();
	});

	it("imports legacy commands, attachments, and IM chat sessions (SCHEMA_V5) and deletes all session state atomically", async () => {
		mkdirSync(join(dataDir, "sessions"), { recursive: true });
		mkdirSync(join(dataDir, "channels"), { recursive: true });
		writeFileSync(
			join(dataDir, "sessions", "agent-commands.json"),
			JSON.stringify({
				"s-del.jsonl": [{ commandContent: "/recall", expandedContent: "expanded recall" }],
				"s-keep.jsonl": [{ commandContent: "/wiki", expandedContent: "expanded wiki" }],
			}),
		);
		writeFileSync(
			join(dataDir, "sessions", "attachments.json"),
			JSON.stringify({
				"s-del.jsonl": [{ promptContent: "see doc", attachments: { bindings: [], loose: [] }, timestamp: 100 }],
				"s-keep.jsonl": [{ promptContent: "keep doc", attachments: { bindings: [], loose: [] }, timestamp: 200 }],
			}),
		);
		writeFileSync(
			join(dataDir, "channels", "chat-sessions.json"),
			JSON.stringify({
				"feishu:chat-del": "s-del.jsonl",
				"feishu:chat-keep": "s-keep.jsonl",
			}),
		);

		const db = await openStateDb(dataDir);
		expect(db).not.toBeNull();
		if (!db) return;

		expect(db.hasLegacyImport("sessions/agent-commands.json")).toBe(true);
		expect(db.hasLegacyImport("sessions/attachments.json")).toBe(true);
		expect(db.hasLegacyImport("channels/chat-sessions.json")).toBe(true);
		expect(db.sessionExtras.listAgentCommands("s-del.jsonl")).toHaveLength(1);
		expect(db.sessionExtras.listAttachments("s-del.jsonl")).toHaveLength(1);
		expect(db.sessionExtras.getChatSession("feishu:chat-del")).toBe("s-del.jsonl");

		// Seed every remaining session-scoped table for both sessions.
		const ws = db.workspaces.createAtomic(() => ({
			id: "ws-shared",
			name: "Shared",
			relPath: "shared",
			createdAt: "2026-01-01T00:00:00Z",
			updatedAt: "2026-01-01T00:00:00Z",
			isTemp: false,
		}));
		for (const sid of ["s-del.jsonl", "s-keep.jsonl"]) {
			db.upsertTurnCreated({
				turnId: `turn-${sid}`,
				sessionId: sid,
				clientRequestId: `req-${sid}`,
				workspaceId: ws.id,
				createdAt: "2026-01-01T00:00:00Z",
				promptPreview: "hello",
			});
			db.upsertOperationPending({ kind: "question", sessionId: sid, operationId: `op-${sid}`, payloadJson: "{}" });
			db.upsertSessionTopic(sid, { topic: `Topic ${sid}`, generated: false, updatedAt: "2026-01-01T00:00:00Z" });
			db.upsertSessionChannel(sid, { origin: "feishu", channels: ["feishu"], updatedAt: "2026-01-01T00:00:00Z" });
			db.updateSessionQuestionsInTransaction((cur) => ({ ...cur, [sid]: { pending: { id: "q1" } } }));
			db.setSessionArchived(sid, true);
			db.upsertSessionContextUsage(sid, JSON.stringify({ status: "ready", tokens: 100 }), "m1");
			db.upsertWorkspaceFileAccess({
				sessionId: sid,
				workspaceId: ws.id,
				paths: ["note.md"],
				access: "write",
				seenAt: "2026-01-01T00:00:00Z",
			});
			db.workspaces.bindSession(sid, ws.id);
		}

		db.deleteSessionStateAtomic("s-del.jsonl");

		expect(db.getTurn("turn-s-del.jsonl")).toBeNull();
		expect(db.listOperationsBySession("s-del.jsonl")).toEqual([]);
		expect(db.getAllSessionTopics()["s-del.jsonl"]).toBeUndefined();
		expect(db.getSessionChannel("s-del.jsonl")).toBeNull();
		expect(db.getAllSessionQuestions()["s-del.jsonl"]).toBeUndefined();
		expect(db.getAllSessionArchives()["s-del.jsonl"]).toBeUndefined();
		expect(db.getSessionContextUsage("s-del.jsonl")).toBeNull();
		expect(db.getWorkspaceActivityForSession("s-del.jsonl")).toBeNull();
		expect(db.workspaces.getSessionWorkspaceId("s-del.jsonl")).toBeNull();
		expect(db.sessionExtras.listAgentCommands("s-del.jsonl")).toEqual([]);
		expect(db.sessionExtras.listAttachments("s-del.jsonl")).toEqual([]);
		expect(db.sessionExtras.getChatSession("feishu:chat-del")).toBeNull();

		// Other session state must remain completely untouched.
		expect(db.getTurn("turn-s-keep.jsonl")?.sessionId).toBe("s-keep.jsonl");
		expect(db.listOperationsBySession("s-keep.jsonl")).toHaveLength(1);
		expect(db.getAllSessionTopics()["s-keep.jsonl"]?.topic).toBe("Topic s-keep.jsonl");
		expect(db.getSessionChannel("s-keep.jsonl")?.origin).toBe("feishu");
		expect(db.getAllSessionQuestions()["s-keep.jsonl"]).toBeDefined();
		expect(db.getAllSessionArchives()["s-keep.jsonl"]).toBe(true);
		expect(db.getSessionContextUsage("s-keep.jsonl")).not.toBeNull();
		expect(db.getWorkspaceActivityForSession("s-keep.jsonl")?.files).toHaveLength(1);
		expect(db.workspaces.getSessionWorkspaceId("s-keep.jsonl")).toBe(ws.id);
		expect(db.sessionExtras.listAgentCommands("s-keep.jsonl")).toHaveLength(1);
		expect(db.sessionExtras.listAttachments("s-keep.jsonl")).toHaveLength(1);
		expect(db.sessionExtras.getChatSession("feishu:chat-keep")).toBe("s-keep.jsonl");
	});

	it("closes, quarantines corrupt state.db (+ sidecars), backs off retries, and recovers after backoff", async () => {
		const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
			DatabaseSync: { prototype: { close: () => void } };
		};
		const asyncDir = join(dataDir, "corrupt-async");
		const syncDir = join(dataDir, "corrupt-sync");
		mkdirSync(asyncDir, { recursive: true });
		mkdirSync(syncDir, { recursive: true });
		writeFileSync(stateDbPath(asyncDir), "NOT_A_SQLITE_DB");
		writeFileSync(`${stateDbPath(asyncDir)}-wal`, "CORRUPT_WAL");
		writeFileSync(stateDbPath(syncDir), "NOT_A_SQLITE_DB");

		let nowMs = Date.now();
		const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
		const closeSpy = vi.spyOn(DatabaseSync.prototype, "close");
		try {
			// Async open closes raw handle, quarantines state.db (and cleans/quarantines -wal), and sets retry backoff.
			await expect(openStateDb(asyncDir)).resolves.toBeNull();
			expect(closeSpy).toHaveBeenCalledTimes(1);
			expect(existsSync(stateDbPath(asyncDir))).toBe(false);
			expect(existsSync(`${stateDbPath(asyncDir)}-wal`)).toBe(false);
			const asyncFiles = readdirSync(asyncDir);
			expect(asyncFiles.some((f) => f.startsWith("state.db.corrupt."))).toBe(true);

			// Immediate retry stays in backoff without touching SQLite again.
			await expect(openStateDb(asyncDir)).resolves.toBeNull();
			expect(closeSpy).toHaveBeenCalledTimes(1);

			// After backoff elapses, a fresh healthy database is created.
			nowMs += 5_000;
			const recovered = await openStateDb(asyncDir);
			expect(recovered).not.toBeNull();
			expect(existsSync(stateDbPath(asyncDir))).toBe(true);

			// Sync open follows the exact same close + quarantine + backoff contract.
			expect(getOrOpenStateDbSync(syncDir)).toBeNull();
			expect(existsSync(stateDbPath(syncDir))).toBe(false);
			expect(readdirSync(syncDir).some((f) => f.startsWith("state.db.corrupt."))).toBe(true);
			expect(getOrOpenStateDbSync(syncDir)).toBeNull();
		} finally {
			nowSpy.mockRestore();
			closeSpy.mockRestore();
		}
	});
});
