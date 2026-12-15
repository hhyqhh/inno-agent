import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildInlineSkillsContextAsync,
	collapseExpandedSkillMessage,
	extractInlineSkillNames,
	extractSkillInvocations,
} from "./inline-skills.js";

describe("inline skill helpers", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		while (tempDirs.length > 0) {
			rmSync(tempDirs.pop()!, { recursive: true, force: true });
		}
	});

	it("extracts leading, mid-sentence, and multiple distinct /skill tokens while ignoring paths", () => {
		expect(extractSkillInvocations("请用 /skill:ppt 和 /skill:excel 分析 /tmp/skill:ignored")).toEqual([
			{ name: "ppt", atStart: false },
			{ name: "excel", atStart: false },
		]);
		expect(extractSkillInvocations("/skill:ppt 然后结合 /skill:excel 和 /skill:ppt")).toEqual([
			{ name: "ppt", atStart: true },
			{ name: "excel", atStart: false },
		]);
	});

	it("skips only the leading skill by default and includes all when requested (e.g. steer)", () => {
		expect(extractInlineSkillNames("/skill:ppt 帮我做一页")).toEqual([]);
		expect(extractInlineSkillNames("/skill:ppt 结合 /skill:excel 帮我做一页")).toEqual(["excel"]);
		expect(extractInlineSkillNames("请用 /skill:ppt 帮我做一页")).toEqual(["ppt"]);
		expect(extractInlineSkillNames("/skill:ppt 帮我做一页", { includeLeading: true })).toEqual(["ppt"]);
	});

	it("collapses persisted PI <skill> envelopes back to compact slash commands", () => {
		const expanded = '<skill name="ppt" location="/tmp/SKILL.md">\n# Slides\n</skill>\n\n分析这份 pdf';
		expect(collapseExpandedSkillMessage(expanded)).toBe("/skill:ppt 分析这份 pdf");
		expect(collapseExpandedSkillMessage('<skill name="ppt" location="/tmp/SKILL.md">\nbody\n</skill>')).toBe("/skill:ppt");
		expect(collapseExpandedSkillMessage("普通消息")).toBeNull();
	});

	it("loads SKILL.md asynchronously without frontmatter and falls back to metadata hints", async () => {
		const dir = mkdtempSync(join(tmpdir(), "inno-inline-skill-"));
		tempDirs.push(dir);
		const pptPath = join(dir, "SKILL.md");
		writeFileSync(pptPath, "---\nname: ppt\ndescription: Make slides\n---\n\n# Slide Guide\nUse concise bullets.\n", "utf8");

		const context = await buildInlineSkillsContextAsync(
			"请用 /skill:ppt 和 /skill:missing 帮我整理",
			[
				{ name: "ppt", path: pptPath, description: "Make slides" },
				{ name: "missing", path: join(dir, "nope.md"), description: "Fallback desc" },
			],
		);

		expect(context).toContain('<skill name="ppt"');
		expect(context).toContain("# Slide Guide");
		expect(context).not.toContain("description: Make slides");
		expect(context).toContain('<skill name="missing"');
		expect(context).toContain("Fallback desc");
	});
});
