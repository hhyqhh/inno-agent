import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { optimizeUserPrompt, predictNextInput, type CompleteSideFn } from "../../agent/prompt-assist.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import type { SessionMessageSummary } from "../../shared/session-model.js";
import type { ConfigStore } from "../config-store.js";
import { honoJson, type HttpApp, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { PromptAssistOptimizeSchema, PromptAssistPredictSchema } from "../route-schemas.js";

/**
 * `/api/prompt-assist/*` routes — stateless composer assistance:
 *   - `POST /api/prompt-assist/predict`: Claude Code style next-input prediction
 *   - `POST /api/prompt-assist/optimize`: one-click draft prompt optimization
 */

const MAX_OPTIMIZE_DRAFT_CHARS = 16_000;
const MAX_PLACEHOLDERS = 64;

export interface PromptAssistRouteContext {
	configStore: ConfigStore;
	paths: RuntimePaths;
	sessionFileFromId: (sessionDir: string, id: string) => string | null | Promise<string | null>;
	parseSessionFile?: (filePath: string) => { messages: SessionMessageSummary[] } | null;
	parseSessionFileAsync?: (filePath: string) => Promise<{ messages: SessionMessageSummary[] } | null>;
	/** Optional injection hook for tests. */
	completeSide?: CompleteSideFn;
}

async function readSessionMessagesAsync(
	ctx: PromptAssistRouteContext,
	sessionId: string,
): Promise<SessionMessageSummary[]> {
	if (!sessionId) return [];
	const filePath = await ctx.sessionFileFromId(ctx.paths.sessionDir, sessionId);
	if (!filePath) return [];
	const parsed = ctx.parseSessionFileAsync
		? await ctx.parseSessionFileAsync(filePath)
		: ctx.parseSessionFile?.(filePath) ?? null;
	return parsed?.messages ?? [];
}

export function registerPromptAssistRoutes(app: HttpApp, ctx: PromptAssistRouteContext): void {
	app.post("/api/prompt-assist/predict", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, PromptAssistPredictSchema);
		const config = ctx.configStore.get();
		if (config.promptAssist?.predictEnabled === false) {
			return honoJson(c, 200, { suggestion: "" });
		}
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) {
			return honoJson(c, 200, { suggestion: "" });
		}

		const signal = c.req.raw.signal;
		if (signal.aborted) return RESPONSE_ALREADY_SENT;

		try {
			const messages = await readSessionMessagesAsync(ctx, sessionId);
			if (signal.aborted) return RESPONSE_ALREADY_SENT;
			if (messages.length === 0) {
				return honoJson(c, 200, { suggestion: "" });
			}
			const suggestion = await predictNextInput({
				config,
				messages,
				signal,
				completeSide: ctx.completeSide,
			});
			if (signal.aborted) return RESPONSE_ALREADY_SENT;
			return honoJson(c, 200, { suggestion });
		} catch (err) {
			if (signal.aborted) return RESPONSE_ALREADY_SENT;
			logger.debug({ err, sessionId }, "prompt-assist predict failed (non-fatal)");
			return honoJson(c, 200, { suggestion: "" });
		}
	});

	app.post("/api/prompt-assist/optimize", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, PromptAssistOptimizeSchema);
		const config = ctx.configStore.get();
		if (config.promptAssist?.optimizeEnabled === false) {
			return honoJson(c, 403, { error: "Prompt optimization is disabled in settings" });
		}
		const draft = typeof body.draft === "string" ? body.draft.trim() : "";
		if (!draft) {
			return honoJson(c, 400, { error: "Missing draft text" });
		}
		if (draft.length > MAX_OPTIMIZE_DRAFT_CHARS) {
			return honoJson(c, 400, { error: `Draft exceeds maximum length (${MAX_OPTIMIZE_DRAFT_CHARS})` });
		}
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		const placeholders = Array.isArray(body.placeholders)
			? body.placeholders.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, MAX_PLACEHOLDERS)
			: [];

		const signal = c.req.raw.signal;
		if (signal.aborted) return RESPONSE_ALREADY_SENT;

		let messages: SessionMessageSummary[] = [];
		if (sessionId) {
			try {
				messages = await readSessionMessagesAsync(ctx, sessionId);
			} catch (err) {
				logger.debug({ err, sessionId }, "prompt-assist optimize skipped session context");
			}
		}
		if (signal.aborted) return RESPONSE_ALREADY_SENT;

		const optimized = await optimizeUserPrompt({
			config,
			draft,
			messages,
			placeholders,
			signal,
			completeSide: ctx.completeSide,
		});
		if (signal.aborted) return RESPONSE_ALREADY_SENT;
		if (!optimized) {
			return honoJson(c, 502, { error: "Prompt optimization failed or timed out" });
		}
		return honoJson(c, 200, { optimized });
	});
}
