import type { AgentSession, AgentSessionEvent, CompactionResult } from "@earendil-works/pi-coding-agent";
import { isSmartCompactEnabled, type InnoConfig } from "../config.js";
import {
	finalizePromptRun,
	type PromptRunLifecycle,
	type PromptRunOutcome,
} from "./prompt-queue.js";
import { isSmartCompactLoaded } from "./smart-compact-extension.js";

export type CompactionStreamEventCallback = (event: AgentSessionEvent) => void;

export interface ManualCompactionRunnerDeps {
	enqueue: <T>(task: () => Promise<T>) => Promise<T>;
	switchToSession: (sessionPath: string, opts?: { cwdOverride?: string }) => Promise<void>;
	alignModel?: () => Promise<void>;
	getSession: () => AgentSession;
	getConfig: () => InnoConfig | null;
	notifyPromptEvent: (event: AgentSessionEvent) => void;
	appendAssistantNotification: (text: string, model?: string) => void;
	setActivePromptToken: (token: string | null) => void;
	clearActivePromptTokenIfMatches: (token: string | undefined) => void;
	isSmartCompactActive?: (config: InnoConfig | null) => boolean;
}

function formatCompactionDuration(durationMs: number | undefined): string {
	if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return "";
	const seconds = Math.max(1, Math.round(durationMs / 1000));
	return `${seconds} 秒`;
}

export function formatCompactionNotification(result: CompactionResult | undefined, durationMs?: number): string {
	const duration = formatCompactionDuration(durationMs);
	const before = result?.tokensBefore;
	const after = result?.estimatedTokensAfter;
	if (typeof before === "number" && typeof after === "number") {
		const summary = `上下文压缩完成：约 ${before.toLocaleString("en-US")} → ${after.toLocaleString("en-US")} tokens`;
		return duration ? `${summary} · ${duration}` : `${summary}。`;
	}
	return duration ? `上下文压缩完成 · ${duration}` : "上下文压缩完成。";
}

/** Execute one manual compaction and wait until Pi has committed or rejected it. */
export async function compactSessionManually(
	session: AgentSession,
	useSmartCompact: boolean,
	onEvent: CompactionStreamEventCallback,
): Promise<CompactionResult | undefined> {
	let sawManualStart = false;
	let compactionResult: CompactionResult | undefined;
	let markStarted: () => void = () => {};
	const started = new Promise<void>((resolve) => { markStarted = resolve; });
	let markSettled: (error?: Error) => void = () => {};
	const settled = new Promise<Error | undefined>((resolve) => { markSettled = resolve; });
	const unsubscribe = session.subscribe((event) => {
		onEvent(event);
		if (event.type === "compaction_start" && event.reason === "manual") {
			sawManualStart = true;
			markStarted();
		} else if (event.type === "compaction_end" && event.reason === "manual") {
			compactionResult = event.result;
			markSettled(event.result ? undefined : new Error(event.errorMessage ?? "Compaction cancelled"));
		}
	});
	try {
		if (!useSmartCompact) return await session.compact();
		await session.prompt("/smart-compact fast");
		// ctx.compact() starts after an abort/idle await, so the start event may
		// trail command return by one event-loop turn.
		if (!sawManualStart) {
			await Promise.race([started, new Promise<void>((resolve) => setTimeout(resolve, 50))]);
		}
		if (!sawManualStart) {
			throw new Error("Smart Compact did not start compaction; the session may be too small or no summary model is available");
		}
		const compactionError = await settled;
		if (compactionError) throw compactionError;
		return compactionResult;
	} finally {
		unsubscribe();
	}
}

/**
 * Execute /compact-now inside a serialized queue slot without creating a model
 * chat turn. Appends a zero-usage assistant notification so canonical history
 * and the web stream share a persistable terminal result.
 */
export function runManualCompactionWithDeps(
	deps: ManualCompactionRunnerDeps,
	sessionPath: string,
	onEvent: CompactionStreamEventCallback,
	lifecycle?: PromptRunLifecycle,
	cwdOverride?: string,
): Promise<string> {
	const isSmartActive = deps.isSmartCompactActive
		?? ((config) => Boolean(config && isSmartCompactEnabled(config) && isSmartCompactLoaded()));

	return deps.enqueue(async () => {
		let outcome: PromptRunOutcome = { type: "error", error: new Error("Compaction did not start") };
		let fullText = "";
		try {
			await deps.switchToSession(sessionPath, { cwdOverride });
			if (deps.alignModel) await deps.alignModel();
			if (lifecycle?.isCancellationRequested?.() || (lifecycle?.shouldStart && !(await lifecycle.shouldStart()))) {
				outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
			} else {
				deps.setActivePromptToken(lifecycle?.token ?? null);
				await lifecycle?.onStart?.();
				const session = deps.getSession();
				try {
					const useSmartCompact = isSmartActive(deps.getConfig());
					const startedAt = Date.now();
					const compactionResult = await compactSessionManually(session, useSmartCompact, (event) => {
						deps.notifyPromptEvent(event);
						onEvent(event);
					});
					fullText = formatCompactionNotification(compactionResult, Date.now() - startedAt);
					// Once Pi commits compaction, cancellation cannot roll it back.
					deps.appendAssistantNotification(fullText, "compaction");
					outcome = { type: "completed", fullText };
				} catch (error) {
					outcome = lifecycle?.isCancellationRequested?.()
						? { type: "aborted", reason: "cancelled", error, fullText }
						: { type: "error", error, fullText };
				}
			}
		} catch (error) {
			outcome = lifecycle?.isCancellationRequested?.()
				? { type: "aborted", reason: "cancelled", error, fullText }
				: { type: "error", error, fullText };
		}

		try {
			await finalizePromptRun(outcome, lifecycle, sessionPath);
		} finally {
			deps.clearActivePromptTokenIfMatches(lifecycle?.token);
		}
		if (outcome.type === "error") throw outcome.error instanceof Error ? outcome.error : new Error("Compaction failed");
		return outcome.fullText ?? "";
	});
}
