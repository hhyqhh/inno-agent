import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ConfigHolder } from "./config-holder.js";
import type { RuntimePaths } from "../runtime.js";
import type { ChannelRegistry } from "../channels/channel.js";
import type { ChannelName } from "../channels/types.js";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import type { L2Memory } from "../memory/l2/l2-memory.js";
import type { L3Memory } from "../memory/l3/l3-memory.js";
import type { SkillTrace } from "../skill-generator/trace.js";

/** These reads can open databases or trigger backfill. Workers only get the RPC surface. */
export interface WorkerHostServices {
	l2: Pick<L2Memory, "search" | "indexPageByPath" | "reconcile">;
	l3: Pick<L3Memory, "recall" | "searchLexical">;
	extractSessionTrace(sessionId: string): Promise<SkillTrace | null>;
}

/**
 * Runtime context passed to a capability factory when assembling domain tools,
 * prompt context providers, and post-turn hooks for the agent extension.
 */
export interface AgentCapabilityContext {
	configHolder: ConfigHolder;
	paths: RuntimePaths;
	channelRegistry?: ChannelRegistry;
	workspaceRegistry?: WorkspaceRegistry;
	getCurrentSessionId?: () => string;
	recordChannelInteraction?: (channel: ChannelName) => void;
	onSkillsChanged?: () => void;
	getActiveWorkspaceDir: () => Promise<string> | string;
	getAllowedReadDirs?: () => Promise<string[]> | string[];
	workerHost?: WorkerHostServices;
}

interface AgentPromptContextInput {
	prompt?: string;
	sessionId?: string;
	relatedSessionIds?: readonly string[];
}

export interface AgentCapabilityBundle {
	/** Domain tools to register on the agent runtime (memory, channels, skill-generator, etc.). */
	tools: ToolDefinition[];
	/** Optional non-blocking warm-up called once at extension boot (e.g. L2/L3 index backfill). */
	onBoot?: () => void;
	/** Sections appended to the static system prompt prefix (e.g. session-pinned L1 snapshot). */
	getSystemContextSections?: (input?: AgentPromptContextInput) => Promise<string[]>;
	/** Clear any cached session-level system prompt snapshot (e.g. after compaction). */
	invalidateSessionSnapshot?: (sessionId?: string) => void;
	/** Turn-specific recall sections appended after workspace context (e.g. L3 recall). */
	getTurnRecallSections?: (input: AgentPromptContextInput) => Promise<string[]>;
	/** Post-turn hook called on `agent_end` (e.g. L3 incremental session indexing). */
	onAgentEnd?: (sessionId: string) => Promise<void>;
}

export type AgentCapabilityFactory = (ctx: AgentCapabilityContext) => AgentCapabilityBundle;
