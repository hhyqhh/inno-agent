import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkWorkspaceMutationPath } from "./workspace-path-guard.js";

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
