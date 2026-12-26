import { describe, expect, it } from "vitest";
import { parseFrontmatter, serializeFrontmatter } from "./frontmatter.js";

describe("frontmatter", () => {
	it("parses standard LF frontmatter with arrays, booleans, and colons in title", () => {
		const md = [
			"---",
			'title: "System Design: Caching & Queues"',
			"created: 2026-12-01",
			"type: concept",
			"tags: [architecture, performance]",
			"sources:",
			"  - notes/cache.md",
			"source_ids:",
			"  - src-1",
			"updated: 2026-12-20",
			"status: reviewed",
			"confidence: high",
			"contested: true",
			"contradictions:",
			"  - page-a",
			"---",
			"# Heading",
			"Body text",
		].join("\n");

		const { frontmatter, body } = parseFrontmatter(md);
		expect(frontmatter).toEqual({
			title: "System Design: Caching & Queues",
			created: "2026-12-01",
			type: "concept",
			tags: ["architecture", "performance"],
			sources: ["notes/cache.md"],
			source_ids: ["src-1"],
			updated: "2026-12-20",
			status: "reviewed",
			confidence: "high",
			contested: true,
			contradictions: ["page-a"],
		});
		expect(body).toBe("# Heading\nBody text");
	});

	it("handles Windows CRLF line endings and round-trips via serializeFrontmatter", () => {
		const original = {
			title: "Note: CRLF #1",
			created: "2026-12-26",
			type: "synthesis" as const,
			tags: ["a:b", "c"],
			sources: ["doc.pdf"],
			source_ids: ["id-1"],
			updated: "2026-12-26",
			status: "draft" as const,
			confidence: "medium" as const,
			contested: false,
			contradictions: [],
		};
		const serialized = serializeFrontmatter(original).replaceAll("\n", "\r\n") + "\r\nHello";
		const { frontmatter, body } = parseFrontmatter(serialized);
		expect(frontmatter).toEqual(original);
		expect(body).toBe("Hello");
	});

	it("returns null frontmatter when missing or invalid YAML", () => {
		expect(parseFrontmatter("# Plain markdown")).toEqual({
			frontmatter: null,
			body: "# Plain markdown",
		});
		const broken = "---\ntitle: [unclosed\n---\nBody";
		expect(parseFrontmatter(broken)).toEqual({
			frontmatter: null,
			body: broken,
		});
	});
});
