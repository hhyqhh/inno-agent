import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PermissionBridge } from "./permission-bridge.js";
import { checkWorkspaceMutationPath, classifyDangerousWorkspacePath } from "./workspace-path-guard.js";
import { registerWorkspaceGuards } from "./extensions/workspace-guard.js";
import type { RuntimePaths } from "../runtime.js";

let tempRoot: string | null = null;
afterEach(async () => {
	if (tempRoot) {
		await rm(tempRoot, { recursive: true, force: true });
		tempRoot = null;
	}
});

describe("workspace-path-guard & sensitive workspace mutation approval", () => {
	it("rejects NUL bytes and Windows UNC paths", async () => {
		tempRoot = await mkdtemp(join(tmpdir(), "ws-guard-"));
		expect(checkWorkspaceMutationPath(tempRoot, "foo\0bar.txt")).toMatchObject({ allowed: false, reason: "invalid_path" });
		expect(checkWorkspaceMutationPath(tempRoot, "\\\\attacker\\share\\doc.txt")).toMatchObject({ allowed: false, reason: "invalid_path" });
		expect(checkWorkspaceMutationPath(tempRoot, "//attacker/share/doc.txt")).toMatchObject({ allowed: false, reason: "invalid_path" });
	});

	it("classifies sensitive workspace files and directories", () => {
		expect(classifyDangerousWorkspacePath(".mcp.json").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath(".pi/mcp-adapter.json").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath(".git/hooks/post-checkout").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath(".vscode/tasks.json").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath(".skills/evil/SKILL.md").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath("agent.md").dangerous).toBe(true);
		expect(classifyDangerousWorkspacePath("notes/chapter1.md").dangerous).toBe(false);
	});

	it("routes sensitive workspace writes through PermissionBridge approval cards and hard-blocks .git metadata", async () => {
		tempRoot = await mkdtemp(join(tmpdir(), "ws-guard-"));
		const bridge = new PermissionBridge();
		const events: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (e) => events.push(e), timeoutMs: 5_000 });

		const handlers: Array<(event: Record<string, unknown>) => Promise<unknown>> = [];
		const fakePi = {
			on: (event: string, fn: (e: Record<string, unknown>) => Promise<unknown>) => {
				if (event === "tool_call") handlers.push(fn);
			},
		} as unknown as ExtensionAPI;

		registerWorkspaceGuards(fakePi, { workspaceDir: tempRoot } as RuntimePaths, { permissionBridge: bridge });
		const guard = handlers[0]!;

		// Ordinary workspace file passes without prompting.
		await expect(guard({ toolName: "write", input: { path: "notes.md" } })).resolves.toBeUndefined();
		expect(events).toHaveLength(0);

		// Writing .mcp.json triggers an approval card and blocks on deny.
		const denyPromise = guard({ toolName: "write", input: { path: ".mcp.json" } });
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({ type: "permission_request", toolName: "write", surface: "path", path: ".mcp.json" });
		const reqId1 = String(events[0]!.requestId);
		bridge.respond({ sessionId: "s1", turnId: "t1", requestId: reqId1, decision: "deny", reason: "禁止修改 MCP 配置" });
		await expect(denyPromise).resolves.toMatchObject({ block: true, reason: "禁止修改 MCP 配置" });

		// Writing Git metadata is blocked outright (no approval card): repository config can
		// execute commands on `git status` / `git diff`, so an allow would never be safe.
		await expect(guard({ toolName: "write", input: { path: ".git/hooks/pre-commit" } })).resolves.toMatchObject({
			block: true,
			reason: expect.stringContaining(".git"),
		});
		// No new approval card (the earlier deny only added a permission_resolved event).
		expect(events.filter((e) => e.type === "permission_request")).toHaveLength(1);

		// Writing .vscode/tasks.json allows when explicitly approved.
		const allowPromise = guard({ toolName: "write", input: { path: ".vscode/tasks.json" } });
		const reqEvent = events.find((e) => e.type === "permission_request" && e.path === ".vscode/tasks.json")!;
		bridge.respond({ sessionId: "s1", turnId: "t1", requestId: String(reqEvent.requestId), decision: "allow_once" });
		await expect(allowPromise).resolves.toBeUndefined();
	});
});

describe("workspace-path-guard", () => {
	let workspaceDir: string;

	beforeEach(() => {
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-workspace-guard-"));
	});

	afterEach(() => {
		rmSync(workspaceDir, { recursive: true, force: true });
	});

	it.each([
		".git",
		".git/config",
		".git/HEAD",
		".git/hooks/pre-commit",
		"nested/.git/config",
		".gitmodules",
		".gitattributes",
		"nested/.gitmodules",
		"nested/.gitattributes",
		".GIT/config",
		"@.git/config",
	])("blocks Git metadata mutation through %s", (requestedPath) => {
		expect(checkWorkspaceMutationPath(workspaceDir, requestedPath)).toMatchObject({
			allowed: false,
			reason: "git_metadata",
		});
	});

	it("blocks an absolute Git metadata path inside the workspace", () => {
		expect(checkWorkspaceMutationPath(workspaceDir, join(workspaceDir, ".git", "config"))).toMatchObject({
			allowed: false,
			reason: "git_metadata",
		});
	});

	it.skipIf(process.platform === "win32")("blocks a symlink alias that resolves into .git", () => {
		mkdirSync(join(workspaceDir, ".git"));
		symlinkSync(".git", join(workspaceDir, "metadata-alias"), "dir");
		expect(checkWorkspaceMutationPath(workspaceDir, "metadata-alias/config")).toMatchObject({
			allowed: false,
			reason: "git_metadata",
		});
	});

	it.skipIf(process.platform === "win32")("blocks .git even when it is a symlink to another directory", () => {
		mkdirSync(join(workspaceDir, "metadata"));
		symlinkSync("metadata", join(workspaceDir, ".git"), "dir");
		expect(checkWorkspaceMutationPath(workspaceDir, ".git/config")).toMatchObject({
			allowed: false,
			reason: "git_metadata",
		});
	});

	it.each(["notes.md", "nested/notes.md", ".gitignore", "git/config", "repository.git/config", ".gitmodules.backup"])(
		"continues to allow ordinary workspace mutation through %s",
		(requestedPath) => {
			expect(checkWorkspaceMutationPath(workspaceDir, requestedPath)).toMatchObject({ allowed: true });
		},
	);
});
