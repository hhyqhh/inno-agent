import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDirectoryZipFile, readWorkspaceTreeWithMeta, ZipArchiveTooLargeError } from "./workspace-fs.js";

describe("createDirectoryZipFile", () => {
	let root: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "inno-ws-fs-test-"));
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("creates a temp zip archive on disk and deletes it via idempotent cleanup()", async () => {
		await writeFile(join(root, "note.txt"), "hello world");
		const zip = await createDirectoryZipFile(root);
		expect(zip.size).toBeGreaterThan(0);
		await expect(access(zip.zipPath)).resolves.toBeUndefined();
		await zip.cleanup();
		await zip.cleanup();
		await expect(access(zip.zipPath)).rejects.toThrow();
	});

	it("rejects folders exceeding file count or source byte limits", async () => {
		await writeFile(join(root, "a.txt"), "12345");
		await writeFile(join(root, "b.txt"), "67890");
		await expect(createDirectoryZipFile(root, { maxFiles: 1 })).rejects.toBeInstanceOf(ZipArchiveTooLargeError);
		await expect(createDirectoryZipFile(root, { maxSourceBytes: 8 })).rejects.toBeInstanceOf(ZipArchiveTooLargeError);
	});

	it("hides only Inno-owned staging names from the workspace tree", async () => {
		await writeFile(join(root, ".inno-15d303b0-d90a-45ac-9032-a223a7beefdc.tmp"), "partial");
		await writeFile(join(root, ".inno-notes.tmp"), "user file");
		const tree = await readWorkspaceTreeWithMeta(root);
		expect(tree.children.map((entry) => entry.name)).toEqual([".inno-notes.tmp"]);
	});

	it("enforces global maxNodes budget and reports truncation across nested dirs (P6)", async () => {
		await mkdir(join(root, "dirA"), { recursive: true });
		await mkdir(join(root, "dirB"), { recursive: true });
		for (let i = 0; i < 6; i += 1) {
			await writeFile(join(root, "dirA", `a-${i}.txt`), "x");
			await writeFile(join(root, "dirB", `b-${i}.txt`), "x");
		}
		const bounded = await readWorkspaceTreeWithMeta(root, { maxNodes: 5, concurrency: 2 });
		expect(bounded.truncated).toBe(true);
		expect(bounded.nodeCount).toBeLessThanOrEqual(5);

		const full = await readWorkspaceTreeWithMeta(root, { maxNodes: 50, concurrency: 4 });
		expect(full.truncated).toBe(false);
		expect(full.nodeCount).toBe(14);
	});
});
