import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMocks = vi.hoisted(() => ({
	overrideExecFileAsync: null as
		| ((file: string, args: readonly string[], options?: Record<string, unknown>) => Promise<{ stdout: string; stderr: string }>)
		| null,
}));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const actualExecFileAsync = promisify(actual.execFile);
	const execFile = (...args: unknown[]) => (actual.execFile as (...a: unknown[]) => unknown)(...args);
	Object.defineProperty(execFile, Symbol.for("nodejs.util.promisify.custom"), {
		value: (file: string, args: readonly string[], options?: Record<string, unknown>) => {
			if (childProcessMocks.overrideExecFileAsync) {
				return childProcessMocks.overrideExecFileAsync(file, args, options);
			}
			return actualExecFileAsync(file, args as string[], options as Parameters<typeof actualExecFileAsync>[2]);
		},
	});
	return { ...actual, execFile };
});

import { createDirectoryZipFile, readWorkspaceTreeWithMeta, ZipArchiveTooLargeError } from "./workspace-fs.js";

describe("createDirectoryZipFile", () => {
	let root: string;

	beforeEach(async () => {
		root = await mkdtemp(join(tmpdir(), "inno-ws-fs-test-"));
	});

	afterEach(async () => {
		childProcessMocks.overrideExecFileAsync = null;
		await rm(root, { recursive: true, force: true });
	});

	it("passes paths via env vars with a static PowerShell script on win32 (blocks curly-quote injection)", async () => {
		const trickyDir = join(root, "dir\u2019); Start-Process calc; $(whoami) #");
		await mkdir(trickyDir, { recursive: true });
		await writeFile(join(trickyDir, "note.txt"), "hello");

		const calls: Array<{ file: string; args: readonly string[]; options?: Record<string, unknown> }> = [];
		childProcessMocks.overrideExecFileAsync = async (file, args, options) => {
			calls.push({ file, args, options });
			const outPath = (options?.env as Record<string, string | undefined> | undefined)?.INNO_ZIP_OUT;
			if (outPath) await writeFile(outPath, "PK\x05\x06fakezip");
			return { stdout: "", stderr: "" };
		};

		const originalPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		try {
			const zip = await createDirectoryZipFile(trickyDir);
			try {
				expect(calls).toHaveLength(1);
				const call = calls[0]!;
				expect(call.file).toBe("powershell.exe");
				expect(call.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
				const script = call.args[3]!;
				expect(script).toContain("$ErrorActionPreference = 'Stop';");
				expect(script).toContain("$env:INNO_ZIP_SRC");
				expect(script).toContain("$env:INNO_ZIP_OUT");
				expect(script).not.toContain(trickyDir);
				expect(script).not.toContain(zip.zipPath);
				expect(script).not.toContain("\u2019");
				expect(script).not.toContain("Start-Process");
				const env = call.options?.env as Record<string, string | undefined>;
				expect(env.INNO_ZIP_SRC).toBe(trickyDir);
				expect(env.INNO_ZIP_OUT).toBe(zip.zipPath);
				expect(call.options?.windowsHide).toBe(true);
			} finally {
				await zip.cleanup();
			}
		} finally {
			Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
		}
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
