import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

	it("routes sensitive workspace writes through PermissionBridge approval cards", async () => {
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

		// Writing .git/hooks/pre-commit allows when explicitly approved.
		const allowPromise = guard({ toolName: "write", input: { path: ".git/hooks/pre-commit" } });
		const reqEvent = events.find((e) => e.type === "permission_request" && e.path === ".git/hooks/pre-commit")!;
		bridge.respond({ sessionId: "s1", turnId: "t1", requestId: String(reqEvent.requestId), decision: "allow_once" });
		await expect(allowPromise).resolves.toBeUndefined();
	});
});
