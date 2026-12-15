import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import {
	isCodemodeEnabled,
	isComputerUseEnabled,
	type InnoConfig,
} from "../../config.js";
import type { ConfigStore } from "../config-store.js";
import {
	inspectOfficeEngine,
	setConfiguredLibreOfficePath,
	type OfficeEngineInspection,
} from "../../office/engine-locator.js";
import {
	cancelLibreOfficeInstall,
	getLibreOfficeInstallProgress,
	isLibreOfficeInstallSupported,
	startLibreOfficeInstall,
	subscribeLibreOfficeInstall,
	uninstallManagedLibreOffice,
	type LibreOfficeInstallProgress,
} from "../../office/libreoffice-installer.js";
import type { RuntimePaths } from "../../runtime.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { json, matchRoute, readBody } from "../http-helpers.js";

export type PluginCategory = "office" | "agent";
export type PluginActivation = "immediate" | "restart";
export type PluginRuntimeKind = "local-engine" | "builtin-editor" | "agent-extension";

export type PluginId =
	| "office-engine"
	| "word-editor"
	| "xlsx-editor"
	| "pptx-editor"
	| "computer-use"
	| "codemode";

export interface PluginSourceMeta {
	/** Upstream project or npm package name. */
	project: string;
	/** Author or maintaining organization. */
	author: string;
	/** Project homepage or source repository URL. */
	website: string;
	/** SPDX license identifier. */
	license: string;
	/** Bundled version or commit ref when known. */
	version?: string;
}

export interface PluginDescriptor {
	id: PluginId;
	category: PluginCategory;
	runtimeKind: PluginRuntimeKind;
	enabled: boolean;
	/** True only when a restart-scoped plugin's persisted state differs from the running process baseline. */
	restartRequired: boolean;
	activation: PluginActivation;
	tools: string[];
	surfaces: string[];
	source: PluginSourceMeta;
	/** Additional plugin-specific state (e.g. LibreOffice inspection). */
	config?: {
		officeEngine?: OfficeEngineInspection;
		officeInstallSupported?: boolean;
		officeInstallProgress?: LibreOfficeInstallProgress;
		computerUseExplicit?: boolean | null;
		isDesktop?: boolean;
	};
}

export interface PluginsOverviewResponse {
	plugins: PluginDescriptor[];
	platform: NodeJS.Platform;
}

export interface PluginsRouteContext {
	paths: RuntimePaths;
	configStore: ConfigStore;
	scheduleSkillsReload: () => void;
}

const VALID_PLUGIN_IDS = new Set<PluginId>([
	"office-engine",
	"word-editor",
	"xlsx-editor",
	"pptx-editor",
	"computer-use",
	"codemode",
]);

function isPluginId(value: string): value is PluginId {
	return VALID_PLUGIN_IDS.has(value as PluginId);
}

type RestartScopedPluginId = "office-engine" | "computer-use" | "codemode";

/**
 * Snapshot of the restart-scoped plugin states that were active when this
 * server process bootstrapped. Comparing persisted config against this baseline
 * ensures toggling off and back on clears `restartRequired` cleanly (even across
 * browser reloads).
 */
let runtimeBaseline: Record<RestartScopedPluginId, boolean> | null = null;

function resolveRestartScopedStates(config: InnoConfig): Record<RestartScopedPluginId, boolean> {
	return {
		"office-engine": config.plugins?.officeEngine?.enabled !== false,
		"computer-use": isComputerUseEnabled(config),
		codemode: isCodemodeEnabled(config),
	};
}

export function capturePluginRuntimeBaseline(config: InnoConfig): void {
	runtimeBaseline = resolveRestartScopedStates(config);
}

export function resetPluginRuntimeBaselineForTest(): void {
	runtimeBaseline = null;
}

export async function buildPluginsOverview(config: InnoConfig): Promise<PluginsOverviewResponse> {
	const officeInspection = await inspectOfficeEngine();
	if (!runtimeBaseline) {
		runtimeBaseline = resolveRestartScopedStates(config);
	}
	const currentRestartStates = resolveRestartScopedStates(config);

	const plugins: PluginDescriptor[] = [
		{
			id: "office-engine",
			category: "office",
			runtimeKind: "local-engine",
			enabled: currentRestartStates["office-engine"],
			restartRequired: currentRestartStates["office-engine"] !== runtimeBaseline["office-engine"],
			activation: "restart",
			tools: [
				"office_engine_status",
				"office_create_document",
				"office_open_document",
				"office_edit_document",
				"office_render_document",
				"office_close_document",
			],
			surfaces: ["word-high-fidelity-preview"],
			source: {
				project: "LibreOffice",
				author: "The Document Foundation",
				website: "https://www.libreoffice.org",
				license: "MPL-2.0",
				version: officeInspection.version ?? undefined,
			},
			config: {
				officeEngine: officeInspection,
				officeInstallSupported: isLibreOfficeInstallSupported(),
				officeInstallProgress: getLibreOfficeInstallProgress(),
			},
		},
		{
			id: "word-editor",
			category: "office",
			runtimeKind: "builtin-editor",
			enabled: config.plugins?.wordEditor?.enabled !== false,
			restartRequired: false,
			activation: "immediate",
			tools: [],
			surfaces: ["docx-inline-editor"],
			source: {
				project: "EigenPal DOCX Editor (@docx-editor.dev/react)",
				author: "EigenPal",
				website: "https://docx-editor.dev",
				license: "Apache-2.0",
				version: "2.42.0",
			},
		},
		{
			id: "xlsx-editor",
			category: "office",
			runtimeKind: "builtin-editor",
			enabled: config.plugins?.xlsxEditor?.enabled !== false,
			restartRequired: false,
			activation: "immediate",
			tools: [],
			surfaces: ["xlsx-inline-editor"],
			source: {
				project: "IronCalc (@ironcalc/workbook)",
				author: "IronCalc",
				website: "https://github.com/ironcalc/IronCalc",
				license: "MIT OR Apache-2.0",
				version: "0.9.1",
			},
		},
		{
			id: "pptx-editor",
			category: "office",
			runtimeKind: "builtin-editor",
			enabled: config.plugins?.pptxEditor?.enabled !== false,
			restartRequired: false,
			activation: "immediate",
			tools: [],
			surfaces: ["pptx-inline-editor"],
			source: {
				project: "PPTist",
				author: "pipipi-pikachu",
				website: "https://github.com/pipipi-pikachu/PPTist",
				license: "AGPL-3.0",
				version: "commit 04e06cb",
			},
		},
		{
			id: "computer-use",
			category: "agent",
			runtimeKind: "agent-extension",
			enabled: currentRestartStates["computer-use"],
			restartRequired: currentRestartStates["computer-use"] !== runtimeBaseline["computer-use"],
			activation: "restart",
			tools: ["find_roots", "observe_ui", "search_ui", "act_ui"],
			surfaces: [],
			source: {
				project: "@injaneity/pi-computer-use",
				author: "injaneity",
				website: "https://github.com/injaneity/pi-computer-use",
				license: "MIT",
				version: "0.5.1",
			},
			config: {
				computerUseExplicit: config.plugins?.computerUse?.enabled ?? null,
				isDesktop: process.env.INNOAGENT_BASE_DESKTOP === "1",
			},
		},
		{
			id: "codemode",
			category: "agent",
			runtimeKind: "agent-extension",
			enabled: currentRestartStates.codemode,
			restartRequired: currentRestartStates.codemode !== runtimeBaseline.codemode,
			activation: "restart",
			tools: ["codemode"],
			surfaces: [],
			source: {
				project: "@earendil-works/pi-coding-agent (codemode)",
				author: "Mario Zechner",
				website: "https://github.com/earendil-works/pi",
				license: "MIT",
				version: "1.7.0",
			},
		},
	];

	return {
		plugins,
		platform: process.platform,
	};
}

/**
 * /api/plugins* route domain. Owns plugin discovery, runtime checks (e.g.
 * LibreOffice), and unified persistence to config.plugins via the shared
 * single-writer saveConfig path.
 */
export async function handlePluginsRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: PluginsRouteContext,
): Promise<boolean> {
	const { paths, configStore } = ctx;
	const applyConfigUpdate = (
		updater: (current: InnoConfig) => InnoConfig | void,
	): Promise<InnoConfig> => configStore.mutate(updater);

	const pathname = url.split("?", 1)[0];

	if (method === "GET" && pathname === "/api/plugins") {
		const overview = await buildPluginsOverview(configStore.get());
		json(res, 200, overview);
		return true;
	}

	if (method === "POST" && pathname === "/api/plugins/office-engine/check") {
		const body = (await readBody(req).catch(() => ({}))) as Record<string, unknown>;
		const candidatePath = typeof body.path === "string" ? body.path.trim() : undefined;
		if (candidatePath && paths.workspaceDir && await resolveContainedPathAsync(paths.workspaceDir, candidatePath)) {
			json(res, 400, { error: "Office engine path must not point inside the workspace directory" });
			return true;
		}
		const inspection = await inspectOfficeEngine(candidatePath);
		json(res, 200, { inspection });
		return true;
	}

	if (method === "POST" && pathname === "/api/plugins/office-engine/install") {
		const progress = startLibreOfficeInstall(paths.dataDir);
		json(res, 200, { progress });
		return true;
	}

	if (method === "POST" && pathname === "/api/plugins/office-engine/install/cancel") {
		const cancelled = cancelLibreOfficeInstall();
		json(res, 200, { cancelled, progress: getLibreOfficeInstallProgress() });
		return true;
	}

	if (method === "DELETE" && pathname === "/api/plugins/office-engine/managed") {
		await uninstallManagedLibreOffice(paths.dataDir);
		const overview = await buildPluginsOverview(configStore.get());
		json(res, 200, { overview });
		return true;
	}

	if (method === "GET" && pathname === "/api/plugins/office-engine/install/stream") {
		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
		});

		let closed = false;
		let unsubscribe: (() => void) | null = null;
		const cleanup = () => {
			if (closed) return;
			closed = true;
			clearInterval(heartbeat);
			unsubscribe?.();
			unsubscribe = null;
		};
		const safeWrite = (chunk: string): boolean => {
			if (closed || res.writableEnded || res.destroyed) return false;
			try {
				res.write(chunk);
				return true;
			} catch {
				cleanup();
				return false;
			}
		};
		const heartbeat = setInterval(() => {
			safeWrite(": ping\n\n");
		}, 20_000);

		res.on("close", cleanup);
		res.on("error", cleanup);

		const sendEvent = (event: string, data: unknown) => {
			safeWrite(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
		};

		const handleProgress = (progress: LibreOfficeInstallProgress) => {
			sendEvent("progress", progress);
			if (progress.stage === "done" || progress.stage === "cancelled" || progress.stage === "error") {
				void buildPluginsOverview(configStore.get())
					.then((overview) => {
						sendEvent("complete", { progress, overview });
					})
					.catch(() => {
						sendEvent("complete", { progress });
					})
					.finally(() => {
						cleanup();
						if (!res.writableEnded && !res.destroyed) {
							try { res.end(); } catch { /* stream already closed */ }
						}
					});
			}
		};

		unsubscribe = subscribeLibreOfficeInstall(handleProgress);
		// Emit initial snapshot immediately so reconnecting clients sync right away.
		handleProgress(getLibreOfficeInstallProgress());
		return true;
	}

	const pluginMatch = matchRoute("PUT", method, url, "/api/plugins/:id");
	if (pluginMatch) {
		const id = pluginMatch.id;
		if (!isPluginId(id)) {
			json(res, 404, { error: "Unknown plugin" });
			return true;
		}
		const body = (await readBody(req)) as Record<string, unknown>;
		const hasEnabled = body.enabled !== undefined;
		if (hasEnabled && typeof body.enabled !== "boolean") {
			json(res, 400, { error: "enabled must be a boolean" });
			return true;
		}

		let officePathUpdate: { kind: "clear" } | { kind: "set"; path: string } | null = null;
		if (id === "office-engine" && "path" in body) {
			if (body.path === null || body.path === "") {
				officePathUpdate = { kind: "clear" };
			} else if (typeof body.path === "string") {
				const trimmed = body.path.trim();
				if (paths.workspaceDir && await resolveContainedPathAsync(paths.workspaceDir, trimmed)) {
					json(res, 400, { error: "Office engine path must not point inside the workspace directory" });
					return true;
				}
				const inspection = await inspectOfficeEngine(trimmed);
				if (inspection.status !== "available") {
					json(res, 400, {
						error: inspection.reason === "version_26_8_0_regression"
							? "LibreOffice 26.8.0 has a known CJK layout regression; please install 26.8.1 or newer"
							: "Executable soffice binary not found or failed version check at the specified path",
						inspection,
					});
					return true;
				}
				officePathUpdate = { kind: "set", path: trimmed };
			} else {
				json(res, 400, { error: "path must be a string or null" });
				return true;
			}
		}

		const configChanged = hasEnabled || officePathUpdate !== null;
		let latestConfig = configStore.get();
		if (configChanged) {
			// Apply plugin mutations onto the freshest config *after* async validation
			// (e.g. inspectOfficeEngine) so concurrent settings edits are never overwritten.
			latestConfig = await applyConfigUpdate((current) => {
				const nextPlugins = { ...current.plugins };
				switch (id) {
					case "office-engine": {
						const officeEngine = { ...nextPlugins.officeEngine };
						if (hasEnabled) officeEngine.enabled = body.enabled as boolean;
						if (officePathUpdate?.kind === "clear") delete officeEngine.path;
						else if (officePathUpdate?.kind === "set") officeEngine.path = officePathUpdate.path;
						nextPlugins.officeEngine = officeEngine;
						break;
					}
					case "word-editor":
						if (hasEnabled) nextPlugins.wordEditor = { ...nextPlugins.wordEditor, enabled: body.enabled as boolean };
						break;
					case "xlsx-editor":
						if (hasEnabled) nextPlugins.xlsxEditor = { ...nextPlugins.xlsxEditor, enabled: body.enabled as boolean };
						break;
					case "pptx-editor":
						if (hasEnabled) nextPlugins.pptxEditor = { ...nextPlugins.pptxEditor, enabled: body.enabled as boolean };
						break;
					case "computer-use":
						if (hasEnabled) nextPlugins.computerUse = { ...nextPlugins.computerUse, enabled: body.enabled as boolean };
						break;
					case "codemode":
						if (hasEnabled) nextPlugins.codemode = { ...nextPlugins.codemode, enabled: body.enabled as boolean };
						break;
				}
				return { ...current, plugins: nextPlugins };
			});
			if (officePathUpdate?.kind === "clear") setConfiguredLibreOfficePath(null);
			else if (officePathUpdate?.kind === "set") setConfiguredLibreOfficePath(officePathUpdate.path);
		}

		const overview = await buildPluginsOverview(latestConfig);
		const updated = overview.plugins.find((p) => p.id === id);
		json(res, 200, { plugin: updated, overview });
		return true;
	}

	return false;
}
