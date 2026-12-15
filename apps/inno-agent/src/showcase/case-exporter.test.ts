import { describe, expect, it } from "vitest";
import { exportShowcaseCase, isValidShowcaseCaseId } from "./case-exporter.js";

describe("showcase case-exporter id validation", () => {
	it("accepts safe slug case ids and rejects traversal or separator payloads", () => {
		expect(isValidShowcaseCaseId("demo-case_01.v2")).toBe(true);
		expect(isValidShowcaseCaseId("../../config/config")).toBe(false);
		expect(isValidShowcaseCaseId("../evil")).toBe(false);
		expect(isValidShowcaseCaseId("a/b")).toBe(false);
		expect(isValidShowcaseCaseId("a\\b")).toBe(false);
		expect(isValidShowcaseCaseId(".hidden")).toBe(false);
		expect(isValidShowcaseCaseId("")).toBe(false);
	});

	it("throws before touching disk when exportShowcaseCase receives a traversal id", () => {
		expect(() =>
			exportShowcaseCase(
				{
					id: "../../config/config",
					sessionFile: "nonexistent.jsonl",
					title: "t",
					titleEn: "t",
					description: "",
					tags: [],
				},
				{ sessionsDir: "/tmp", dataDir: "/tmp", outDir: "/tmp/showcase-out" },
				[],
			),
		).toThrow(/Invalid showcase case id/i);
	});
});
