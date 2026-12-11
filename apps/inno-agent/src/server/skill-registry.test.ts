import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSkillRegistry } from "./skill-registry.js";

describe("SkillRegistry", () => {
	let root: string;
	let configDir: string;
	let skillsDir: string;
	let workspaceDir: string;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "inno-skill-registry-"));
		configDir = join(root, "config");
		skillsDir = join(root, "skills");
		workspaceDir = join(root, "workspace");
		mkdirSync(join(skillsDir, "alpha"), { recursive: true });
		writeFileSync(
			join(skillsDir, "alpha", "SKILL.md"),
			"---\nname: alpha\ndescription: Alpha skill\ncategory: study\n---\nBody\n",
			"utf-8",
		);
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("lists project skills asynchronously and toggles skills.json + .ignore atomically", async () => {
		const registry = createSkillRegistry({
			paths: { configDir, skillsDir, workspaceDir },
			getLoadedSkills: () => ({
				skills: [{ filePath: join(skillsDir, "alpha", "SKILL.md") }],
				diagnostics: [],
			}),
			getContentSource: () => { throw new Error("not used"); },
		});

		const initial = await registry.listProjectSkills();
		expect(initial).toHaveLength(1);
		expect(initial[0]).toMatchObject({
			name: "alpha",
			description: "Alpha skill",
			category: "study",
			enabled: true,
			loaded: true,
		});

		await registry.setSkillEnabled("alpha", false);
		expect(readFileSync(join(skillsDir, ".ignore"), "utf-8")).toBe("alpha/\n");
		expect((await registry.listProjectSkills())[0]?.enabled).toBe(false);

		await registry.setSkillEnabled("alpha", true);
		expect(readFileSync(join(skillsDir, ".ignore"), "utf-8")).toBe("");
		expect((await registry.listProjectSkills())[0]?.enabled).toBe(true);
	});
});
