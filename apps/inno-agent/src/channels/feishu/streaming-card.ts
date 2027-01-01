/**
 * Manages a single streaming card session for a Feishu message.
 * Handles throttled updates, state accumulation, and graceful finalization.
 */
import { FeishuAPI, type StreamingCardState } from "./feishu-api.js";
import { channelsLogger as logger } from "../../logger.js";

const UPDATE_INTERVAL_MS = 800; // throttle card patches to avoid rate limits (5 QPS)
const MIN_DELTA_CHARS = 20; // don't update for trivial deltas

export interface StreamingCardSession {
	/** Append text to the answer section. */
	appendAnswer(delta: string): void;
	/** Append text to the thinking section. */
	appendThinking(delta: string): void;
	/** Record a tool call starting. */
	toolStart(name: string, id?: string): void;
	/** Record a tool call completed. */
	toolEnd(id: string, isError?: boolean, summary?: string): void;
	/** Mark the card as errored. */
	setError(message: string): void;
	/** Finalize the card (last update with complete state). */
	finalize(): Promise<void>;
}

export function createStreamingCardSession(
	api: FeishuAPI,
	cardMessageId: string,
): StreamingCardSession {
	const state: StreamingCardState = {
		answerText: "",
		thinkingText: "",
		toolCalls: [],
		isComplete: false,
	};

	// Track tool calls by ID for matching start/end
	const toolIdMap = new Map<string, number>(); // id -> index in toolCalls

	let updateTimer: ReturnType<typeof setTimeout> | null = null;
	let lastUpdateLen = 0;
	let updating: Promise<void> | undefined;
	let dirty = false;
	let finalizing: Promise<void> | undefined;

	// Coalesce intermediate patches, but never let an old in-flight snapshot
	// arrive after the terminal card. Only acknowledge the length actually sent.
	function flushUpdate(): void {
		if (state.isComplete) return;
		if (updating) {
			dirty = true;
			return;
		}
		const length = state.answerText.length + state.thinkingText.length;
		updating = api.patchCard(cardMessageId, api.buildStreamingCard(state))
			.then(() => { lastUpdateLen = length; })
			.catch(() => { logger.warn({ cardMessageId }, "[feishu-streaming] card patch failed"); })
			.finally(() => {
				updating = undefined;
				if (dirty) {
					dirty = false;
					flushUpdate();
				}
			});
	}

	function scheduleUpdate(): void {
		if (state.isComplete || updateTimer) return;
		const currentLen = state.answerText.length + state.thinkingText.length;
		if (currentLen - lastUpdateLen < MIN_DELTA_CHARS) return;

		updateTimer = setTimeout(() => {
			updateTimer = null;
			flushUpdate();
		}, UPDATE_INTERVAL_MS);
	}

	return {
		appendAnswer(delta: string): void {
			state.answerText += delta;
			scheduleUpdate();
		},

		appendThinking(delta: string): void {
			state.thinkingText += delta;
			scheduleUpdate();
		},

		toolStart(name: string, id?: string): void {
			const idx = state.toolCalls.length;
			state.toolCalls.push({ name, status: "running" });
			if (id) toolIdMap.set(id, idx);
			// Tool start is important — flush immediately
			flushUpdate();
		},

		toolEnd(id: string, isError?: boolean, summary?: string): void {
			const idx = toolIdMap.get(id);
			if (idx !== undefined && state.toolCalls[idx]) {
				state.toolCalls[idx].status = isError ? "error" : "done";
				if (summary) state.toolCalls[idx].summary = summary;
			}
			flushUpdate();
		},

		setError(message: string): void {
			state.error = message;
			flushUpdate();
		},

		finalize(): Promise<void> {
			if (finalizing) return finalizing;
			if (updateTimer) clearTimeout(updateTimer);
			state.isComplete = true;
			const card = api.buildStreamingCard(state);
			finalizing = Promise.resolve(updating).then(() => api.patchCard(cardMessageId, card));
			return finalizing;
		},
	};
}
