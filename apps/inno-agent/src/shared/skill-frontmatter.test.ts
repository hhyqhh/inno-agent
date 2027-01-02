import { describe, expect, it } from "vitest";
import { extractFrontmatterFields, parseSkillFrontmatter } from "./skill-frontmatter.js";

describe("skill-frontmatter (yaml)", () => {
	it("parses standard scalar, boolean, quoted-colon, and commented YAML frontmatter", () => {
		const md = [
			"---",
			'name: "math-tutor"',
			'description: "Step-by-step: algebra & calculus" # inline comment',
			"enabled: true",
			"draft: false",
			"version: 1.0",
			"category: learning",
			"---",
			"",
			"# Body",
		].join("\n");

		expect(parseSkillFrontmatter(md)).toEqual({
			name: "math-tutor",
			description: "Step-by-step: algebra & calculus",
			enabled: true,
			draft: false,
			version: "1.0",
			category: "learning",
		});
	});

	it("preserves first occurrence on duplicate keys and handles CRLF", () => {
		const md = "---\r\nname: first-name\r\nname: second-name\r\nversion: '2.1.0'\r\n---\r\nBody";
		expect(parseSkillFrontmatter(md)).toEqual({
			name: "first-name",
			version: "2.1.0",
		});
	});

	it("extracts multiline block scalar descriptions and normalizes whitespace", () => {
		const md = [
			"---",
			"name: paper-reader",
			"description: >",
			"  Reads academic PDFs and",
			"  summarizes key findings.",
			"category: research",
			"version: 1.2.3",
			"---",
			"content",
		].join("\n");

		expect(extractFrontmatterFields(md)).toEqual({
			description: "Reads academic PDFs and summarizes key findings.",
			category: "research",
			version: "1.2.3",
		});
	});

	it("returns empty defaults on missing, non-mapping, or malformed YAML frontmatter", () => {
		expect(parseSkillFrontmatter("# No frontmatter")).toEqual({});
		expect(parseSkillFrontmatter("---\n- item1\n- item2\n---\n")).toEqual({});
		expect(parseSkillFrontmatter("---\nname: [unterminated\n---\n")).toEqual({});
		expect(extractFrontmatterFields("---\nname: [unterminated\n---\n")).toEqual({
			description: "",
			category: "",
			version: "",
		});
	});
});
