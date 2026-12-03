import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { flushAllJsonWrites } from "../storage/file-store.js";
import { WorkspaceRegistry } from "./workspace-registry.js";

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
});
