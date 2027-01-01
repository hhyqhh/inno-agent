import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	getWorkspaceFileActivitiesAsync,
	listWorkspaceWriteActivity,
	recordToolWorkspaceActivity,
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
	resetWorkspaceActivityStoreForTests,
	workspaceActivityMetadataPath,
} from "./workspace-activity-store.js";
import { traceMetadataPath } from "./trace-store.js";
import { recordSessionAttachmentsAsync, resetAttachmentsStoreForTests } from "./attachments-store.js";
import { flushAllJsonWrites } from "../storage/file-store.js";
import { stateDbPath } from "../storage/state-db.js";

let dir: string;
let root: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "workspace-activity-"));
	root = join(dir, "workspace");
	mkdirSync(root, { recursive: true });
	resetWorkspaceActivityStoreForTests();
});

afterEach(async () => {
	await flushAllJsonWrites();
	resetAttachmentsStoreForTests(dir);
	resetWorkspaceActivityStoreForTests(dir);
	rmSync(dir, { recursive: true, force: true });
});

describe("workspace activity sidecar", () => {
	it("projects write activity by workspace without duplicating paths or including reads", async () => {
		const record = (sessionId: string, workspaceId: string, path: string, access: "read" | "write", seenAt: string) =>
			recordWorkspaceFileAccess(dir, { sessionId, workspaceId, workspaceRoot: root, paths: [path], access, seenAt });
		record("s1", "w1", "report.md", "write", "2026-10-20T10:00:00Z");
		record("s2", "w1", "report.md", "write", "2026-10-24T10:00:00Z");
		record("s1", "w1", "read.md", "read", "2026-10-25T10:00:00Z");
		record("s3", "w2", "foreign.md", "write", "2026-10-25T10:00:00Z");
		expect((await listWorkspaceWriteActivity(dir, "w1")).files).toEqual([{ path: "report.md", lastSeenAt: "2026-10-24T10:00:00Z", sessionId: "s2" }]);
		await flushAllJsonWrites();
		resetWorkspaceActivityStoreForTests();
		expect((await listWorkspaceWriteActivity(dir, "w1")).files).toHaveLength(1);
	});
	it("merges read and write access without storing content", async () => {
		writeFileSync(join(root, "notes.md"), "secret content");
		recordWorkspaceFileAccess(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root, paths: ["notes.md"], access: "read" });
		recordToolWorkspaceActivity(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root, toolName: "write_file", args: { path: "notes.md" } });
		recordWorkspaceAttachmentActivity(dir, {
			sessionId: "s1",
			workspaceId: "w1",
			workspaceRoot: root,
			attachments: { bindings: [], loose: [{ path: "notes.md", kind: "file", source: "workspace" }] },
		});
		await flushAllJsonWrites();
		const persistedPath = existsSync(stateDbPath(dir)) ? stateDbPath(dir) : workspaceActivityMetadataPath(dir);
		const body = readFileSync(persistedPath);
		expect(body.includes(Buffer.from("secret content"))).toBe(false);
		expect(await getWorkspaceFileActivitiesAsync(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root })).toMatchObject({
			trackingIncomplete: false,
			files: [{ sessionId: "s1", workspaceId: "w1", path: "notes.md", access: "read_write" }],
		});
	});

	it("marks indirect shell access incomplete and ignores dependency paths", async () => {
		mkdirSync(join(root, "node_modules"), { recursive: true });
		writeFileSync(join(root, "node_modules", "ignored.js"), "x");
		recordToolWorkspaceActivity(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root, toolName: "bash", args: { command: "cat notes.md" } });
		recordWorkspaceFileAccess(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root, paths: ["node_modules/ignored.js", "agent.md"], access: "read" });
		const activity = await getWorkspaceFileActivitiesAsync(dir, { sessionId: "s1", workspaceId: "w1", workspaceRoot: root });
		expect(activity.trackingIncomplete).toBe(true);
		expect(activity.files.map((file) => file.path)).toEqual(["agent.md"]);
		await flushAllJsonWrites();
		expect(existsSync(stateDbPath(dir)) || existsSync(workspaceActivityMetadataPath(dir))).toBe(true);
	});

	it("recovers explicit paths from legacy traces and marks the estimate incomplete", async () => {
		writeFileSync(join(root, "legacy.md"), "old");
		mkdirSync(join(dir, "sessions"), { recursive: true });
		writeFileSync(traceMetadataPath(dir), JSON.stringify({
			"s1": [{
				assistantIndex: 0,
				events: [{
					occurredAt: "2026-09-17T00:00:00.000Z",
					event: { type: "tool_start", workspaceId: "w1", toolName: "read", args: { path: "legacy.md" } },
				}],
			}],
		}));
		const activity = await getWorkspaceFileActivitiesAsync(dir, {
			sessionId: "s1",
			workspaceId: "w1",
			workspaceRoot: root,
			hasSessionHistory: true,
		});
		expect(activity.files).toEqual([expect.objectContaining({ path: "legacy.md", access: "read" })]);
		expect(activity.trackingIncomplete).toBe(true);
	});

	it("does not attribute unscoped or other-workspace legacy traces", async () => {
		writeFileSync(join(root, "same.md"), "current workspace");
		mkdirSync(join(dir, "sessions"), { recursive: true });
		writeFileSync(traceMetadataPath(dir), JSON.stringify({
			"s1": [{
				assistantIndex: 0,
				events: [
					{
						occurredAt: "2026-09-17T00:00:00.000Z",
						event: { type: "tool_start", workspaceId: "w2", toolName: "read", args: { path: "same.md" } },
					},
					{
						occurredAt: "2026-09-17T00:00:01.000Z",
						event: { type: "tool_start", toolName: "read", args: { path: "same.md" } },
					},
				],
			}],
		}));

		const activity = await getWorkspaceFileActivitiesAsync(dir, {
			sessionId: "s1",
			workspaceId: "w1",
			workspaceRoot: root,
			hasSessionHistory: true,
		});
		expect(activity.files).toEqual([]);
		expect(activity.trackingIncomplete).toBe(true);
	});

	it("recovers attachment activity asynchronously from StateDb without creating missing state.db on trace-only sessions", async () => {
		writeFileSync(join(root, "brief.pdf"), "pdf");
		await recordSessionAttachmentsAsync(dir, "s-att.jsonl", {
			promptContent: "read brief.pdf",
			attachments: { bindings: [], loose: [{ path: "brief.pdf", kind: "pdf", source: "workspace" }] },
			timestamp: 1_700_000_000_000,
			workspaceId: "w1",
		});

		const activity = await getWorkspaceFileActivitiesAsync(dir, {
			sessionId: "s-att.jsonl",
			workspaceId: "w1",
			workspaceRoot: root,
		});
		expect(activity.files).toEqual([
			expect.objectContaining({ sessionId: "s-att.jsonl", workspaceId: "w1", path: "brief.pdf", access: "read" }),
		]);
		expect(activity.trackingIncomplete).toBe(true);
	});
});
