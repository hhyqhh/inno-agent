import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentCapabilityBundle, AgentCapabilityContext, AgentCapabilityFactory } from "../agent/capabilities.js";
import { createL3Tools } from "../agent/tools/l3-tools.js";
import { formatRecallForPrompt, getL3Memory } from "../memory/l3/l3-memory.js";
import { createSkillGeneratorTools } from "../skill-generator/tools.js";
import { logger } from "../logger.js";

/**
 * Default composition root assembling the base platform capabilities
 * (L3 cross-conversation memory and skill-generator) into a single pluggable
 * bundle consumed by `inno-extension.ts`.
 *
 * Domain teams extending innoagent-base can register their own L1/L2 memory
 * layers, custom domain tools, and system prompt sections here (or inject a
 * custom `AgentCapabilityFactory` via `InnoExtensionDeps.capabilityFactory`).
 */
export const createDefaultCapabilities: AgentCapabilityFactory = (
	ctx: AgentCapabilityContext,
): AgentCapabilityBundle => {
	const { configHolder, paths } = ctx;

	// L3 cross-conversation recall gate. Defaults ON; only an explicit `false`
	// in config.memory disables it. Read live from configHolder so toggles
	// take effect without a restart.
	const isL3Enabled = () => configHolder.current.memory?.l3Enabled !== false;

	const tools: ToolDefinition[] = [];

	// 1. L3 cross-conversation memory (sqlite-backed recall)
	const l3Memory = getL3Memory(paths.l3DataDir, paths.sessionDir);
	tools.push(...createL3Tools(l3Memory, ctx.getCurrentSessionId, isL3Enabled));

	// 2. Skill-generator tools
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

	// Extension point: push domain-specific tools (e.g. L1 profile, L2 KB) here.

	return {
		tools,
		onBoot() {
			// Backfill L3 retrieval index in the background; never block boot.
			void l3Memory.backfill();
		},
		async getSystemContextSections() {
			// Extension point: return dynamic system prompt sections (e.g. user/learner profile).
			return [];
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
