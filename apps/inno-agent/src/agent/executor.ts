/**
 * Unified AgentExecutor facade.
 *
 * Abstracts session execution, cancellation, branching, resource reload, and
 * per-session quiesce/resume semantics behind one contract so Master routes,
 * channels, and scheduler can switch cleanly between `"in-process"` (Milestone 1)
 * and `"worker-pool"` (Milestone 2) via `INNO_EXECUTION_MODE`.
 */
import type { ImageContent } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { PromptRunLifecycle } from "./prompt-queue.js";
import {
	abortJobPromptInSession,
	abortPromptForTurnToken,
	appendAssistantNotificationInSession,
	branchSessionBeforeUserMessage,
	cancelSteerForTurnToken,
	persistCancelledQueuedTurn,
	persistPendingUserTurn,
	refreshConfiguredProviders,
	reloadResources,
	runManualCompactionInSession,
	runPromptInSession,
	runPromptStreamingInSession,
	steerPromptForTurnToken,
	syncConfig,
	type StreamEventCallback,
} from "./pi-runner.js";

export type ExecutionMode = "in-process" | "worker-pool";

export interface AgentExecutorStats {
	total: number;
	busy: number;
	idle: number;
	queuedWaiters: number;
	maxWorkers: number;
	warmWorkers: number;
	unexpectedExits: number;
}

export interface AgentExecutor {
	readonly mode: ExecutionMode;
	getStats?(): AgentExecutorStats;
	setMaxWorkers?(limit: number): void;
	isTurnQueued?(token: string): boolean;
	getSessionContextUsage?(sessionId: string): SessionContextUsage | null;
	seedSessionContextUsage?(sessionId: string, usage: SessionContextUsage, modelKey?: string): void;
	inspectSessionContextUsage?(
		sessionId: string,
		sessionPath: string,
		opts?: { signal?: AbortSignal; allowSpawn?: boolean },
	): Promise<SessionContextUsage | null>;
	clearSessionContextUsage?(sessionId: string): void;
	runPromptInSession(
		sessionPath: string,
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
		cwdOverride?: string,
	): Promise<string>;
	runPromptStreamingInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string>;
	runManualCompactionInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
	): Promise<string>;
	abortPromptForTurnToken(token: string): Promise<boolean>;
	steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean>;
	cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean>;
	abortJobPromptInSession(sessionPath: string): Promise<boolean>;
	branchSessionBeforeUserMessage(
		sessionPath: string,
		entryId: string,
		opts?: { signal?: AbortSignal },
	): Promise<{ replacedEntryId: string; branchMarkerId: string }>;
	appendAssistantNotificationInSession(sessionPath: string, text: string, model?: string): Promise<void>;
	persistPendingUserTurn(expectedSessionId?: string, sessionPath?: string): Promise<boolean> | boolean;
	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[], sessionPath?: string): Promise<boolean> | boolean;
	syncConfig(config: InnoConfig): void;
	refreshConfiguredProviders(config: InnoConfig): Promise<void>;
	reloadResources(): Promise<void>;
	/**
	 * Block new turns for `sessionId` until any active turn drains (inspired by
	 * `minimax-code`'s `quiesceSession`). Used before destructive session edits.
	 */
	quiesceSession(sessionId: string): Promise<void>;
	/** Lift an earlier quiesce so queued/new work can resume for `sessionId`. */
	resumeSession(sessionId: string): void;
	isSessionQuiesced(sessionId: string): boolean;
	shutdown(): Promise<void>;
}

export class InProcessAgentExecutor implements AgentExecutor {
	readonly mode: ExecutionMode = "in-process";
	private readonly quiescedSessions = new Set<string>();

	private assertNotQuiesced(sessionPath: string): void {
		const sessionId = sessionPath.split(/[\\/]/).pop() ?? sessionPath;
		if (this.quiescedSessions.has(sessionId) || this.quiescedSessions.has(sessionPath)) {
			throw new Error(`Session is currently quiesced: ${sessionId}`);
		}
	}

	runPromptInSession(
		sessionPath: string,
		prompt: string,
		images?: ImageContent[],
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		this.assertNotQuiesced(sessionPath);
		return runPromptInSession(sessionPath, prompt, images, imageFallbackPrompt, attachmentContext);
	}

	runPromptStreamingInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
		imageFallbackPrompt?: string,
		attachmentContext?: string,
	): Promise<string> {
		this.assertNotQuiesced(sessionPath);
		return runPromptStreamingInSession(
			sessionPath,
			prompt,
			onEvent,
			images,
			lifecycle,
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
		);
	}

	runManualCompactionInSession(
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
		lifecycle?: PromptRunLifecycle,
		cwdOverride?: string,
	): Promise<string> {
		this.assertNotQuiesced(sessionPath);
		return runManualCompactionInSession(sessionPath, prompt, onEvent, images, lifecycle, cwdOverride);
	}

	abortPromptForTurnToken(token: string): Promise<boolean> {
		return abortPromptForTurnToken(token);
	}

	steerPromptForTurnToken(token: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		return steerPromptForTurnToken(token, prompt, images, attachmentContext, steerId);
	}

	cancelSteerForTurnToken(token: string, steerId: string): Promise<boolean> {
		return cancelSteerForTurnToken(token, steerId);
	}

	abortJobPromptInSession(sessionPath: string): Promise<boolean> {
		return abortJobPromptInSession(sessionPath);
	}

	branchSessionBeforeUserMessage(
		sessionPath: string,
		entryId: string,
		opts?: { signal?: AbortSignal },
	): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
		return branchSessionBeforeUserMessage(sessionPath, entryId, opts);
	}

	appendAssistantNotificationInSession(sessionPath: string, text: string, model?: string): Promise<void> {
		return appendAssistantNotificationInSession(sessionPath, text, model);
	}

	persistPendingUserTurn(expectedSessionId?: string, _sessionPath?: string): boolean {
		return persistPendingUserTurn(expectedSessionId);
	}

	persistCancelledQueuedTurn(prompt: string, expectedSessionId: string, images?: ImageContent[], _sessionPath?: string): boolean {
		return persistCancelledQueuedTurn(prompt, expectedSessionId, images);
	}

	syncConfig(config: InnoConfig): void {
		syncConfig(config);
	}

	refreshConfiguredProviders(config: InnoConfig): Promise<void> {
		return refreshConfiguredProviders(config);
	}

	reloadResources(): Promise<void> {
		return reloadResources();
	}

	async quiesceSession(sessionId: string): Promise<void> {
		this.quiescedSessions.add(sessionId);
	}

	resumeSession(sessionId: string): void {
		this.quiescedSessions.delete(sessionId);
	}

	isSessionQuiesced(sessionId: string): boolean {
		return this.quiescedSessions.has(sessionId);
	}

	async shutdown(): Promise<void> {
		this.quiescedSessions.clear();
	}
}

let activeExecutor: AgentExecutor = new InProcessAgentExecutor();

export function getAgentExecutor(): AgentExecutor {
	return activeExecutor;
}

export function setAgentExecutor(executor: AgentExecutor): void {
	activeExecutor = executor;
}

export function resolveExecutionMode(env: NodeJS.ProcessEnv = process.env): ExecutionMode {
	const raw = env.INNO_EXECUTION_MODE?.trim().toLowerCase();
	if (raw === "worker-pool") return "worker-pool";
	return "in-process";
}
