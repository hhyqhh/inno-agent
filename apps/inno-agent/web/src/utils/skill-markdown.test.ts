import { describe, expect, it } from "vitest";
import { extractSkillScenarios, extractSkillVersion, resolveSkillRelativePath, skillBadgeText, stripSkillFrontmatter } from "./skill-markdown.js";
import type { WorkspaceTreeNode } from "../types/workspace.js";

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

	it("resolves relative skill doc links and rejects external or escaping paths", () => {
		const tree: WorkspaceTreeNode[] = [
			{
				name: "references",
				path: "references",
				type: "directory",
				children: [
					{ name: "input-schema.md", path: "references/input-schema.md", type: "file" },
					{ name: "exam-structure.md", path: "references/exam-structure.md", type: "file" },
					{ name: "说明文档.md", path: "references/说明文档.md", type: "file" },
				],
			},
			{ name: "SKILL.md", path: "SKILL.md", type: "file" },
		];

		expect(resolveSkillRelativePath("SKILL.md", "references/input-schema.md", tree)).toBe("references/input-schema.md");
		expect(resolveSkillRelativePath("SKILL.md", "./references/exam-structure.md#section", tree)).toBe("references/exam-structure.md");
		expect(resolveSkillRelativePath("references/exam-structure.md", "../SKILL.md", tree)).toBe("SKILL.md");
		expect(resolveSkillRelativePath("references/exam-structure.md", "../skill.md", tree)).toBe("SKILL.md");
		expect(resolveSkillRelativePath("SKILL.md", "references/%E8%AF%B4%E6%98%8E%E6%96%87%E6%A1%A3.md", tree)).toBe("references/说明文档.md");
		expect(resolveSkillRelativePath("SKILL.md", "references/missing.md", tree)).toBeNull();
		expect(resolveSkillRelativePath("SKILL.md", "../outside.md", tree)).toBeNull();
		expect(resolveSkillRelativePath("SKILL.md", "https://example.com/a.md", tree)).toBeNull();
		expect(resolveSkillRelativePath("SKILL.md", "javascript:alert(1)", tree)).toBeNull();
		expect(resolveSkillRelativePath("SKILL.md", "#heading", tree)).toBeNull();
	});
});
