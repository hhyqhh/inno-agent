import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import { TEMP_WORKSPACE_ID, WorkspaceRegistry } from "./workspace-registry.js";

describe("WorkspaceRegistry linked workspaces", () => {
	let root: string;
	let registry: WorkspaceRegistry;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "inno-ws-links-"));
		registry = new WorkspaceRegistry(join(root, "workspaces"), join(root, "data"));
		registry.ensureBootstrapped();
	});

	afterEach(async () => {
		await flushAllJsonWrites();
		rmSync(root, { recursive: true, force: true });
	});

	it("resolves linked workspace directories and related session IDs for a session", async () => {
		const bank = registry.createWorkspace({ name: "题库", purpose: "历年真题与例题" });
		const templates = registry.createWorkspace({ name: "模板" });
		const unrelated = registry.createWorkspace({ name: "无关空间" });
		const main = registry.createWorkspace({
			name: "数学备课",
			purpose: "准备课堂练习",
			linkedWorkspaceIds: [bank.id, templates.id],
		});

		registry.bindSession("s-active.jsonl", main.id);
		registry.bindSession("s-main-old.jsonl", main.id);
		registry.bindSession("s-bank.jsonl", bank.id);
		registry.bindSession("s-unrelated.jsonl", unrelated.id);

		const ctx = await registry.getSessionWorkspaceContext("s-active.jsonl");
		expect(ctx).toBeDefined();
		expect(ctx!.workspace.id).toBe(main.id);
		expect(ctx!.linkedWorkspaces.map((w) => ({ id: w.id, name: w.name, purpose: w.purpose }))).toEqual([
			{ id: bank.id, name: "题库", purpose: "历年真题与例题" },
			{ id: templates.id, name: "模板", purpose: undefined },
		]);
		expect(ctx!.linkedWorkspaces[0].absDir).toBe(registry.resolveWorkspaceDir(bank.id));
		expect(new Set(ctx!.relatedSessionIds)).toEqual(new Set(["s-main-old.jsonl", "s-bank.jsonl"]));
	});

	it("cleans dangling linkedWorkspaceIds when a referenced workspace is deleted", async () => {
		const bank = registry.createWorkspace({ name: "题库" });
		const templates = registry.createWorkspace({ name: "模板" });
		const main = registry.createWorkspace({
			name: "数学备课",
			linkedWorkspaceIds: [bank.id, templates.id],
		});
		registry.bindSession("s-active.jsonl", main.id);

		expect(registry.deleteWorkspace(bank.id)).toBe(true);

		const updated = registry.getWorkspace(main.id);
		expect(updated?.linkedWorkspaceIds).toEqual([templates.id]);

		const ctx = await registry.getSessionWorkspaceContext("s-active.jsonl");
		expect(ctx?.linkedWorkspaces.map((w) => w.id)).toEqual([templates.id]);
	});

	it("persists cached mutations asynchronously so a fresh registry reloads them", async () => {
		const ws = registry.createWorkspace({ name: "物理实验" });
		registry.bindSession("s-cache.jsonl", ws.id);
		expect(registry.getSessionWorkspaceId("s-cache.jsonl")).toBe(ws.id);

		await flushAllJsonWrites();
		const reloaded = new WorkspaceRegistry(join(root, "workspaces"), join(root, "data"));
		expect(reloaded.getSessionWorkspaceId("s-cache.jsonl")).toBe(ws.id);
		expect(reloaded.getWorkspace(ws.id)?.name).toBe("物理实验");
	});

	it("preserves concurrent updates across separate WorkspaceRegistry instances and reloads external writes", async () => {
		await flushAllJsonWrites();
		const peer = new WorkspaceRegistry(join(root, "workspaces"), join(root, "data"));
		const wsA = registry.createWorkspace({ name: "进程A空间" });
		const wsB = peer.createWorkspace({ name: "进程B空间" });
		registry.bindSession("s-a.jsonl", wsA.id);
		peer.bindSession("s-b.jsonl", wsB.id);

		await flushAllJsonWrites();

		// Both registries must see both workspaces and both session bindings via revision invalidation.
		expect(registry.getWorkspace(wsB.id)?.name).toBe("进程B空间");
		expect(peer.getWorkspace(wsA.id)?.name).toBe("进程A空间");
		expect(registry.getSessionWorkspaceId("s-b.jsonl")).toBe(wsB.id);
		expect(peer.getSessionWorkspaceId("s-a.jsonl")).toBe(wsA.id);
	});

	it("falls back dangling session bindings to tmp across sync/async lookups and listings", async () => {
		const active = registry.createWorkspace({ name: "有效工作区" });
		registry.bindSession("s-valid.jsonl", active.id);
		await flushAllJsonWrites();

		// Simulate a crash/manual edit leaving a session bound to a non-existent workspace id.
		const sessionsDir = join(root, "data", "sessions");
		mkdirSync(sessionsDir, { recursive: true });
		writeFileSync(
			join(sessionsDir, "workspaces.json"),
			JSON.stringify({ "s-valid.jsonl": active.id, "s-dangling.jsonl": "deleted-ws" }),
			"utf8",
		);

		const fresh = new WorkspaceRegistry(join(root, "workspaces"), join(root, "data"));
		expect(fresh.getSessionWorkspaceId("s-dangling.jsonl")).toBe(TEMP_WORKSPACE_ID);
		expect(await fresh.getSessionWorkspaceIdAsync("s-dangling.jsonl")).toBe(TEMP_WORKSPACE_ID);

		const allSessionIds = ["s-valid.jsonl", "s-dangling.jsonl", "s-unbound.jsonl"];
		const syncTmp = fresh.listWorkspaces(allSessionIds).find((w) => w.id === TEMP_WORKSPACE_ID);
		const asyncTmp = (await fresh.listWorkspacesAsync(allSessionIds)).find((w) => w.id === TEMP_WORKSPACE_ID);
		expect(syncTmp?.sessionIds).toEqual(["s-dangling.jsonl", "s-unbound.jsonl"]);
		expect(asyncTmp?.sessionIds).toEqual(["s-dangling.jsonl", "s-unbound.jsonl"]);
	});

	it("persists workspace icon on create/update and rejects invalid or temp icon ids", async () => {
		const ws = registry.createWorkspace({ name: "论文精读", icon: "book" });
		expect(ws.icon).toBe("book");
		expect(registry.updateWorkspace(ws.id, { icon: "cube" })?.icon).toBe("cube");
		expect(registry.updateWorkspace(ws.id, { icon: "classic-plan" })?.icon).toBe("classic-plan");
		expect(() => registry.createWorkspace({ name: "Bad", icon: "temp" as never })).toThrow(/icon/);
		expect(() => registry.updateWorkspace(ws.id, { icon: "invalid" as never })).toThrow(/icon/);

		await flushAllJsonWrites();
		const reloaded = new WorkspaceRegistry(join(root, "workspaces"), join(root, "data"));
		expect(reloaded.getWorkspace(ws.id)?.icon).toBe("classic-plan");
	});
});
