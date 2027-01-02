import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopDirectoryGrantStore } from "../../workspace/external-directory.js";
import { closeStateDb } from "../../storage/state-db.js";
import { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerWorkspacesRoutes, type WorkspacesRouteContext } from "./workspaces.js";

describe("workspace copyFromExternal routes", () => {
	let root: string;
	let dataDir: string;
	let workspaceDir: string;
	let externalDir: string;
	let registry: WorkspaceRegistry;
	let app: ReturnType<typeof routeTestApp>;

	beforeEach(() => {
		// Canonicalize macOS /var -> /private/var so grant tokens match validated real paths.
		root = realpathSync(mkdtempSync(join(tmpdir(), "inno-ws-copy-route-")));
		dataDir = join(root, "data");
		workspaceDir = join(root, "managed");
		externalDir = join(root, "source-folder");
		mkdirSync(dataDir, { recursive: true });
		mkdirSync(workspaceDir, { recursive: true });
		mkdirSync(join(externalDir, "node_modules", "pkg"), { recursive: true });
		mkdirSync(join(externalDir, ".git"), { recursive: true });
		writeFileSync(join(externalDir, "notes.md"), "original-notes");
		writeFileSync(join(externalDir, "node_modules", "pkg", "index.js"), "module.exports = 1;");
		writeFileSync(join(externalDir, ".git", "HEAD"), "ref: refs/heads/main");
		const outside = join(root, "secret.txt");
		writeFileSync(outside, "outside");
		symlinkSync(outside, join(externalDir, "escape.txt"));

		registry = new WorkspaceRegistry(workspaceDir, dataDir);
		const context = {
			workspaceRegistry: registry,
			dataDir,
			paths: { dataDir, workspaceDir, configDir: join(root, "config") },
			listSkillLibrary: async () => [],
		} as unknown as WorkspacesRouteContext;
		app = routeTestApp((router) => registerWorkspacesRoutes(router, context));
	});

	afterEach(() => {
		closeStateDb(dataDir);
		rmSync(root, { recursive: true, force: true });
	});

	it("creates a managed workspace copied verbatim from the authorized folder without touching the source", async () => {
		const grantToken = desktopDirectoryGrantStore.issueGrant(externalDir);
		const res = await requestJson(app, "POST", "/api/workspaces", {
			name: "Copied Course",
			externalPath: externalDir,
			grantToken,
			copyFromExternal: true,
		});

		expect(res.status).toBe(201);
		const body = res.body as { relPath: string; externalPath?: string };
		expect(body.externalPath).toBeUndefined();
		expect(body.relPath).toBeTruthy();

		const managedDir = join(workspaceDir, body.relPath);
		expect(readFileSync(join(managedDir, "notes.md"), "utf8")).toBe("original-notes");
		expect(readFileSync(join(managedDir, "node_modules", "pkg", "index.js"), "utf8")).toBe("module.exports = 1;");
		expect(readFileSync(join(managedDir, ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main");
		expect(existsSync(join(managedDir, "escape.txt"))).toBe(false);
		expect(readFileSync(join(externalDir, "notes.md"), "utf8")).toBe("original-notes");
		// Single-use grant must be consumed after creation.
		expect(desktopDirectoryGrantStore.hasValidGrant(grantToken, externalDir)).toBe(false);
	});

	it("detaches an external workspace into a managed copy and preserves existing managed files on conflict", async () => {
		const externalWs = await registry.createWorkspaceAsync({ name: "Bound WS", externalPath: externalDir });
		const detachGrant = desktopDirectoryGrantStore.issueGrant(externalDir);
		const detachRes = await requestJson(app, "PATCH", `/api/workspaces/${externalWs.id}/location`, {
			externalPath: externalDir,
			grantToken: detachGrant,
			copyFromExternal: true,
		});
		expect(detachRes.status).toBe(200);
		const detachBody = detachRes.body as {
			workspace: { relPath: string; externalPath?: string };
			migration: { copied: number; skippedConflicts: string[]; failed: number };
		};
		expect(detachBody.workspace.externalPath).toBeUndefined();
		expect(detachBody.migration.copied).toBe(3);
		expect(detachBody.migration.failed).toBe(0);
		expect(readFileSync(join(workspaceDir, detachBody.workspace.relPath, "notes.md"), "utf8")).toBe("original-notes");
		expect(existsSync(join(externalDir, "notes.md"))).toBe(true);

		const managedWs = await registry.createWorkspaceAsync({ name: "Managed WS" });
		const managedDir = join(workspaceDir, managedWs.relPath);
		writeFileSync(join(managedDir, "notes.md"), "keep-existing");
		const copyGrant = desktopDirectoryGrantStore.issueGrant(externalDir);
		const conflictRes = await requestJson(app, "PATCH", `/api/workspaces/${managedWs.id}/location`, {
			externalPath: externalDir,
			grantToken: copyGrant,
			copyFromExternal: true,
		});
		expect(conflictRes.status).toBe(200);
		const conflictBody = conflictRes.body as { migration: { copied: number; skippedConflicts: string[]; failed: number } };
		expect(conflictBody.migration.skippedConflicts).toEqual(["notes.md"]);
		expect(conflictBody.migration.copied).toBe(2);
		expect(readFileSync(join(managedDir, "notes.md"), "utf8")).toBe("keep-existing");
	});

	it("rejects combining migrateFiles and copyFromExternal or missing grant tokens", async () => {
		const ws = await registry.createWorkspaceAsync({ name: "Guard WS" });
		const bothRes = await requestJson(app, "PATCH", `/api/workspaces/${ws.id}/location`, {
			externalPath: externalDir,
			grantToken: desktopDirectoryGrantStore.issueGrant(externalDir),
			migrateFiles: true,
			copyFromExternal: true,
		});
		expect(bothRes.status).toBe(400);

		const unauthRes = await requestJson(app, "PATCH", `/api/workspaces/${ws.id}/location`, {
			externalPath: externalDir,
			copyFromExternal: true,
		});
		expect(unauthRes.status).toBe(403);
	});

	it("returns error instead of 200 on PUT /api/sessions/:id/workspace when persistence fails", async () => {
		const ws = await registry.createWorkspaceAsync({ name: "BindTarget" });
		vi.spyOn(registry, "bindSessionAsync").mockRejectedValueOnce(new Error("SQLITE_READONLY"));
		const res = await requestJson(app, "PUT", "/api/sessions/sess-1.jsonl/workspace", {
			workspaceId: ws.id,
		});
		expect(res.status).toBe(500);
	});
});
