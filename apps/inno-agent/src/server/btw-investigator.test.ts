import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRuntimePaths } from "../runtime.js";
import { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { investigateGlobalContext, readBoundedTextHeadAsync } from "./btw-investigator.js";

describe("btw-investigator", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("reads at most maxBytes from the head of large text files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "btw-bounded-"));
		tempDirs.push(dir);
		const bigFile = join(dir, "huge.txt");
		await writeFile(bigFile, "A".repeat(40_000), "utf-8");

		const head = await readBoundedTextHeadAsync(bigFile, 1_024);
		expect(head.truncated).toBe(true);
		expect(head.text.length).toBe(1_024);

		const smallFile = join(dir, "small.txt");
		await writeFile(smallFile, "hello world", "utf-8");
		const full = await readBoundedTextHeadAsync(smallFile, 1_024);
		expect(full.truncated).toBe(false);
		expect(full.text).toBe("hello world");
	});

	it("prioritizes session-bound and linked workspace files over unrelated workspaces and excludes self session", async () => {
		const root = await mkdtemp(join(tmpdir(), "btw-scope-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		await mkdir(paths.sessionDir, { recursive: true });
		await mkdir(paths.workspaceDir, { recursive: true });

		const registry = new WorkspaceRegistry(paths.workspaceDir, paths.dataDir);
		await registry.ensureBootstrappedAsync();
		const wsOther = await registry.createWorkspaceAsync({ name: "Other Project" });
		const wsLinked = await registry.createWorkspaceAsync({ name: "Linked Reference" });
		const wsCurrent = await registry.createWorkspaceAsync({ name: "Current Study" });

		const dirOther = (await registry.resolveWorkspaceDirAsync(wsOther))!;
		const dirLinked = (await registry.resolveWorkspaceDirAsync(wsLinked))!;
		const dirCurrent = (await registry.resolveWorkspaceDirAsync(wsCurrent))!;

		await writeFile(join(dirOther, "bayesian-notes.md"), "OTHER_WORKSPACE_CONTENT", "utf-8");
		await writeFile(join(dirLinked, "bayesian-guide.md"), "LINKED_WORKSPACE_CONTENT", "utf-8");
		await writeFile(join(dirCurrent, "bayesian-homework.md"), "CURRENT_WORKSPACE_CONTENT", "utf-8");

		const result = await investigateGlobalContext({
			dataDir: paths.dataDir,
			paths,
			workspaceRegistry: registry,
			question: "帮我看看 bayesian 相关的笔记内容",
			scope: "session",
			sessionId: "sess-current.jsonl",
			scopedWorkspaceIds: [wsCurrent.id, wsLinked.id],
		});

		expect(result.contextDigest).toContain("当前会话工作区");
		expect(result.refs[0]).toMatchObject({ type: "file", workspaceId: wsCurrent.id, path: "bayesian-homework.md" });
		expect(result.refs[1]).toMatchObject({ type: "file", workspaceId: wsLinked.id, path: "bayesian-guide.md" });
		expect(result.contextDigest).toContain("CURRENT_WORKSPACE_CONTENT");
		expect(result.contextDigest).toContain("LINKED_WORKSPACE_CONTENT");
	});
});
