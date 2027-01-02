import type { ChatToolRecord, QuestionAnswer, QuestionData, QuestionnaireResult } from "../types/chat.js";

export interface AnsweredQuestionnaire {
	questions: QuestionData[];
	result: QuestionnaireResult;
}

export interface AnsweredQuestionnaireView {
	tool: ChatToolRecord;
	questionnaire: AnsweredQuestionnaire;
	restored?: boolean;
	createdAt?: string;
}

const RESTORED_QUESTION_PROMPT = "Continue the conversation using this submitted questionnaire:\n";

// A restarted process has no parked tool call to receive the result. Store the
// structured submission in the existing turn so live and reopened chats can
// render the same card, while PI receives the answers as continuation context.
export function restoredQuestionPrompt(questionId: string, params: unknown, result: QuestionnaireResult, createdAt?: string): string {
	return RESTORED_QUESTION_PROMPT + JSON.stringify({ questionId, params, result, createdAt });
}

export function readRestoredQuestionPrompt(prompt: string): { questionId: string; questionnaire: AnsweredQuestionnaire; createdAt?: string } | null {
	if (!prompt.startsWith(RESTORED_QUESTION_PROMPT)) return null;
	try {
		const value: unknown = JSON.parse(prompt.slice(RESTORED_QUESTION_PROMPT.length));
		if (!isRecord(value) || typeof value.questionId !== "string" || !value.questionId) return null;
		const questions = readQuestions(value.params);
		const result = readQuestionnaireResult(value.result);
		if (questions.length && result?.answers.length && !result.cancelled) {
			return {
				questionId: value.questionId,
				questionnaire: { questions, result },
				...(typeof value.createdAt === "string" ? { createdAt: value.createdAt } : {}),
			};
		}
	} catch {
		// Ordinary user messages can share the prefix without containing a submission.
	}
	return null;
}

/**
 * Extract a concise human-readable summary from a persisted questionnaire
 * continuation prompt so sidebar subtitles and hover cards never dump raw JSON.
 * Returns `null` for ordinary messages, `""` for truncated/unparseable payloads.
 */
export function formatRestoredQuestionPreview(text: string): string | null {
	const trimmed = text.trim();
	const prefix = RESTORED_QUESTION_PROMPT.trimEnd();
	if (!trimmed.startsWith(prefix)) return null;
	const payloadText = trimmed.slice(prefix.length).trimStart();
	const parsed = readRestoredQuestionPrompt(`${RESTORED_QUESTION_PROMPT}${payloadText}`);
	if (!parsed) return "";
	return parsed.questionnaire.result.answers
		.map((entry) => {
			if (entry.answer?.trim()) return entry.answer.trim();
			if (entry.selected?.length) return entry.selected.join("、");
			return "";
		})
		.filter(Boolean)
		.join("；");
}

/** Split merged assistant text at the original positions of completed
 * questionnaires. Older API responses did not expose an offset, so those
 * cards safely fall back to the end of the message instead of jumping above
 * text that was already visible when the question was asked. */
export function buildAnsweredQuestionnaireTimeline(content: string, views: AnsweredQuestionnaireView[]) {
	let cursor = 0;
	const ordered = [...views].sort((left, right) => {
		const leftOffset = left.tool.contentOffset ?? content.length;
		const rightOffset = right.tool.contentOffset ?? content.length;
		return leftOffset - rightOffset;
	});
	const entries = ordered.map((view) => {
		const offset = Math.max(cursor, Math.min(content.length, view.tool.contentOffset ?? content.length));
		const before = content.slice(cursor, offset);
		cursor = offset;
		return { ...view, before };
	});
	return { entries, tail: content.slice(cursor) };
}

/**
 * Recover a completed ask_user_question interaction from either a live tool
 * result ({ content, details }) or the human-readable result stored by older
 * session files. Keeping this conversion outside React makes the history and
 * live-stream render paths behave identically.
 */
export function answeredQuestionnaireFromTool(tool: ChatToolRecord): AnsweredQuestionnaire | null {
	if (tool.toolName !== "ask_user_question") return null;
	// An errored tool stays in the generic tool-call details even when its
	// result happens to parse — it is a failure record, not an answered card.
	if (tool.isError) return null;
	const questions = readQuestions(tool.args);
	if (!questions.length) return null;

	const structured = readQuestionnaireResult(tool.result);
	if (structured && !structured.cancelled && structured.answers.length) {
		return { questions, result: structured };
	}

	const text = readResultText(tool.result);
	const answers = text ? readAnswersFromEnvelope(text, questions) : [];
	return answers.length
		? { questions, result: { answers, cancelled: false } }
		: null;
}

export function readQuestions(value: unknown): QuestionData[] {
	if (!isRecord(value) || !Array.isArray(value.questions)) return [];
	return value.questions.flatMap((question) => {
		if (!isRecord(question) || typeof question.question !== "string" || !Array.isArray(question.options)) return [];
		const options = question.options.flatMap((option) => {
			if (!isRecord(option) || typeof option.label !== "string") return [];
			return [{
				label: option.label,
				description: typeof option.description === "string" ? option.description : "",
				...(typeof option.preview === "string" ? { preview: option.preview } : {}),
			}];
		});
		return [{
			question: question.question,
			// Keep missing headers empty so UI tabs fall back to a compact ordinal
			// label (e.g. "题1") instead of stuffing the full prompt into a chip.
			header: typeof question.header === "string" ? question.header.trim() : "",
			options,
			...(question.multiSelect === true ? { multiSelect: true } : {}),
		}];
	});
}

function readQuestionnaireResult(value: unknown): QuestionnaireResult | null {
	const candidate = isRecord(value) && isRecord(value.details) ? value.details : value;
	if (!isRecord(candidate) || !Array.isArray(candidate.answers)) return null;
	const answers = candidate.answers.flatMap(readAnswer);
	return {
		answers,
		cancelled: candidate.cancelled === true,
		...(typeof candidate.error === "string" ? { error: candidate.error } : {}),
	};
}

function readAnswer(value: unknown): QuestionAnswer[] {
	if (!isRecord(value)
		|| typeof value.questionIndex !== "number"
		|| typeof value.question !== "string"
		|| !["option", "custom", "chat", "multi"].includes(String(value.kind))) return [];
	return [{
		questionIndex: value.questionIndex,
		question: value.question,
		kind: value.kind as QuestionAnswer["kind"],
		answer: typeof value.answer === "string" ? value.answer : null,
		...(Array.isArray(value.selected) ? { selected: value.selected.filter((item): item is string => typeof item === "string") } : {}),
		...(typeof value.notes === "string" ? { notes: value.notes } : {}),
		...(typeof value.preview === "string" ? { preview: value.preview } : {}),
	}];
}

function readResultText(value: unknown): string {
	if (typeof value === "string") return value;
	if (!isRecord(value) || !Array.isArray(value.content)) return "";
	return value.content
		.filter((item): item is Record<string, unknown> => isRecord(item))
		.map((item) => typeof item.text === "string" ? item.text : "")
		.filter(Boolean)
		.join("\n");
}

function readAnswersFromEnvelope(text: string, questions: QuestionData[]): QuestionAnswer[] {
	const answers: QuestionAnswer[] = [];
	questions.forEach((question, questionIndex) => {
		const marker = `"${question.question}"="`;
		const start = text.indexOf(marker);
		if (start < 0) return;
		const valueStart = start + marker.length;
		const valueEnd = text.indexOf('".', valueStart);
		if (valueEnd < 0) return;
		const answer = text.slice(valueStart, valueEnd);
		if (question.multiSelect) {
			answers.push({
				questionIndex,
				question: question.question,
				kind: "multi",
				answer: null,
				selected: answer.split(", ").filter(Boolean),
			});
			return;
		}
		const isKnownOption = question.options.some((option) => option.label === answer);
		answers.push({
			questionIndex,
			question: question.question,
			kind: isKnownOption ? "option" : "custom",
			answer,
		});
	});
	return answers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}
