import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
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

import { installSkillFromExtractedDir, installSkillZip } from "./archive-importer.js";

describe("archive-importer safety", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-archive-importer-"));
	});

	afterEach(() => {
		childProcessMocks.overrideExecFileAsync = null;
		rmSync(dir, { recursive: true, force: true });
	});

	it.skipIf(process.platform === "win32")("rejects extracted skill archives containing symlinks", async () => {
		const extractDir = join(dir, "extract");
		const nested = join(extractDir, "my-skill", "scripts");
		const targetRoot = join(dir, "skills");
		mkdirSync(nested, { recursive: true });
		mkdirSync(targetRoot, { recursive: true });
		writeFileSync(join(extractDir, "my-skill", "SKILL.md"), "---\nname: my-skill\ndescription: test\n---\nHello\n");
		const secretFile = join(dir, "secret.txt");
		writeFileSync(secretFile, "top-secret");
		symlinkSync(secretFile, join(nested, "leak.txt"));

		await expect(installSkillFromExtractedDir(extractDir, "my-skill", targetRoot))
			.rejects.toThrow(/symbolic links are not allowed/i);
	});

	it("installs a clean extracted skill directory", async () => {
		const extractDir = join(dir, "extract");
		const skillSrc = join(extractDir, "clean-skill");
		const targetRoot = join(dir, "skills");
		mkdirSync(skillSrc, { recursive: true });
		mkdirSync(targetRoot, { recursive: true });
		writeFileSync(join(skillSrc, "SKILL.md"), "---\nname: clean-skill\ndescription: ok\n---\nBody\n");
		writeFileSync(join(skillSrc, "helper.txt"), "data");

		const installed = await installSkillFromExtractedDir(extractDir, "clean-skill", targetRoot);
		expect(installed.name).toBe("clean-skill");
		expect(installed.filePath).toBe(join(targetRoot, "clean-skill", "SKILL.md"));
	});

	it("uses static PowerShell scripts with env-bound paths on win32 for zip inspection and extraction", async () => {
		const targetRoot = join(dir, "skills");
		mkdirSync(targetRoot, { recursive: true });

		const calls: Array<{ file: string; args: readonly string[]; options?: Record<string, unknown> }> = [];
		childProcessMocks.overrideExecFileAsync = async (file, args, options) => {
			calls.push({ file, args, options });
			const env = options?.env as Record<string, string | undefined> | undefined;
			if (calls.length === 1) {
				return { stdout: "33188\t64\twin-skill/SKILL.md\n", stderr: "" };
			}
			const dest = env?.INNO_ZIP_DEST;
			if (dest) {
				await mkdir(join(dest, "win-skill"), { recursive: true });
				await writeFile(join(dest, "win-skill", "SKILL.md"), "---\nname: win-skill\ndescription: ok\n---\nBody\n");
			}
			return { stdout: "", stderr: "" };
		};

		const originalPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "win32", configurable: true });
		try {
			const installed = await installSkillZip("win-skill.zip", Buffer.from("PK\x05\x06"), targetRoot);
			expect(installed.name).toBe("win-skill");
			expect(calls).toHaveLength(2);

			const [inspectCall, extractCall] = calls;
			for (const call of [inspectCall!, extractCall!]) {
				expect(call.file).toBe("powershell.exe");
				expect(call.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-Command"]);
				expect(call.options?.windowsHide).toBe(true);
			}

			const inspectScript = inspectCall!.args[3]!;
			const inspectEnv = inspectCall!.options?.env as Record<string, string | undefined>;
			expect(inspectScript).toContain("$ErrorActionPreference = 'Stop';");
			expect(inspectScript).toContain("$env:INNO_ZIP_PATH");
			expect(inspectEnv.INNO_ZIP_PATH).toBeTruthy();
			expect(inspectScript).not.toContain(inspectEnv.INNO_ZIP_PATH!);

			const extractScript = extractCall!.args[3]!;
			const extractEnv = extractCall!.options?.env as Record<string, string | undefined>;
			expect(extractScript).toContain("$ErrorActionPreference = 'Stop';");
			expect(extractScript).toContain("$env:INNO_ZIP_PATH");
			expect(extractScript).toContain("$env:INNO_ZIP_DEST");
			expect(extractEnv.INNO_ZIP_PATH).toBe(inspectEnv.INNO_ZIP_PATH);
			expect(extractEnv.INNO_ZIP_DEST).toBeTruthy();
			expect(extractScript).not.toContain(extractEnv.INNO_ZIP_PATH!);
			expect(extractScript).not.toContain(extractEnv.INNO_ZIP_DEST!);
		} finally {
			Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
		}
	});
});
