import { describe, expect, it } from "vitest";
import { extractSkillScenarios, extractSkillVersion, skillBadgeText, stripSkillFrontmatter } from "./skill-markdown.js";

describe("skill-markdown utilities", () => {
	it("strips YAML frontmatter while keeping Markdown body intact", () => {
		const raw = "---\nname: ubd\ncategory: 教学辅导\nversion: \"1.2\"\n---\n\n# 逆向单元设计\n正文内容";
		expect(stripSkillFrontmatter(raw)).toBe("# 逆向单元设计\n正文内容");
		expect(extractSkillVersion(raw)).toBe("1.2");
	});

	it("returns original content when there is no frontmatter", () => {
		const raw = "# Heading\nBody";
		expect(stripSkillFrontmatter(raw)).toBe(raw);
	});

	it("builds compact badges from hyphenated or Chinese names", () => {
		expect(skillBadgeText("backwards-design-unit-planner", "逆向单元设计")).toBe("BD");
		expect(skillBadgeText("docx", "Word 文档")).toBe("DO");
		expect(skillBadgeText("pdf", "PDF")).toBe("PDF");
		expect(skillBadgeText("逆向设计", "逆向单元设计")).toBe("逆向");
	});

	it("returns three default scenarios for zh and en", () => {
		const zh = extractSkillScenarios("docx", "Word 文档", "处理 Word 文档", true);
		expect(zh).toHaveLength(3);
		expect(zh[0].prompt).toContain("/docx");

		const en = extractSkillScenarios("docx", "Word Doc", "Edit Word docs", false);
		expect(en).toHaveLength(3);
		expect(en[0].prompt).toContain("/docx");
	});
});
