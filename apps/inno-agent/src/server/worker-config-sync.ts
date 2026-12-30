/**
 * Worker-pool configuration synchronization helper (`server/worker-config-sync.ts`).
 *
 * Centralizes syncing config changes to active workers and invalidating stale
 * workers when MCP enablement or boot-time extension settings change.
 */
import { getAgentExecutor } from "../agent/executor.js";
import { reloadResources, syncConfig } from "../agent/pi-runner.js";
import type { WorkerPoolExecutor } from "../agent/worker-pool.js";
import {
	isCodemodeEnabled,
	isComputerUseEnabled,
	isLiteratureReviewEnabled,
	isSmartCompactEnabled,
	type InnoConfig,
} from "../config.js";
import { logger } from "../logger.js";
import type { McpHub } from "../mcp/mcp-hub.js";

export function buildWorkerExtensionFingerprint(config: InnoConfig): string {
	return JSON.stringify({
		officeEngineEnabled: config.plugins?.officeEngine?.enabled !== false,
		officeEnginePath: config.plugins?.officeEngine?.path ?? null,
		computerUseEnabled: isComputerUseEnabled(config),
		codemodeEnabled: isCodemodeEnabled(config),
		smartCompactEnabled: isSmartCompactEnabled(config),
		todoEnabled: config.plugins?.todo?.enabled !== false,
		webAccessEnabled: config.plugins?.webAccess?.enabled !== false,
		permissionSystemEnabled: config.plugins?.permissionSystem?.enabled !== false,
		subagentsEnabled: config.subagents?.enabled === true,
		literatureReviewEnabled: isLiteratureReviewEnabled(config),
		literatureReviewConfig: config.literatureReview ?? null,
	});
}

export function buildWorkerRuntimeConfigFingerprint(config: InnoConfig): string {
	// Exclude UI-only and Master-only fields (sidebarState, theme, modelOrder,
	// channels, server, maxConcurrentSessions) so cosmetic saves never dispatch
	// redundant worker config:sync calls or mark busy workers stale.
	const {
		ui: _ui,
		server: _server,
		feishu: _feishu,
		channels: _channels,
		bridge: _bridge,
		maxConcurrentSessions: _maxConcurrentSessions,
		...workerConfig
	} = config;
	return JSON.stringify(workerConfig);
}

export interface WorkerConfigSyncTracker {
	setMcpEnabledBaseline(enabled: boolean | undefined): void;
	setPoolExtensionBaseline(config: InnoConfig, active: boolean): void;
	onConfigSync(next: InnoConfig): void;
	reset(): void;
}

export function createWorkerConfigSyncTracker(deps: {
	getMcpHub: () => McpHub | null;
	getWorkerPool: () => WorkerPoolExecutor | null;
}): WorkerConfigSyncTracker {
	let lastMcpEnabled: boolean | undefined;
	let lastExtensionFingerprint: string | undefined;
	let lastWorkerConfigFingerprint: string | undefined;

	return {
		setMcpEnabledBaseline(enabled: boolean | undefined): void {
			lastMcpEnabled = enabled;
		},
		setPoolExtensionBaseline(config: InnoConfig, active: boolean): void {
			lastExtensionFingerprint = active ? buildWorkerExtensionFingerprint(config) : undefined;
			lastWorkerConfigFingerprint = active ? buildWorkerRuntimeConfigFingerprint(config) : undefined;
		},
		onConfigSync(next: InnoConfig): void {
			syncConfig(next);
			const nextWorkerFingerprint = buildWorkerRuntimeConfigFingerprint(next);
			const shouldSyncWorkers = lastWorkerConfigFingerprint === undefined || nextWorkerFingerprint !== lastWorkerConfigFingerprint;
			if (shouldSyncWorkers) {
				lastWorkerConfigFingerprint = nextWorkerFingerprint;
				getAgentExecutor().syncConfig(next);
			}

			const pool = deps.getWorkerPool();
			const hub = deps.getMcpHub();
			const nextMcpEnabled = next.mcp?.enabled === true;
			if (hub && pool && lastMcpEnabled !== undefined && nextMcpEnabled !== lastMcpEnabled) {
				lastMcpEnabled = nextMcpEnabled;
				void hub.reload().then((changed) => {
					if (changed && deps.getWorkerPool() === pool) pool.markWorkersStale();
				}).catch((err) => {
					logger.warn({ err }, "[inno-server] Master McpHub config-sync reload failed");
				});
			}

			if (pool && lastExtensionFingerprint !== undefined) {
				const nextFingerprint = buildWorkerExtensionFingerprint(next);
				if (nextFingerprint !== lastExtensionFingerprint) {
					lastExtensionFingerprint = nextFingerprint;
					// Recycle idle workers immediately and retire busy workers after their active
					// turn so plugin/extension toggles take effect on the next session/turn.
					pool.markWorkersStale();
				}
			}
		},
		reset(): void {
			lastMcpEnabled = undefined;
			lastExtensionFingerprint = undefined;
			lastWorkerConfigFingerprint = undefined;
		},
	};
}

export interface SkillsReloadScheduler {
	schedule(): void;
	cancel(): void;
}

/**
 * Debounced reload loop that coalesces burst skill/plugin mutations into a
 * single worker-pool and resource reload pass.
 */
export function createSkillsReloadScheduler(deps: {
	ensureAgentReady: () => Promise<void>;
	getMcpHub: () => McpHub | null;
	getWorkerPool: () => WorkerPoolExecutor | null;
}): SkillsReloadScheduler {
	let timer: ReturnType<typeof setTimeout> | null = null;
	let inFlight: Promise<void> | null = null;
	let pending = false;
	let closing = false;

	async function runLoop(): Promise<void> {
		while (pending && !closing) {
			pending = false;
			await deps.ensureAgentReady();
			if (closing) return;
			const pool = deps.getWorkerPool();
			const hub = deps.getMcpHub();
			if (pool) {
				await reloadResources().catch((err) => {
					logger.warn({ err }, "[inno-server] standalone skills reload failed");
				});
				if (hub && !closing) {
					const toolsChanged = await hub.reload().catch((err) => {
						logger.warn({ err }, "[inno-server] Master McpHub reload failed");
						return false;
					});
					if (toolsChanged) pool.markWorkersStale();
				}
			}
			if (!closing) {
				await getAgentExecutor().reloadResources();
			}
		}
	}

	function schedule(): void {
		if (closing) return;
		pending = true;
		if (timer !== null) clearTimeout(timer);
		timer = setTimeout(() => {
			timer = null;
			if (closing || inFlight) return;
			inFlight = runLoop()
				.catch((err) => {
					logger.warn({ err }, "[inno-server] skills reload failed");
				})
				.finally(() => {
					inFlight = null;
					if (pending && !closing && timer === null) schedule();
				});
		}, 120);
		timer.unref?.();
	}

	function cancel(): void {
		closing = true;
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
		pending = false;
	}

	return { schedule, cancel };
}
