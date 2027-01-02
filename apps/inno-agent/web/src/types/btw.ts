import type { ChatTraceStep, ModelSwitchNotice, TurnModelConfig } from "./chat.js";
import type { InnoThinkingLevel } from "./settings.js";

/** Side-question data lives beside the main conversation and never enters the
 * main transcript unless the learner explicitly brings an exchange back. */

export interface BtwThreadTurn {
	question: string;
	answer: string;
}

export interface BtwReference {
	type: "file" | "session";
	label: string;
	path?: string;
	workspaceId?: string | null;
	sessionId?: string;
}

export interface BtwExchange extends BtwThreadTurn {
	id: string;
	thinking?: string;
	startedAt?: string;
	finishedAt?: string;
	status: "pending" | "done" | "error";
	/** Last request failure. A failed regeneration keeps the previous completed answer. */
	error?: string;
	/** True once this exchange has been brought back into the main session. */
	broughtBack?: boolean;
	/** Read-only global investigation steps rendered by AgentTraceTimeline. */
	traceSteps?: ChatTraceStep[];
	/** Clickable file/session references returned by read-only investigation. */
	refs?: BtwReference[];
	/** Active model/thinking configuration used when this question was sent. */
	modelConfig?: TurnModelConfig;
	/** Set on follow-up questions when model or thinking level changed since the previous exchange. */
	modelSwitch?: ModelSwitchNotice;
}

export interface BtwTabState {
	id: string;
	number: number;
	draft: string;
	scrollTop: number;
	exchanges: BtwExchange[];
	scope?: "session" | "global";
	investigate?: boolean;
	modelOverride?: { provider: string; id: string } | null;
	thinkingLevelOverride?: InnoThinkingLevel | null;
	/** Per-model thinking-level overrides keyed by `provider:id` so switching models back and forth in a tab keeps each model's choice. */
	thinkingLevelOverrides?: Record<string, InnoThinkingLevel>;
}

export interface BtwSessionState {
	nextTabNumber: number;
	activeTabId: string | null;
	tabs: BtwTabState[];
}

export interface BtwWindowGeometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface BtwStateResponse {
	session: BtwSessionState;
	window: BtwWindowGeometry;
	windowInitialized: boolean;
	minimized: boolean;
	docked?: boolean;
}
