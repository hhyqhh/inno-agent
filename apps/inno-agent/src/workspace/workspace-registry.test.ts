import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeStateDb, openStateDb } from "../storage/state-db.js";
import { TEMP_WORKSPACE_ID, WorkspaceRegistry } from "./workspace-registry.js";

describe("WorkspaceRegistry StateDb & async lifecycle", () => {
	let root: string;
	let dataDir: string;
	let registry: WorkspaceRegistry;

	beforeEach(async () => {
		root = mkdtempSync(join(tmpdir(), "inno-ws-links-"));
		dataDir = join(root, "data");
		registry = new WorkspaceRegistry(join(root, "workspaces"), dataDir);
		await registry.ensureBootstrappedAsync();
	});

	afterEach(() => {
		vi.restoreAllMocks();
		closeStateDb(dataDir);
		rmSync(root, { recursive: true, force: true });
	});

	it("resolves linked workspace directories and related session IDs for a session", async () => {
		const bank = await registry.createWorkspaceAsync({ name: "题库", purpose: "历年真题与例题" });
		const templates = await registry.createWorkspaceAsync({ name: "模板" });
		const unrelated = await registry.createWorkspaceAsync({ name: "无关空间" });
		const main = await registry.createWorkspaceAsync({
			name: "数学备课",
			purpose: "准备课堂练习",
			linkedWorkspaceIds: [bank.id, templates.id],
		});

		expect(await registry.bindSessionAsync("s-active.jsonl", main.id)).toBe(true);
		expect(await registry.bindSessionAsync("s-main-old.jsonl", main.id)).toBe(true);
		expect(await registry.bindSessionAsync("s-bank.jsonl", bank.id)).toBe(true);
		expect(await registry.bindSessionAsync("s-unrelated.jsonl", unrelated.id)).toBe(true);

		const ctx = await registry.getSessionWorkspaceContext("s-active.jsonl");
		expect(ctx).toBeDefined();
		expect(ctx!.workspace.id).toBe(main.id);
		expect(ctx!.linkedWorkspaces.map((w) => ({ id: w.id, name: w.name, purpose: w.purpose }))).toEqual([
			{ id: bank.id, name: "题库", purpose: "历年真题与例题" },
			{ id: templates.id, name: "模板", purpose: undefined },
		]);
		expect(ctx!.linkedWorkspaces[0].absDir).toBe(await registry.resolveWorkspaceDirAsync(bank));
		expect(new Set(ctx!.relatedSessionIds)).toEqual(new Set(["s-main-old.jsonl", "s-bank.jsonl"]));
	});

	it("cleans dangling linkedWorkspaceIds when a referenced workspace is deleted", async () => {
		const bank = await registry.createWorkspaceAsync({ name: "题库" });
		const templates = await registry.createWorkspaceAsync({ name: "模板" });
		const main = await registry.createWorkspaceAsync({
			name: "数学备课",
			linkedWorkspaceIds: [bank.id, templates.id],
		});
		await registry.bindSessionAsync("s-active.jsonl", main.id);

		expect(await registry.deleteWorkspaceAsync(bank.id)).toBe(true);

		const updated = await registry.getWorkspaceAsync(main.id);
		expect(updated?.linkedWorkspaceIds).toEqual([templates.id]);

		const ctx = await registry.getSessionWorkspaceContext("s-active.jsonl");
		expect(ctx?.linkedWorkspaces.map((w) => w.id)).toEqual([templates.id]);
	});

	it("awaits persistence directly so fresh registry instances immediately read committed mutations", async () => {
		const ws = await registry.createWorkspaceAsync({ name: "物理实验" });
		expect(await registry.bindSessionAsync("s-cache.jsonl", ws.id)).toBe(true);
		expect(await registry.getSessionWorkspaceIdAsync("s-cache.jsonl")).toBe(ws.id);

		const externalDir = join(root, "ext-physics");
		mkdirSync(externalDir, { recursive: true });
		const moved = await registry.updateWorkspaceLocationAsync(ws.id, externalDir);
		expect(moved?.externalPath).toBe(externalDir);

		const reloaded = new WorkspaceRegistry(join(root, "workspaces"), dataDir);
		expect(await reloaded.getSessionWorkspaceIdAsync("s-cache.jsonl")).toBe(ws.id);
		expect(await reloaded.getWorkspaceAsync(ws.id)).toMatchObject({
			name: "物理实验",
			externalPath: externalDir,
		});
	});

	it("shares committed updates immediately across separate WorkspaceRegistry instances", async () => {
		const peer = new WorkspaceRegistry(join(root, "workspaces"), dataDir);
		const wsA = await registry.createWorkspaceAsync({ name: "进程A空间" });
		const wsB = await peer.createWorkspaceAsync({ name: "进程B空间" });
		await registry.bindSessionAsync("s-a.jsonl", wsA.id);
		await peer.bindSessionAsync("s-b.jsonl", wsB.id);

		expect((await registry.getWorkspaceAsync(wsB.id))?.name).toBe("进程B空间");
		expect((await peer.getWorkspaceAsync(wsA.id))?.name).toBe("进程A空间");
		expect(await registry.getSessionWorkspaceIdAsync("s-b.jsonl")).toBe(wsB.id);
		expect(await peer.getSessionWorkspaceIdAsync("s-a.jsonl")).toBe(wsA.id);
	});

	it("falls back dangling session bindings to tmp across legacy import and live lists", async () => {
		const legacyRoot = mkdtempSync(join(tmpdir(), "inno-ws-legacy-"));
		const legacyDataDir = join(legacyRoot, "data");
		const legacyWsDir = join(legacyRoot, "workspaces");
		try {
			mkdirSync(join(legacyDataDir, "workspaces"), { recursive: true });
			mkdirSync(join(legacyDataDir, "sessions"), { recursive: true });
			writeFileSync(
				join(legacyDataDir, "workspaces", "registry.json"),
				JSON.stringify({
					workspaces: [{
						id: "ws-valid",
						name: "有效工作区",
						relPath: "valid-1234",
						createdAt: "2026-01-01T00:00:00.000Z",
						updatedAt: "2026-01-01T00:00:00.000Z",
						isTemp: false,
					}],
				}),
				"utf8",
			);
			writeFileSync(
				join(legacyDataDir, "sessions", "workspaces.json"),
				JSON.stringify({ "s-valid.jsonl": "ws-valid", "s-dangling.jsonl": "deleted-ws" }),
				"utf8",
			);

			const fresh = new WorkspaceRegistry(legacyWsDir, legacyDataDir);
			await fresh.ensureBootstrappedAsync();
			expect(await fresh.getSessionWorkspaceIdAsync("s-valid.jsonl")).toBe("ws-valid");
			expect(await fresh.getSessionWorkspaceIdAsync("s-dangling.jsonl")).toBe(TEMP_WORKSPACE_ID);

			const allSessionIds = ["s-valid.jsonl", "s-dangling.jsonl", "s-unbound.jsonl"];
			const tmpRow = (await fresh.listWorkspacesAsync(allSessionIds)).find((w) => w.id === TEMP_WORKSPACE_ID);
			expect(tmpRow?.sessionIds).toEqual(["s-dangling.jsonl", "s-unbound.jsonl"]);
		} finally {
			closeStateDb(legacyDataDir);
			rmSync(legacyRoot, { recursive: true, force: true });
		}
	});

	it("persists workspace icon on create/update and rejects invalid or temp icon ids", async () => {
		const ws = await registry.createWorkspaceAsync({ name: "论文精读", icon: "book" });
		expect(ws.icon).toBe("book");
		expect((await registry.updateWorkspaceAsync(ws.id, { icon: "cube" }))?.icon).toBe("cube");
		expect((await registry.updateWorkspaceAsync(ws.id, { icon: "classic-plan" }))?.icon).toBe("classic-plan");
		await expect(registry.createWorkspaceAsync({ name: "Bad", icon: "temp" as never })).rejects.toThrow(/icon/);
		await expect(registry.updateWorkspaceAsync(ws.id, { icon: "invalid" as never })).rejects.toThrow(/icon/);

		const reloaded = new WorkspaceRegistry(join(root, "workspaces"), dataDir);
		expect((await reloaded.getWorkspaceAsync(ws.id))?.icon).toBe("classic-plan");
	});

	it("surfaces persistence failures instead of returning false-positive success", async () => {
		// 1. StateDb write failure propagates directly from bindSessionAsync.
		const ws = await registry.createWorkspaceAsync({ name: "FailSafe" });
		const db = await openStateDb(dataDir);
		expect(db).not.toBeNull();
		const spy = vi.spyOn(db!.workspaces, "bindSession").mockImplementationOnce(() => {
			throw new Error("SQLITE_READONLY");
		});
		await expect(registry.bindSessionAsync("s-fail.jsonl", ws.id)).rejects.toThrow(/SQLITE_READONLY/);
		expect(spy).toHaveBeenCalledTimes(1);
		expect(await registry.getSessionWorkspaceIdAsync("s-fail.jsonl")).toBe(TEMP_WORKSPACE_ID);

		// 2. Fallback JSON persistence failure when dataDir cannot be written also rejects cleanly.
		const blockedRoot = mkdtempSync(join(tmpdir(), "inno-ws-unwritable-"));
		const blockedDataPath = join(blockedRoot, "data-is-a-file");
		writeFileSync(blockedDataPath, "blocker", "utf8");
		try {
			const broken = new WorkspaceRegistry(join(blockedRoot, "workspaces"), blockedDataPath);
			await expect(broken.createWorkspaceAsync({ name: "Blocked" })).rejects.toThrow();
		} finally {
			closeStateDb(blockedDataPath);
			rmSync(blockedRoot, { recursive: true, force: true });
		}
	});
});
