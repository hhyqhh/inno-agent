import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getFriendlySkillDescription } from "../../i18n/skill-descriptions.js";
import { SKILL_ICON_FILES, resolveSkillIconSrc } from "./skill-icons.js";

describe("resolveSkillIconSrc", () => {
	it("resolves known skills case-insensitively and ignores surrounding whitespace", () => {
		expect(resolveSkillIconSrc("docx")).toBe("/skill-icons/docx.svg");
		expect(resolveSkillIconSrc("Exam2Knowledge")).toBe("/skill-icons/Exam2Knowledge.svg");
		expect(resolveSkillIconSrc("exam2knowledge")).toBe("/skill-icons/Exam2Knowledge.svg");
		expect(resolveSkillIconSrc("  paper-lookup  ")).toBe("/skill-icons/paper-lookup.svg");
	});

	it("returns undefined for unknown or empty skill names", () => {
		expect(resolveSkillIconSrc("my-custom-skill")).toBeUndefined();
		expect(resolveSkillIconSrc("")).toBeUndefined();
		expect(resolveSkillIconSrc("   ")).toBeUndefined();
		expect(resolveSkillIconSrc(undefined)).toBeUndefined();
	});

	it("covers every skill listed in skill-descriptions", async () => {
		const source = await readFile(new URL("../../i18n/skill-descriptions.ts", import.meta.url), "utf8");
		const zhBlock = source.match(/const ZH_CN_SKILL_DESCRIPTIONS = \{([\s\S]*?)\} as const;/)?.[1] ?? "";
		const keys = [...zhBlock.matchAll(/^\t"?([A-Za-z0-9_-]+)"?:/gm)].map((m) => m[1]);
		expect(keys.length).toBeGreaterThan(0);
		for (const key of keys) {
			expect(getFriendlySkillDescription(key, "zh-CN")).not.toBe("");
			expect(resolveSkillIconSrc(key), key).toBeDefined();
		}
	});
});

describe("skill icon SVG files", () => {
	it("matches SKILL_ICON_FILES 1:1 with no missing or stray SVGs and passes SVG hygiene", async () => {
		const dir = new URL("../../../public/skill-icons/", import.meta.url);
		const diskFiles = (await readdir(dir)).filter((file) => file.endsWith(".svg")).sort();
		const expectedFiles = SKILL_ICON_FILES.map((name) => `${name}.svg`).sort();
		expect(diskFiles).toEqual(expectedFiles);

		for (const file of expectedFiles) {
			const svg = await readFile(new URL(file, dir), "utf8");
			expect(svg.startsWith("<svg "), file).toBe(true);
			expect(svg, file).toContain('viewBox="-1 -1 52 52"');
			expect(svg, file).not.toMatch(/currentColor|<title|="True"|="False"/);
			expect(svg.length, file).toBeLessThan(4096);
			expect(svg, file).toMatch(/(fill|stop-color)="#[0-9A-Fa-f]{3,8}"|fill="url\(/);
		}
	});
});
