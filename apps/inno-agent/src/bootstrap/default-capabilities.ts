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
	const host = ctx.workerHost;
	const l2Memory = host ? { dataDir: paths.l2DataDir, ...host.l2 } : getL2Memory(paths.l2DataDir);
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
	const l3Memory = host ? host.l3 : getL3Memory(paths.l3DataDir, paths.sessionDir);
	tools.push(...createL3Tools(l3Memory, ctx.getCurrentSessionId, isL3Enabled));

	// 5. Skill-generator tools
	tools.push(
		...createSkillGeneratorTools({
			dataDir: paths.dataDir,
			sessionDir: paths.sessionDir,
			skillsDir: paths.skillsDir,
			l3Memory,
			extractTrace: host?.extractSessionTrace,
			isL3Enabled,
			getWorkspaceDir: ctx.getActiveWorkspaceDir,
			onSkillsChanged: ctx.onSkillsChanged,
		}),
	);

	// Session-scoped L1 prompt snapshot (ZCode Prompt Snapshot pattern):
	// Freeze the rendered L1 context pack on the first turn of each session so
	// mid-session `recentEvents` updates and wall-clock `retrievability` decay
	// do not churn the static system-prompt prefix and bust upstream KV caches.
	// Refreshed automatically when onboarding completes (empty -> populated) or
	// after `session_compact` via `invalidateSessionSnapshot`.
	interface L1SessionSnapshot {
		sections: string[];
		isOnboarding: boolean;
	}
	const L1_SESSION_SNAPSHOT_MAX = 128;
	const l1SessionSnapshots = new Map<string, L1SessionSnapshot>();

	const storeL1Snapshot = (sessionKey: string, snapshot: L1SessionSnapshot): void => {
		if (l1SessionSnapshots.has(sessionKey)) {
			l1SessionSnapshots.delete(sessionKey);
		} else if (l1SessionSnapshots.size >= L1_SESSION_SNAPSHOT_MAX) {
			const oldestKey = l1SessionSnapshots.keys().next().value;
			if (oldestKey !== undefined) l1SessionSnapshots.delete(oldestKey);
		}
		l1SessionSnapshots.set(sessionKey, snapshot);
	};

	const buildFreshL1Snapshot = async (
		prefetchedProfile?: Awaited<ReturnType<typeof loadProfileAsync>>,
	): Promise<L1SessionSnapshot> => {
		const [profile, recentEvents] = await Promise.all([
			prefetchedProfile !== undefined ? Promise.resolve(prefetchedProfile) : loadProfileAsync(paths.learnerDataDir),
			loadRecentEventsAsync(paths.learnerDataDir, 8),
		]);
		const empty = isProfileEmpty(profile);
		const sections: string[] = [];
		if (empty) {
			sections.push(ONBOARDING_GUIDE);
		}
		const contextPack = buildContextPack(profile, recentEvents);
		sections.push(formatContextPackForPrompt(contextPack));
		return { sections, isOnboarding: empty };
	};

	return {
		tools,
		onBoot: host ? undefined : () => {
			// Backfill retrieval indexes in the background; never block boot.
			// Index sync runs even when L2/L3 is disabled so re-enabling has no gap.
			void getL2Memory(paths.l2DataDir).backfill();
			void getL3Memory(paths.l3DataDir, paths.sessionDir).backfill();
		},
		async getSystemContextSections(input) {
			const sessionKey = input?.sessionId?.trim() || ctx.getCurrentSessionId?.()?.trim() || "";
			if (!isL1Enabled()) {
				if (sessionKey) l1SessionSnapshots.delete(sessionKey);
				return [];
			}

			if (sessionKey) {
				const cached = l1SessionSnapshots.get(sessionKey);
				if (cached) {
					if (!cached.isOnboarding) {
						storeL1Snapshot(sessionKey, cached);
						return [...cached.sections];
					}
					const currentProfile = await loadProfileAsync(paths.learnerDataDir);
					if (isProfileEmpty(currentProfile)) {
						storeL1Snapshot(sessionKey, cached);
						return [...cached.sections];
					}
					const refreshed = await buildFreshL1Snapshot(currentProfile);
					storeL1Snapshot(sessionKey, refreshed);
					return [...refreshed.sections];
				}
			}

			const snapshot = await buildFreshL1Snapshot();
			if (sessionKey) {
				storeL1Snapshot(sessionKey, snapshot);
			}
			return [...snapshot.sections];
		},
		invalidateSessionSnapshot(sessionId?: string) {
			const key = sessionId?.trim();
			if (key) {
				l1SessionSnapshots.delete(key);
			} else {
				l1SessionSnapshots.clear();
			}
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
		onAgentEnd: host ? undefined : async (sessionId: string) => {
			if (sessionId) await getL3Memory(paths.l3DataDir, paths.sessionDir).indexById(sessionId);
		},
	};
};
