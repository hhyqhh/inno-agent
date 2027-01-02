import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ContainedFileEscapeError,
	openContainedFileAsync,
	readContainedFileAsync,
	resolveAllowedReadPathAsync,
	resolveContainedPath,
	resolveContainedPathAsync,
	writeContainedFileAsync,
} from "./path-safety.js";

describe("async path containment", () => {
	let dir: string;
	let root: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-path-async-"));
		root = join(dir, "root");
		mkdirSync(root);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("accepts existing and missing descendants through a symlinked root", async () => {
		symlinkSync(root, join(dir, "alias"), "dir");
		writeFileSync(join(root, "inside.txt"), "inside");
		for (const path of ["inside.txt", "nested/new.txt"]) {
			expect(await resolveContainedPathAsync(join(dir, "alias"), path)).toBe(join(dir, "alias", path));
		}
	});
	it("rejects lexical escapes, symlink escapes and dangling symlink targets", async () => {
		symlinkSync(dir, join(root, "outside"), "dir");
		symlinkSync(join(dir, "absent"), join(root, "dangling"), "dir");
		for (const path of ["../outside.txt", "outside/new.txt", "dangling/new.txt"]) {
			expect(await resolveContainedPathAsync(root, path)).toBeNull();
		}
	});

	it("opens, reads, creates and overwrites files safely inside root (including in-root symlinks)", async () => {
		const created = await openContainedFileAsync(root, "nested/hello.txt", "create", { createParents: true });
		try {
			await created.handle.writeFile("hello world", "utf-8");
		} finally {
			await created.handle.close();
		}

		expect(await readContainedFileAsync(root, "nested/hello.txt", { encoding: "utf-8" })).toBe("hello world");

		// A legitimate symlink whose target remains inside root is still readable.
		symlinkSync(join(root, "nested/hello.txt"), join(root, "alias.txt"));
		expect(await readContainedFileAsync(root, "alias.txt", { encoding: "utf-8" })).toBe("hello world");

		// Exclusive create fails with EEXIST on existing file.
		await expect(openContainedFileAsync(root, "nested/hello.txt", "create")).rejects.toMatchObject({ code: "EEXIST" });

		// writeContainedFileAsync truncates cleanly after post-open verification.
		const saved = await writeContainedFileAsync(root, "nested/hello.txt", "short");
		expect(saved.size).toBe(5);
		expect(await readContainedFileAsync(root, "nested/hello.txt", { encoding: "utf-8" })).toBe("short");
	});

	it("replaces a symlink's in-root target while preserving its permissions and exclusive-create semantics", async () => {
		const file = join(root, "note.txt");
		writeFileSync(file, "original", { mode: 0o600 });
		symlinkSync(file, join(root, "alias.txt"));
		await writeContainedFileAsync(root, "alias.txt", "saved");
		expect(lstatSync(join(root, "alias.txt")).isSymbolicLink()).toBe(true);
		expect(readFileSync(file, "utf8")).toBe("saved");
		if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
		await expect(writeContainedFileAsync(root, "alias.txt", "other", { createOnly: true })).rejects.toMatchObject({ code: "EEXIST" });
		expect(readFileSync(file, "utf8")).toBe("saved");
	});

	it("refuses to overwrite an external edit made during staging", async () => {
		const file = join(root, "note.txt");
		writeFileSync(file, "original");
		await expect(writeContainedFileAsync(root, "note.txt", async (handle) => {
			await handle.writeFile("draft");
			writeFileSync(file, "concurrent edit");
		})).rejects.toMatchObject({ code: "FILE_CHANGED" });
		expect(readFileSync(file, "utf8")).toBe("concurrent edit");
		expect(readdirSync(root)).toEqual(["note.txt"]);
	});

	it("never replaces a concurrent creator when publishing a new file", async () => {
		const file = join(root, "note.txt");
		await expect(writeContainedFileAsync(root, "note.txt", async (handle) => {
			await handle.writeFile("draft");
			writeFileSync(file, "winner");
		}, { createOnly: true })).rejects.toMatchObject({ code: "EEXIST" });
		expect(readFileSync(file, "utf8")).toBe("winner");
		expect(readdirSync(root)).toEqual(["note.txt"]);
	});

	it("discards a staged file when cancelled before publication", async () => {
		const controller = new AbortController();
		writeFileSync(join(root, "note.txt"), "original");
		await expect(writeContainedFileAsync(root, "note.txt", async (handle) => {
			await handle.writeFile("draft");
			controller.abort();
		}, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
		expect(readFileSync(join(root, "note.txt"), "utf8")).toBe("original");
		expect(readdirSync(root)).toEqual(["note.txt"]);
	});

	it("blocks symlink escapes without truncating external files", async () => {
		const outsideFile = join(dir, "secret.txt");
		writeFileSync(outsideFile, "do-not-touch");
		symlinkSync(outsideFile, join(root, "escape.txt"));
		symlinkSync(join(dir, "nonexistent.txt"), join(root, "dangling.txt"));

		await expect(readContainedFileAsync(root, "escape.txt")).rejects.toBeInstanceOf(ContainedFileEscapeError);
		await expect(writeContainedFileAsync(root, "escape.txt", "overwritten")).rejects.toBeInstanceOf(ContainedFileEscapeError);
		await expect(writeContainedFileAsync(root, "dangling.txt", "created")).rejects.toBeInstanceOf(ContainedFileEscapeError);
		await expect(openContainedFileAsync(root, "../secret.txt", "readwrite")).rejects.toBeInstanceOf(ContainedFileEscapeError);

		expect(readFileSync(outsideFile, "utf-8")).toBe("do-not-touch");
	});

	it("accepts canonicalized absolute paths under a symlinked root (and vice versa) while rejecting escapes", async () => {
		const aliasRoot = join(dir, "alias-root");
		symlinkSync(root, aliasRoot, "dir");
		const targetFile = join(root, "doc.pdf");
		writeFileSync(targetFile, "pdf-bytes");
		const outsideFile = join(dir, "outside.pdf");
		writeFileSync(outsideFile, "nope");

		// Canonical absolute path checked against symlinked base (e.g. macOS /var -> /private/var)
		expect(resolveContainedPath(aliasRoot, targetFile)).toBe(targetFile);
		expect(await resolveContainedPathAsync(aliasRoot, targetFile)).toBe(targetFile);
		expect(await resolveAllowedReadPathAsync(targetFile, [aliasRoot])).toBe(targetFile);

		// Symlinked absolute path checked against canonical base
		const aliasedFile = join(aliasRoot, "doc.pdf");
		expect(resolveContainedPath(root, aliasedFile)).toBe(aliasedFile);
		expect(await resolveContainedPathAsync(root, aliasedFile)).toBe(aliasedFile);
		expect(await resolveAllowedReadPathAsync(aliasedFile, [root])).toBe(aliasedFile);

		// Non-existent nested file under canonical path with symlinked base
		const missingNested = join(root, "sub", "page-1.png");
		expect(resolveContainedPath(aliasRoot, missingNested)).toBe(missingNested);
		expect(await resolveContainedPathAsync(aliasRoot, missingNested)).toBe(missingNested);

		// Absolute outside path still fails closed
		expect(resolveContainedPath(aliasRoot, outsideFile)).toBeNull();
		expect(await resolveContainedPathAsync(aliasRoot, outsideFile)).toBeNull();
		expect(await resolveAllowedReadPathAsync(outsideFile, [aliasRoot])).toBeNull();
	});
});
