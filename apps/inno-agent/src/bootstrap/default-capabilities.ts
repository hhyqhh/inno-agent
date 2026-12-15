import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentCapabilityBundle, AgentCapabilityContext, AgentCapabilityFactory } from "../agent/capabilities.js";
import { ONBOARDING_GUIDE } from "../agent/system-prompt.js";
import { createLearnerTools } from "../agent/tools/learner-tools.js";
import { createL2Tools } from "../agent/tools/l2-tools.js";
import { createL3Tools } from "../agent/tools/l3-tools.js";
import { isProfileEmpty, loadProfileAsync, loadRecentEventsAsync } from "../memory/learner/profile-store.js";
import { buildContextPack, formatContextPackForPrompt } from "../memory/learner/context-pack.js";
import { getL2Memory } from "../memory/l2/l2-memory.js";
import { formatRecallForPrompt, getL3Memory } from "../memory/l3/l3-memory.js";
import { createChannelTools, createStateDbChannelOutbox } from "../channels/channel-tools.js";
import { createSkillGeneratorTools } from "../skill-generator/tools.js";
import { getOpenStateDb } from "../storage/state-db.js";
import { logger } from "../logger.js";

/**
 * Default composition root assembling Inno's domain capabilities (L1/L2/L3
 * memory, chat channels, and skill-generator) into a single pluggable bundle
 * consumed by `inno-extension.ts`.
 */
export const createDefaultCapabilities: AgentCapabilityFactory = (
	ctx: AgentCapabilityContext,
): AgentCapabilityBundle => {
	const { configHolder, paths, channelRegistry } = ctx;

	// Memory-layer runtime gates. All default ON; only an explicit `false`
	// in config.memory disables a layer. Read live from configHolder so the
	// toggles take effect without a restart.
	const isL1Enabled = () => configHolder.current.memory?.l1Enabled !== false;
	const isL2Enabled = () => configHolder.current.memory?.l2Enabled !== false;
	const isL3Enabled = () => configHolder.current.memory?.l3Enabled !== false;

	const tools: ToolDefinition[] = [];

	// 1. L1 learner tools
	tools.push(
		...createLearnerTools(
			paths.learnerDataDir,
			"default",
			isL1Enabled,
			paths.l2DataDir,
			isL2Enabled,
		),
	);

	// 2. Channel tools (send workspace files out to chat channels)
	if (channelRegistry) {
		tools.push(
			...createChannelTools({
				channelRegistry,
				workspaceRegistry: ctx.workspaceRegistry,
				getCurrentSessionId: ctx.getCurrentSessionId,
				workspaceDir: paths.workspaceDir,
				recordChannelInteraction: ctx.recordChannelInteraction,
				outbox: createStateDbChannelOutbox(() => getOpenStateDb(paths.dataDir)),
			}),
		);
	}

	// 3. L2 Wiki memory tools
	const l2Memory = getL2Memory(paths.l2DataDir);
	tools.push(
		...createL2Tools(
			paths.l2DataDir,
			isL2Enabled,
			l2Memory,
			ctx.getActiveWorkspaceDir,
			ctx.getAllowedReadDirs,
		),
	);

	// 4. L3 cross-conversation memory (sqlite-backed recall)
	const l3Memory = getL3Memory(paths.l3DataDir, paths.sessionDir);
	tools.push(...createL3Tools(l3Memory, ctx.getCurrentSessionId, isL3Enabled));

	// 5. Skill-generator tools
	tools.push(
		...createSkillGeneratorTools({
			dataDir: paths.dataDir,
			sessionDir: paths.sessionDir,
			skillsDir: paths.skillsDir,
			l3Memory,
			isL3Enabled,
			getWorkspaceDir: ctx.getActiveWorkspaceDir,
			onSkillsChanged: ctx.onSkillsChanged,
		}),
	);

	return {
		tools,
		onBoot() {
			// Backfill retrieval indexes in the background; never block boot.
			// Index sync runs even when L2/L3 is disabled so re-enabling has no gap.
			void l2Memory.backfill();
			void l3Memory.backfill();
		},
		async getSystemContextSections() {
			const sections: string[] = [];
			if (isL1Enabled()) {
				const [profile, recentEvents] = await Promise.all([
					loadProfileAsync(paths.learnerDataDir),
					loadRecentEventsAsync(paths.learnerDataDir, 8),
				]);
				if (isProfileEmpty(profile)) {
					sections.push(ONBOARDING_GUIDE);
				}
				const contextPack = buildContextPack(profile, recentEvents);
				sections.push(formatContextPackForPrompt(contextPack));
			}
			return sections;
		},
		async getTurnRecallSections(input) {
			if (!isL3Enabled() || !input.prompt) return [];
			try {
				const preferredSessionIds = input.relatedSessionIds?.length
					? new Set(input.relatedSessionIds)
					: undefined;
				const recalled = await l3Memory.recall(
					input.prompt,
					input.sessionId || undefined,
					preferredSessionIds ? { preferredSessionIds } : undefined,
				);
				const recallSection = formatRecallForPrompt(recalled);
				return recallSection ? [recallSection] : [];
			} catch (err) {
				// best-effort — recall failures must not block the turn
				logger.warn({ err }, "L3 recall failed (non-fatal)");
				return [];
			}
		},
		async onAgentEnd(sessionId: string) {
			if (sessionId) await l3Memory.indexById(sessionId);
		},
	};
};
