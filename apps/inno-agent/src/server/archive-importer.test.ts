import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installSkillFromExtractedDir } from "./archive-importer.js";

describe("archive-importer safety", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-archive-importer-"));
	});

	afterEach(() => {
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
});
