import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { getAgentExecutor } from "../../agent/executor.js";
import { completeSideQuestion, streamSideQuestion } from "../../agent/pi-runner.js";
import type { RuntimePaths } from "../../runtime.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { honoJson, type HttpApp, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { BtwAskRequestSchema, BtwBringBackSchema, JsonObjectSchema } from "../route-schemas.js";
import { openSse, type SseStream } from "../sse.js";
import { logger } from "../../logger.js";
import type { SessionMessageSummary } from "../../shared/session-model.js";
import { investigateGlobalContext, type BtwReference, type BtwTraceStepState } from "../btw-investigator.js";
import {
	GLOBAL_BTW_SESSION_ID,
	normalizeBtwThinkingLevelOverrides,
	readBtwStateAsync,
	writeBtwStateAsync,
	type BtwExchangeState,
	type BtwSessionState,
	type BtwStateResponse,
	type BtwTabState,
} from "../btw-store.js";

/**
 * /api/btw route domain — "顺便问问" side-question channel.
 *
 * A btw answer is a stateless side-channel completion (completeSideQuestion):
 * it never touches the session file, never enters the shared prompt queue,
 * and never performs any write operation. When started from the start page
 * with `investigate: true`, it may perform strictly read-only global lookups
 * across workspaces, files, historical sessions, and L2 knowledge.
 */

export interface BtwRouteContext {
	dataDir: string;
	paths?: RuntimePaths;
	workspaceRegistry?: WorkspaceRegistry;
	sessionFileFromId: (sessionDir: string, id: string) => string | null | Promise<string | null>;
	parseSessionFile: (filePath: string) => { messages: SessionMessageSummary[] } | null;
	parseSessionFileAsync?: (filePath: string) => Promise<{ messages: SessionMessageSummary[] } | null>;
}

const MAX_QUESTION_LEN = 4000;
const MAX_THREAD_TURNS = 20;
/** Recent messages sampled into the digest, and per-message truncation. */
const DIGEST_MESSAGE_COUNT = 12;
const DIGEST_MESSAGE_MAX_CHARS = 800;

interface BtwThreadTurn {
	question: string;
	answer: string;
}

/**
 * Build the read-only digest of the conversation the side question refers to.
 * When `anchorEntryId` matches a message in `messages`, sampling stops at that
 * checkpoint so subsequent main-thread turns do not drift the side question's
 * original context.
 */
export function buildBtwContextDigest(
	messages: SessionMessageSummary[],
	options?: { anchorEntryId?: string },
): string {
	let scoped = messages;
	let anchored = false;
	const anchorEntryId = options?.anchorEntryId?.trim();
	if (anchorEntryId) {
		const anchorIdx = messages.findIndex((m) => m.entryId === anchorEntryId);
		if (anchorIdx >= 0) {
			scoped = messages.slice(0, anchorIdx + 1);
			anchored = true;
		}
	}
	const recent = scoped
		.filter((m) => (m.role === "user" || m.role === "assistant") && m.content.trim())
		.slice(-DIGEST_MESSAGE_COUNT);
	if (!recent.length) return "";
	const lines = recent.map((m) => {
		const who = m.role === "user" ? "学生" : "助教";
		const text = m.content.length > DIGEST_MESSAGE_MAX_CHARS
			? `${m.content.slice(0, DIGEST_MESSAGE_MAX_CHARS)}…`
			: m.content;
		return `${who}: ${text}`;
	});
	const header = anchored
		? "以下是主线学习对话截至锚点检查点的最近片段(只读参考,不是本次对话的一部分):"
		: "以下是主线学习对话的最近片段(只读参考,不是本次对话的一部分):";
	return [
		header,
		"",
		...lines,
		"",
		"以上仅供你理解上下文。接下来的问答不会进入主线对话。",
	].join("\n");
}

function readThread(raw: unknown): BtwThreadTurn[] | null {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) return null;
	const thread: BtwThreadTurn[] = [];
	for (const item of raw.slice(-MAX_THREAD_TURNS)) {
		if (!item || typeof item !== "object") return null;
		const { question, answer } = item as Record<string, unknown>;
		if (typeof question !== "string" || typeof answer !== "string" || !question.trim() || !answer.trim()) return null;
		thread.push({ question: question.slice(0, MAX_QUESTION_LEN), answer: answer.slice(0, 16_000) });
	}
	return thread;
}

function formatBtwForSession(question: string, answer: string): string {
	return [
		"📌 旁注问答(学生在“顺便问问”中确认过的内容,供后续参考):",
		"",
		`Q: ${question}`,
		"",
		`A: ${answer}`,
	].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function parseModelConfig(raw: unknown): BtwExchangeState["modelConfig"] {
	if (!isRecord(raw)) return undefined;
	const provider = typeof raw.provider === "string" && raw.provider ? raw.provider : undefined;
	const modelId = typeof raw.modelId === "string" && raw.modelId ? raw.modelId : undefined;
	const thinkingLevel = typeof raw.thinkingLevel === "string" && raw.thinkingLevel ? raw.thinkingLevel : undefined;
	if (!provider && !modelId && !thinkingLevel) return undefined;
	return {
		...(provider ? { provider } : {}),
		...(modelId ? { modelId } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
}

function parseModelSwitch(raw: unknown): BtwExchangeState["modelSwitch"] {
	if (!isRecord(raw)) return undefined;
	const fromProvider = typeof raw.fromProvider === "string" && raw.fromProvider ? raw.fromProvider : undefined;
	const fromModelId = typeof raw.fromModelId === "string" && raw.fromModelId ? raw.fromModelId : undefined;
	const fromThinkingLevel = typeof raw.fromThinkingLevel === "string" && raw.fromThinkingLevel ? raw.fromThinkingLevel : undefined;
	const toProvider = typeof raw.toProvider === "string" && raw.toProvider ? raw.toProvider : undefined;
	const toModelId = typeof raw.toModelId === "string" && raw.toModelId ? raw.toModelId : undefined;
	const toThinkingLevel = typeof raw.toThinkingLevel === "string" && raw.toThinkingLevel ? raw.toThinkingLevel : undefined;
	if (!fromModelId && !toModelId && !fromThinkingLevel && !toThinkingLevel) return undefined;
	return {
		...(fromProvider ? { fromProvider } : {}),
		...(fromModelId ? { fromModelId } : {}),
		...(fromThinkingLevel ? { fromThinkingLevel } : {}),
		...(toProvider ? { toProvider } : {}),
		...(toModelId ? { toModelId } : {}),
		...(toThinkingLevel ? { toThinkingLevel } : {}),
	};
}

function parseExchange(raw: unknown): BtwExchangeState | null {
	if (!isRecord(raw)) return null;
	if (
		typeof raw.id !== "string" || !raw.id ||
		typeof raw.question !== "string" ||
		typeof raw.answer !== "string" ||
		(raw.status !== "pending" && raw.status !== "done" && raw.status !== "error")
	) return null;
	const modelConfig = parseModelConfig(raw.modelConfig);
	const modelSwitch = parseModelSwitch(raw.modelSwitch);
	return {
		id: raw.id,
		question: raw.question,
		answer: raw.answer,
		...(typeof raw.thinking === "string" && raw.thinking ? { thinking: raw.thinking } : {}),
		...(typeof raw.startedAt === "string" && raw.startedAt ? { startedAt: raw.startedAt } : {}),
		...(typeof raw.finishedAt === "string" && raw.finishedAt ? { finishedAt: raw.finishedAt } : {}),
		status: raw.status,
		...(typeof raw.error === "string" && raw.error ? { error: raw.error } : {}),
		...(raw.broughtBack === true ? { broughtBack: true } : {}),
		...(Array.isArray(raw.traceSteps) && raw.traceSteps.length > 0 ? { traceSteps: raw.traceSteps as BtwTraceStepState[] } : {}),
		...(Array.isArray(raw.refs) && raw.refs.length > 0 ? { refs: raw.refs as BtwReference[] } : {}),
		...(modelConfig ? { modelConfig } : {}),
		...(modelSwitch ? { modelSwitch } : {}),
	};
}

function parseTab(raw: unknown): BtwTabState | null {
	if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id || !finiteNumber(raw.number) || raw.number < 1) return null;
	if (typeof raw.draft !== "string" || !finiteNumber(raw.scrollTop) || !Array.isArray(raw.exchanges)) return null;
	const exchanges = raw.exchanges.map(parseExchange);
	if (exchanges.some((exchange) => exchange === null)) return null;
	const rawModel = isRecord(raw.modelOverride) ? raw.modelOverride : null;
	const modelOverride = rawModel && typeof rawModel.provider === "string" && typeof rawModel.id === "string" && rawModel.provider && rawModel.id
		? { provider: rawModel.provider, id: rawModel.id }
		: undefined;
	const thinkingLevelOverrides = normalizeBtwThinkingLevelOverrides(raw.thinkingLevelOverrides);
	return {
		id: raw.id,
		number: Math.floor(raw.number),
		draft: raw.draft,
		scrollTop: Math.max(0, raw.scrollTop),
		exchanges: exchanges as BtwExchangeState[],
		...(raw.scope === "global" || raw.scope === "session" ? { scope: raw.scope } : {}),
		...(typeof raw.investigate === "boolean" ? { investigate: raw.investigate } : {}),
		...(modelOverride ? { modelOverride } : {}),
		...(typeof raw.thinkingLevelOverride === "string" && raw.thinkingLevelOverride ? { thinkingLevelOverride: raw.thinkingLevelOverride } : {}),
		...(thinkingLevelOverrides ? { thinkingLevelOverrides } : {}),
	};
}

function parseSessionState(raw: unknown): BtwSessionState | null {
	if (!isRecord(raw) || !finiteNumber(raw.nextTabNumber) || raw.nextTabNumber < 1 || !Array.isArray(raw.tabs)) return null;
	const tabs = raw.tabs.map(parseTab);
	if (tabs.some((tab) => tab === null)) return null;
	if (raw.activeTabId !== null && typeof raw.activeTabId !== "string") return null;
	return {
		nextTabNumber: Math.floor(raw.nextTabNumber),
		activeTabId: raw.activeTabId,
		tabs: tabs as BtwTabState[],
	};
}

function parseStatePayload(raw: unknown): BtwStateResponse | null {
	if (!isRecord(raw) || !isRecord(raw.window)) return null;
	const session = parseSessionState(raw.session);
	if (!session) return null;
	const window = raw.window;
	if (!finiteNumber(window.x) || !finiteNumber(window.y) || !finiteNumber(window.width) || !finiteNumber(window.height)) return null;
	if (window.width < 1 || window.height < 1 || typeof raw.windowInitialized !== "boolean" || typeof raw.minimized !== "boolean") return null;
	return {
		session,
		window: { x: window.x, y: window.y, width: window.width, height: window.height },
		windowInitialized: raw.windowInitialized,
		minimized: raw.minimized,
		...(typeof raw.docked === "boolean" ? { docked: raw.docked } : {}),
	};
}

async function sessionPathFor(ctx: BtwRouteContext, sessionId: string): Promise<string | null> {
	const sessionPath = await ctx.sessionFileFromId(join(ctx.dataDir, "sessions"), sessionId);
	if (!sessionPath) return null;
	try {
		await stat(sessionPath);
		return sessionPath;
	} catch {
		return null;
	}
}

const GLOBAL_BTW_SYSTEM_PROMPT = [
	"你是 InnoAgent 工作台起始页的全局“随便问问”只读助手，负责帮用户跨工作区查找文件、回溯历史对话、梳理项目材料或直接讨论任何问题。",
	"规则:",
	"1. 如果上方提供了系统只读检索到的工作区文件、文件内容、历史对话或知识库片段，优先基于这些真实证据回答，并准确提及文件名或会话名。",
	"2. 严格只读：绝不编造不存在的文件，也不要声称你修改了文件或执行了写命令。",
	"3. 如果问题是一般性知识、思路推演或闲聊，直接简洁清晰地回答，不要强行提及检索。",
	"4. 用中文回答，除非用户用其他语言提问。",
].join("\n");

const SESSION_INVESTIGATE_BTW_SYSTEM_PROMPT = [
	"你是 InnoAgent 当前学习会话内的“顺便问问”只读旁注助手，帮助学生在不打断主线对话的前提下，结合主线上下文与工作区/知识库的只读调查证据解答疑问。",
	"规则:",
	"1. 优先结合主线对话摘录以及系统只读检索到的当前工作区文件、关联工作区材料、历史会话或 L2 知识库证据作答，并准确提及文件名或来源。",
	"2. 严格只读：绝不编造不存在的文件内容，也不要声称你修改了文件或写入了主线对话。",
	"3. 若问题与检索结果无关，直接结合主线对话简洁作答即可，不要强行提及检索。",
	"4. 用中文回答，除非用户用其他语言提问。",
].join("\n");

async function resolveScopedWorkspaceIds(
	workspaceRegistry: WorkspaceRegistry | undefined,
	sessionId: string,
	activeWorkspaceId: string | null,
): Promise<string[]> {
	const ids: string[] = [];
	if (workspaceRegistry) {
		try {
			const wsCtx = await workspaceRegistry.getSessionWorkspaceContext(sessionId);
			if (wsCtx?.workspace.id) ids.push(wsCtx.workspace.id);
			for (const linked of wsCtx?.linkedWorkspaces ?? []) {
				if (linked.id) ids.push(linked.id);
			}
		} catch {
			// Best effort: fall back to activeWorkspaceId.
		}
	}
	if (activeWorkspaceId) ids.push(activeWorkspaceId);
	return Array.from(new Set(ids));
}

interface ParsedBtwAskRequest {
	sessionId: string;
	question: string;
	thread: BtwThreadTurn[];
	investigate: boolean;
	anchorEntryId?: string;
	activeWorkspaceId: string | null;
	scopedWorkspaceIds: string[];
	modelOverride?: { provider: string; id: string };
	thinkingLevelOverride?: ModelThinkingLevel;
	isGlobal: boolean;
	sessionDigest: string;
	systemPromptOverride?: string;
}

async function parseBtwAskRequest(
	body: Record<string, unknown>,
	ctx: BtwRouteContext,
): Promise<{ ok: true; value: ParsedBtwAskRequest } | { ok: false; status: number; error: string }> {
	const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
	const question = typeof body.question === "string" ? body.question.trim() : "";
	const thread = readThread(body.thread);
	const investigate = body.investigate === true;
	const rawAnchor = typeof body.anchorEntryId === "string" ? body.anchorEntryId.trim() : "";
	const anchorEntryId = rawAnchor ? rawAnchor.slice(0, 128) : undefined;
	const activeWorkspaceId = typeof body.activeWorkspaceId === "string" ? body.activeWorkspaceId : null;
	const rawModel = isRecord(body.modelOverride) ? body.modelOverride : null;
	const modelOverride = rawModel && typeof rawModel.provider === "string" && typeof rawModel.id === "string" && rawModel.provider && rawModel.id
		? { provider: rawModel.provider, id: rawModel.id }
		: undefined;
	const rawThinking = typeof body.thinkingLevelOverride === "string" ? body.thinkingLevelOverride : undefined;
	const thinkingLevelOverride = rawThinking && ["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(rawThinking)
		? rawThinking as ModelThinkingLevel
		: undefined;
	if (!sessionId || !question || !thread) {
		return { ok: false, status: 400, error: "Missing sessionId/question, or malformed thread" };
	}
	if (question.length > MAX_QUESTION_LEN) {
		return { ok: false, status: 400, error: `question too long (max ${MAX_QUESTION_LEN} chars)` };
	}
	const isGlobal = sessionId === GLOBAL_BTW_SESSION_ID;
	const sessionPath = isGlobal ? null : await sessionPathFor(ctx, sessionId);
	if (!isGlobal && !sessionPath) {
		return { ok: false, status: 404, error: "Session not found" };
	}
	const parsed = sessionPath
		? (ctx.parseSessionFileAsync ? await ctx.parseSessionFileAsync(sessionPath) : ctx.parseSessionFile(sessionPath))
		: null;
	const sessionDigest = parsed ? buildBtwContextDigest(parsed.messages, { anchorEntryId }) : "";
	const scopedWorkspaceIds = !isGlobal && investigate
		? await resolveScopedWorkspaceIds(ctx.workspaceRegistry, sessionId, activeWorkspaceId)
		: (activeWorkspaceId ? [activeWorkspaceId] : []);
	const systemPromptOverride = isGlobal
		? GLOBAL_BTW_SYSTEM_PROMPT
		: investigate
			? SESSION_INVESTIGATE_BTW_SYSTEM_PROMPT
			: undefined;
	return {
		ok: true,
		value: {
			sessionId,
			question,
			thread,
			investigate,
			...(anchorEntryId ? { anchorEntryId } : {}),
			activeWorkspaceId,
			scopedWorkspaceIds,
			modelOverride,
			thinkingLevelOverride,
			isGlobal,
			sessionDigest,
			systemPromptOverride,
		},
	};
}

export function registerBtwRoutes(app: HttpApp, ctx: BtwRouteContext) {
	app.get("/api/btw/state/:sessionId", async (c) => {
		const sessionId = c.req.param("sessionId");
		if (sessionId !== GLOBAL_BTW_SESSION_ID && !(await sessionPathFor(ctx, sessionId))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		return honoJson(c, 200, await readBtwStateAsync(ctx.dataDir, sessionId));
	});

	app.put("/api/btw/state/:sessionId", async (c) => {
		const sessionId = c.req.param("sessionId");
		if (sessionId !== GLOBAL_BTW_SESSION_ID && !(await sessionPathFor(ctx, sessionId))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const parsed = parseStatePayload(body);
		if (!parsed) return honoJson(c, 400, { error: "Malformed btw state" });
		return honoJson(c, 200, await writeBtwStateAsync(ctx.dataDir, sessionId, parsed));
	});

	app.post("/api/btw/ask", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, BtwAskRequestSchema);
		const reqParsed = await parseBtwAskRequest(body, ctx);
		if (!reqParsed.ok) return honoJson(c, reqParsed.status, { error: reqParsed.error });
		const {
			sessionId,
			question,
			thread,
			investigate,
			isGlobal,
			activeWorkspaceId,
			scopedWorkspaceIds,
			modelOverride,
			thinkingLevelOverride,
			sessionDigest,
			systemPromptOverride,
		} = reqParsed.value;
		const signal = c.req.raw.signal;
		if (signal.aborted) return RESPONSE_ALREADY_SENT;
		const investigation = investigate && ctx.paths && ctx.workspaceRegistry
			? await investigateGlobalContext({
				dataDir: ctx.dataDir,
				paths: ctx.paths,
				workspaceRegistry: ctx.workspaceRegistry,
				question,
				scope: isGlobal ? "global" : "session",
				...(isGlobal ? {} : { sessionId }),
				activeWorkspaceId,
				scopedWorkspaceIds,
				signal,
			})
			: { contextDigest: "", traceSteps: [], refs: [] };
		if (signal.aborted) return RESPONSE_ALREADY_SENT;
		const combinedDigest = [sessionDigest, investigation.contextDigest].filter(Boolean).join("\n\n");
		const raw = await completeSideQuestion({
			contextDigest: combinedDigest,
			thread,
			question,
			signal,
			...(modelOverride ? { modelOverride } : {}),
			...(thinkingLevelOverride ? { thinkingLevelOverride } : {}),
			...(systemPromptOverride ? { systemPromptOverride } : {}),
		});
		if (signal.aborted) return RESPONSE_ALREADY_SENT;
		const detailed: { answer: string; thinking?: string; startedAt?: string; finishedAt?: string } =
			typeof raw === "string" ? { answer: raw } : raw;
		if (!detailed?.answer) {
			return honoJson(c, 502, { error: "Side question completion failed or timed out" });
		}
		return honoJson(c, 200, {
			answer: detailed.answer,
			...(detailed.thinking ? { thinking: detailed.thinking } : {}),
			...(detailed.startedAt ? { startedAt: detailed.startedAt } : {}),
			...(detailed.finishedAt ? { finishedAt: detailed.finishedAt } : {}),
			...(investigation.traceSteps.length > 0 ? { traceSteps: investigation.traceSteps } : {}),
			...(investigation.refs.length > 0 ? { refs: investigation.refs } : {}),
		});
	});

	app.post("/api/btw/bring-back", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, BtwBringBackSchema);
		const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		const question = typeof body.question === "string" ? body.question.trim() : "";
		const answer = typeof body.answer === "string" ? body.answer.trim() : "";
		if (!sessionId || !question || !answer) {
			return honoJson(c, 400, { error: "Missing sessionId, question or answer" });
		}
		const sessionPath = await sessionPathFor(ctx, sessionId);
		if (!sessionPath) return honoJson(c, 404, { error: "Session not found" });
		try {
			// Route via AgentExecutor so worker-pool mode (where Master skips initSession)
			// appends the note through the worker IPC `append_notification` op.
			await getAgentExecutor().appendAssistantNotificationInSession(
				sessionPath,
				formatBtwForSession(question, answer),
				"btw",
			);
		} catch (err) {
			logger.warn({ err, sessionId }, "btw bring-back failed");
			return honoJson(c, 500, { error: "Failed to append the note to the session" });
		}
		return honoJson(c, 200, { ok: true });
	});

	app.post("/api/btw/ask/stream", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, BtwAskRequestSchema);
		const parsed = await parseBtwAskRequest(body, ctx);
		if (!parsed.ok) return honoJson(c, parsed.status, { error: parsed.error });
		if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
		const stream = openSse(c);
		if (!stream.closed) void streamAnswer(stream, ctx, parsed.value);
		return stream.response;
	});
}

async function streamAnswer(stream: SseStream, ctx: BtwRouteContext, input: ParsedBtwAskRequest) {
	const { send: sendEvent, signal } = stream;
	const {
		sessionId,
		question,
		thread,
		investigate,
		isGlobal,
		activeWorkspaceId,
		scopedWorkspaceIds,
		modelOverride,
		thinkingLevelOverride,
		sessionDigest,
		systemPromptOverride,
	} = input;
	try {
		const startedAt = new Date().toISOString();
		if (!sendEvent({ type: "start", startedAt })) return;
		const investigation = investigate && ctx.paths && ctx.workspaceRegistry
			? await investigateGlobalContext({
				dataDir: ctx.dataDir,
				paths: ctx.paths,
				workspaceRegistry: ctx.workspaceRegistry,
				question,
				scope: isGlobal ? "global" : "session",
				...(isGlobal ? {} : { sessionId }),
				activeWorkspaceId,
				scopedWorkspaceIds,
				signal,
				onStep: (step) => sendEvent({ type: "trace_step", step }),
			})
			: { contextDigest: "", traceSteps: [], refs: [] };
		if (stream.closed) return;
		if (investigation.refs.length > 0) {
			if (!sendEvent({ type: "refs", refs: investigation.refs })) return;
		}
		const combinedDigest = [sessionDigest, investigation.contextDigest].filter(Boolean).join("\n\n");
		const detailed = await streamSideQuestion({
			contextDigest: combinedDigest,
			thread,
			question,
			signal,
			...(modelOverride ? { modelOverride } : {}),
			...(thinkingLevelOverride ? { thinkingLevelOverride } : {}),
			...(systemPromptOverride ? { systemPromptOverride } : {}),
			onThinkingDelta: (delta) => sendEvent({ type: "thinking_delta", delta }),
			onTextDelta: (delta) => sendEvent({ type: "text_delta", delta }),
		});
		if (stream.closed) return;
		if (!detailed?.answer) {
			sendEvent({ type: "error", error: "Side question completion failed or timed out" });
			return;
		}
		sendEvent({
			type: "done",
			answer: detailed.answer,
			...(detailed.thinking ? { thinking: detailed.thinking } : {}),
			startedAt: detailed.startedAt ?? startedAt,
			finishedAt: detailed.finishedAt ?? new Date().toISOString(),
			...(investigation.traceSteps.length > 0 ? { traceSteps: investigation.traceSteps } : {}),
			...(investigation.refs.length > 0 ? { refs: investigation.refs } : {}),
		});
	} catch (err) {
		if (!stream.closed) {
			logger.warn({ err, sessionId }, "btw stream failed");
			sendEvent({ type: "error", error: err instanceof Error ? err.message : "Side question stream failed" });
		}
	} finally {
		stream.finish();
	}
}
