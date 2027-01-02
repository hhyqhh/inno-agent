import { describe, expect, it } from "vitest";
import { sameAnsweredQuestionnaire, shallowEqualRecord, stabilizeOwnerArrayMap } from "./turn-presentation-cache.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";

describe("stabilizeOwnerArrayMap", () => {
	it("reuses prior per-turn array references when contents are unchanged", () => {
		const prevArr = [{ path: "report.docx", name: "report.docx", workspaceId: "ws-1" }];
		const prev = new Map([[2, prevArr]]);
		const next = new Map([
			[2, [{ path: "report.docx", name: "report.docx", workspaceId: "ws-1" }]],
			[5, [{ path: "slides.pptx", name: "slides.pptx", workspaceId: "ws-1" }]],
		]);

		stabilizeOwnerArrayMap(prev, next, shallowEqualRecord);
		expect(next.get(2)).toBe(prevArr);
		expect(next.get(5)).toHaveLength(1);
	});

	it("replaces an owner array when any item field changes", () => {
		const prevArr = [{ path: "report.docx", name: "report.docx", workspaceId: "ws-1" }];
		const prev = new Map([[2, prevArr]]);
		const nextArr = [{ path: "report-v2.docx", name: "report-v2.docx", workspaceId: "ws-1" }];
		const next = new Map([[2, nextArr]]);

		stabilizeOwnerArrayMap(prev, next, shallowEqualRecord);
		expect(next.get(2)).toBe(nextArr);
	});

	it("preserves restored questionnaire arrays across turn presentation recomputes", () => {
		const questionnaire = { title: "Q", answers: [] } as unknown as AnsweredQuestionnaireView["questionnaire"];
		const prevArr: AnsweredQuestionnaireView[] = [{
			tool: { toolCallId: "tc-1", toolName: "ask_user_question", args: {}, isError: false },
			questionnaire,
			restored: true,
			createdAt: "2026-12-29T00:00:00.000Z",
		}];
		const prev = new Map([[1, prevArr]]);
		const next = new Map<number, AnsweredQuestionnaireView[]>([[
			1,
			[{
				tool: { toolCallId: "tc-1", toolName: "ask_user_question", args: {}, isError: false },
				questionnaire,
				restored: true,
				createdAt: "2026-12-29T00:00:00.000Z",
			}],
		]]);

		stabilizeOwnerArrayMap(prev, next, sameAnsweredQuestionnaire);
		expect(next.get(1)).toBe(prevArr);
	});
});
