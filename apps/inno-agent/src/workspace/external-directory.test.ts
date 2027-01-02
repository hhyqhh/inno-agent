import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeStateDb } from "../storage/state-db.js";
import {
	copyManagedWorkspaceFilesAsync,
	DesktopDirectoryGrantStore,
	hasUserVisibleFilesAsync,
	validateExternalWorkspaceDirAsync,
	verifyDesktopGrantSecret,
} from "./external-directory.js";
import { WorkspaceRegistry } from "./workspace-registry.js";

describe("external-directory guards and migration", () => {
	let root: string;
	let dataDir: string;
	let workspaceDir: string;
	let externalDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "inno-ext-ws-"));
		dataDir = join(root, "data");
		workspaceDir = join(root, "managed-workspaces");
		externalDir = join(root, "gaokao");
		mkdirSync(dataDir, { recursive: true });
		mkdirSync(workspaceDir, { recursive: true });
		mkdirSync(externalDir, { recursive: true });
	});

	afterEach(() => {
		closeStateDb(dataDir);
		rmSync(root, { recursive: true, force: true });
	});

	it("accepts a valid local folder and blocks dangerous or internal roots", async () => {
		const forbidden = { dataDir, workspaceDir };

		const ok = await validateExternalWorkspaceDirAsync(externalDir, forbidden);
		expect(ok.ok).toBe(true);

		const homeRes = await validateExternalWorkspaceDirAsync(homedir(), forbidden);
		expect(homeRes.ok).toBe(false);

		const rootPath = process.platform === "win32" ? "C:\\" : "/";
		const rootRes = await validateExternalWorkspaceDirAsync(rootPath, forbidden);
		expect(rootRes.ok).toBe(false);

		const dataRes = await validateExternalWorkspaceDirAsync(dataDir, forbidden);
		expect(dataRes.ok).toBe(false);

		const wsRootRes = await validateExternalWorkspaceDirAsync(workspaceDir, forbidden);
		expect(wsRootRes.ok).toBe(false);

		// Subdirectories starting with ".." inside a protected root must still be blocked.
		const dotDotSub = join(dataDir, "..hidden-sub");
		mkdirSync(dotDotSub, { recursive: true });
		const dotDotRes = await validateExternalWorkspaceDirAsync(dotDotSub, forbidden);
		expect(dotDotRes.ok).toBe(false);

		// Managed workspace directory and any nested child must both be blocked.
		const managedWs = join(workspaceDir, "ws-managed");
		const managedSub = join(managedWs, "nested");
		mkdirSync(managedSub, { recursive: true });
		const managedSubRes = await validateExternalWorkspaceDirAsync(managedSub, {
			...forbidden,
			managedWorkspaceDirs: [managedWs],
		});
		expect(managedSubRes.ok).toBe(false);

		// Copying into a nested child of source must be a no-op (no infinite recursion).
		writeFileSync(join(managedWs, "doc.md"), "content");
		const nestedCopy = await copyManagedWorkspaceFilesAsync(managedWs, managedSub);
		expect(nestedCopy).toEqual({ copied: 0, skippedConflicts: [], failed: 0 });

		const filePath = join(externalDir, "note.md");
		writeFileSync(filePath, "hello");
		const fileRes = await validateExternalWorkspaceDirAsync(filePath, forbidden);
		expect(fileRes.ok).toBe(false);
	});

	it("issues single-use directory grants bound to the exact real path", () => {
		const store = new DesktopDirectoryGrantStore(60_000);
		const token = store.issueGrant(externalDir);

		expect(store.consumeGrant(token, join(root, "other"))).toBe(false);
		expect(store.consumeGrant(token, externalDir)).toBe(true);
		// Second consumption must fail (single-use).
		expect(store.consumeGrant(token, externalDir)).toBe(false);
	});

	it("verifies desktop grant secret in constant time", () => {
		expect(verifyDesktopGrantSecret("secret-123", "secret-123")).toBe(true);
		expect(verifyDesktopGrantSecret("secret-124", "secret-123")).toBe(false);
		expect(verifyDesktopGrantSecret(undefined, "secret-123")).toBe(false);
		expect(verifyDesktopGrantSecret("secret-123", undefined)).toBe(false);
	});

	it("copies managed files into external dir while skipping existing conflicts and symlinks", async () => {
		const managed = join(workspaceDir, "ws-src");
		mkdirSync(join(managed, "sub"), { recursive: true });
		writeFileSync(join(managed, "a.md"), "from-managed");
		writeFileSync(join(managed, "conflict.md"), "managed-version");
		writeFileSync(join(managed, "sub", "b.md"), "nested");
		const outside = join(root, "outside-secret.txt");
		writeFileSync(outside, "secret");
		symlinkSync(outside, join(managed, "escape-link.txt"));

		writeFileSync(join(externalDir, "conflict.md"), "original-user-file");

		expect(await hasUserVisibleFilesAsync(managed)).toBe(true);
		const result = await copyManagedWorkspaceFilesAsync(managed, externalDir);

		expect(result.copied).toBe(2);
		expect(result.skippedConflicts).toEqual(["conflict.md"]);
		expect(result.failed).toBe(0);
		expect(readFileSync(join(externalDir, "a.md"), "utf8")).toBe("from-managed");
		expect(readFileSync(join(externalDir, "sub", "b.md"), "utf8")).toBe("nested");
		// Existing user file must never be overwritten.
		expect(readFileSync(join(externalDir, "conflict.md"), "utf8")).toBe("original-user-file");
		// Symlink must not be copied.
		expect(existsSync(join(externalDir, "escape-link.txt"))).toBe(false);
	});

	it("never deletes user external directories when removing an external-bound workspace", async () => {
		const registry = new WorkspaceRegistry(workspaceDir, dataDir);

		writeFileSync(join(externalDir, "00_总控台.md"), "keep me");
		const ws = await registry.createWorkspaceAsync({ name: "高考", externalPath: externalDir });
		expect(ws.externalPath).toBe(externalDir);

		const resolved = await registry.resolveWorkspaceDirAsync(ws);
		expect(resolved).toBeTruthy();

		// Even with removeFiles=true, external directory must remain untouched.
		const deleted = await registry.deleteWorkspaceAsync(ws.id, { removeFiles: true });
		expect(deleted).toBe(true);
		expect(existsSync(join(externalDir, "00_总控台.md"))).toBe(true);
	});

	it("rebinds managed workspace to external directory and back to managed", async () => {
		const registry = new WorkspaceRegistry(workspaceDir, dataDir);

		const ws = await registry.createWorkspaceAsync({ name: "备课" });
		expect(ws.externalPath).toBeUndefined();

		const bound = await registry.updateWorkspaceLocationAsync(ws.id, externalDir);
		expect(bound?.externalPath).toBe(externalDir);

		const back = await registry.updateWorkspaceLocationAsync(ws.id, null);
		expect(back?.externalPath).toBeUndefined();
		expect(back?.relPath).toBeTruthy();
		expect(existsSync(externalDir)).toBe(true);
	});
});
