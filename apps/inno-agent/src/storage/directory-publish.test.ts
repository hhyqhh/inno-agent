import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	onRename: null as ((from: string, to: string, realRename: (a: string, b: string) => Promise<void>) => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return {
		...actual,
		rename: (from: string, to: string) =>
			mocks.onRename ? mocks.onRename(from, to, actual.rename) : actual.rename(from, to),
	};
});

import { publishDirectoryAsync } from "./directory-publish.js";

describe("publishDirectoryAsync rollback safety", () => {
	let root: string;
	let staged: string;
	let target: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "inno-dir-publish-"));
		staged = join(root, "staged");
		target = join(root, "live");
		mkdirSync(staged, { recursive: true });
		mkdirSync(target, { recursive: true });
		writeFileSync(join(staged, "version.txt"), "new");
		writeFileSync(join(target, "version.txt"), "old");
	});

	afterEach(async () => {
		mocks.onRename = null;
		await rm(root, { recursive: true, force: true });
	});

	it("preserves the rollback error and cleans up .previous-* when post-promote abort rollback fails", async () => {
		const abort = new AbortController();
		mocks.onRename = async (from, to, realRename) => {
			if (from === staged && to === target) {
				await realRename(from, to);
				abort.abort();
				return;
			}
			if (from === target && to === staged) {
				throw Object.assign(new Error("post-promote rollback EIO"), { code: "EIO" });
			}
			await realRename(from, to);
		};

		await expect(publishDirectoryAsync(staged, target, abort.signal)).rejects.toThrow("post-promote rollback EIO");
		expect(await readFile(join(target, "version.txt"), "utf8")).toBe("new");
		expect(readdirSync(root).filter((name) => name.startsWith(".previous-"))).toEqual([]);
	});

	it("preserves the primary promote error even if restoring previous also fails", async () => {
		mocks.onRename = async (from, to, realRename) => {
			if (from === staged && to === target) {
				throw Object.assign(new Error("promote failed EIO"), { code: "EIO" });
			}
			if (from.includes(".previous-") && to === target) {
				throw Object.assign(new Error("restore failed EIO"), { code: "EIO" });
			}
			await realRename(from, to);
		};

		await expect(publishDirectoryAsync(staged, target)).rejects.toThrow("promote failed EIO");
		expect(existsSync(staged)).toBe(true);
	});
});
