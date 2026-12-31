/**
 * Unified AgentExecutor facade.
 *
 * Abstracts session execution, cancellation, branching, resource reload, and
 * per-session quiesce/resume semantics behind one contract backed by
 * `WorkerPoolExecutor` in production.
 */
import type { ImageContent } from "@earendil-works/pi-ai";
import type { InnoConfig } from "../config.js";
import type {
	SubagentRpcMethod,
	SubagentRpcResult,
} from "../shared/subagent-protocol.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { StreamEventCallback } from "./pi-session-runtime.js";
import type { PromptRunLifecycle } from "./prompt-queue.js";

export type ExecutionMode = "worker-pool";

export interface AgentExecutorStats {
	total: number;
	busy: number;
	idle: number;
	available: number;
	retiring: number;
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
	callSubagentRpc?(
		sessionId: string,
		sessionPath: string,
		method: SubagentRpcMethod,
		params?: Record<string, unknown>,
		opts?: { timeoutMs?: number },
	): Promise<SubagentRpcResult>;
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

class IdleAgentExecutor implements AgentExecutor {
	readonly mode: ExecutionMode = "worker-pool";
	private readonly quiescedSessions = new Set<string>();

	private notInitialized(): never {
		throw new Error("Agent executor is not initialized");
	}

	runPromptInSession(): Promise<string> {
		this.notInitialized();
	}

	runPromptStreamingInSession(): Promise<string> {
		this.notInitialized();
	}

	runManualCompactionInSession(): Promise<string> {
		this.notInitialized();
	}

	async abortPromptForTurnToken(): Promise<boolean> {
		return false;
	}

	async steerPromptForTurnToken(): Promise<boolean> {
		return false;
	}

	async cancelSteerForTurnToken(): Promise<boolean> {
		return false;
	}

	async abortJobPromptInSession(): Promise<boolean> {
		return false;
	}

	branchSessionBeforeUserMessage(): Promise<{ replacedEntryId: string; branchMarkerId: string }> {
		this.notInitialized();
	}

	appendAssistantNotificationInSession(): Promise<void> {
		this.notInitialized();
	}

	persistPendingUserTurn(): boolean {
		return false;
	}

	persistCancelledQueuedTurn(): boolean {
		return false;
	}

	syncConfig(): void {}

	async refreshConfiguredProviders(): Promise<void> {}

	async reloadResources(): Promise<void> {}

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

export function createIdleAgentExecutor(): AgentExecutor {
	return new IdleAgentExecutor();
}

let activeExecutor: AgentExecutor = createIdleAgentExecutor();

export function getAgentExecutor(): AgentExecutor {
	return activeExecutor;
}

export function setAgentExecutor(executor: AgentExecutor): void {
	activeExecutor = executor;
}

export function resetAgentExecutor(): void {
	activeExecutor = createIdleAgentExecutor();
}
