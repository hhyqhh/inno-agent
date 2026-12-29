import { describe, expect, it } from "vitest";
import { buildInnoQuestionParamsSchema, INNO_QUESTION_MAX_HEADER_LENGTH } from "./bundled-plugins.js";

describe("buildInnoQuestionParamsSchema", () => {
	it("tightens header maxLength and description without mutating the upstream schema", () => {
		const baseSchema = {
			type: "object",
			properties: {
				questions: {
					type: "array",
					items: {
						type: "object",
						properties: {
							header: {
								type: "string",
								maxLength: 16,
								description: "Upstream English-only description",
							},
						},
					},
				},
			},
		};

		const tailored = buildInnoQuestionParamsSchema(baseSchema);
		const tailoredHeader = (
			((tailored.properties as Record<string, unknown>).questions as Record<string, unknown>).items as Record<string, unknown>
		).properties as Record<string, Record<string, unknown>>;
		const baseHeader = (
			((baseSchema.properties as Record<string, unknown>).questions as Record<string, unknown>).items as Record<string, unknown>
		).properties as Record<string, Record<string, unknown>>;

		expect(INNO_QUESTION_MAX_HEADER_LENGTH).toBe(12);
		expect(tailoredHeader.header?.maxLength).toBe(12);
		expect(tailoredHeader.header?.description).toContain("2-4 Chinese characters");
		expect(tailoredHeader.header?.description).toContain("1-2 short English words");
		expect(baseHeader.header?.maxLength).toBe(16);
		expect(baseHeader.header?.description).toBe("Upstream English-only description");
	});
});
