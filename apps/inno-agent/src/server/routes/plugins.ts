import { resolve } from "node:path";
import {
	getGenerativeUiCapabilities,
	isCodemodeEnabled,
	isComputerUseEnabled,
	isGenerativeUiEnabled,
	type InnoConfig,
	type ResolvedGenerativeUiCapabilities,
} from "../../config.js";
import { getAgentExecutor, type ExecutionMode } from "../../agent/executor.js";
import { GENERATIVE_UI_TOOL_NAMES } from "../../agent/generative-ui-tools.js";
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
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { honoJson, parseHonoJsonBody, parseHonoValidatedBody, type HttpApp } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import { openSse } from "../sse.js";
import { HttpError } from "../http-helpers.js";

export type PluginCategory = "office" | "agent";
export type PluginActivation = "immediate" | "session-reload" | "restart";
export type PluginRuntimeKind = "local-engine" | "builtin-editor" | "agent-extension";

export type PluginId =
	| "office-engine"
	| "word-editor"
	| "xlsx-editor"
	| "pptx-editor"
	| "computer-use"
	| "codemode"
	| "generative-ui";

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
	/** True when a restart-scoped plugin requires a full process restart (`in-process` mode). */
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
		generativeUiCapabilities?: ResolvedGenerativeUiCapabilities;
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
	getExecutionMode?: () => ExecutionMode;
	workspaceRegistry?: WorkspaceRegistry;
}

async function isForbiddenOfficeEnginePath(
	candidatePath: string,
	paths: RuntimePaths,
	workspaceRegistry?: WorkspaceRegistry,
): Promise<boolean> {
	const roots = new Set<string>();
	if (paths.workspaceDir) roots.add(paths.workspaceDir);
	if (paths.dataDir) roots.add(paths.dataDir);
	if (workspaceRegistry) {
		try {
			for (const ws of await workspaceRegistry.listWorkspacesAsync()) {
				const dir = workspaceRegistry.resolveWorkspaceDir(ws.id);
				if (dir) roots.add(dir);
			}
		} catch {
			// Best-effort workspace root enumeration.
		}
	}
	const resolvedCandidate = resolve(candidatePath);
	for (const root of roots) {
		if (await resolveContainedPathAsync(root, resolvedCandidate)) return true;
	}
	return false;
}

const VALID_PLUGIN_IDS = new Set<PluginId>([
	"office-engine",
	"word-editor",
	"xlsx-editor",
	"pptx-editor",
	"computer-use",
	"codemode",
	"generative-ui",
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

export async function buildPluginsOverview(
	config: InnoConfig,
	options?: { executionMode?: ExecutionMode },
): Promise<PluginsOverviewResponse> {
	const officeInspection = await inspectOfficeEngine();
	if (!runtimeBaseline) {
		runtimeBaseline = resolveRestartScopedStates(config);
	}
	const currentRestartStates = resolveRestartScopedStates(config);
	const executionMode = options?.executionMode ?? getAgentExecutor().mode;
	const usesWorkerPoolReload = executionMode === "worker-pool";
	const extensionActivation: PluginActivation = usesWorkerPoolReload ? "session-reload" : "restart";
	const needsRestart = (id: RestartScopedPluginId): boolean =>
		usesWorkerPoolReload ? false : currentRestartStates[id] !== runtimeBaseline![id];

	const plugins: PluginDescriptor[] = [
		{
			id: "office-engine",
			category: "office",
			runtimeKind: "local-engine",
			enabled: currentRestartStates["office-engine"],
			restartRequired: needsRestart("office-engine"),
			activation: extensionActivation,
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
			restartRequired: needsRestart("computer-use"),
			activation: extensionActivation,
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
				isDesktop: process.env.INNO_DESKTOP === "1",
			},
		},
		{
			id: "codemode",
			category: "agent",
			runtimeKind: "agent-extension",
			enabled: currentRestartStates.codemode,
			restartRequired: needsRestart("codemode"),
			activation: extensionActivation,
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
		{
			id: "generative-ui",
			category: "agent",
			runtimeKind: "agent-extension",
			enabled: isGenerativeUiEnabled(config),
			// Read from config on every turn, so no reload is needed.
			restartRequired: false,
			activation: "immediate",
			tools: [...GENERATIVE_UI_TOOL_NAMES],
			surfaces: ["openui-lang-fence"],
			source: {
				project: "OpenUI (@openuidev/intelligent-ui-library)",
				author: "Thesys",
				website: "https://github.com/thesysdev/openui",
				license: "MIT",
				version: "0.0.8",
			},
			config: {
				generativeUiCapabilities: getGenerativeUiCapabilities(config),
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
export function registerPluginsRoutes(app: HttpApp, ctx: PluginsRouteContext) {
	const { paths, configStore } = ctx;
	const resolveMode = (): ExecutionMode => ctx.getExecutionMode?.() ?? getAgentExecutor().mode;
	const applyConfigUpdate = (
		updater: (current: InnoConfig) => InnoConfig | void,
	): Promise<InnoConfig> => configStore.mutate(updater);

	app.get("/api/plugins", async (c) => {
		return honoJson(c, 200, await buildPluginsOverview(configStore.get(), { executionMode: resolveMode() }));
	});

	app.post("/api/plugins/office-engine/check", async (c) => {
		const body = (await parseHonoJsonBody(c).catch((err) => {
			if (err instanceof HttpError && err.statusCode === 400) return {};
			throw err;
		})) as Record<string, unknown>;
		const candidatePath = typeof body.path === "string" ? body.path.trim() : undefined;
		if (candidatePath && await isForbiddenOfficeEnginePath(candidatePath, paths, ctx.workspaceRegistry)) {
			return honoJson(c, 400, { error: "Office engine path must not point inside workspace or data directories" });
		}
		return honoJson(c, 200, { inspection: await inspectOfficeEngine(candidatePath) });
	});

	app.post("/api/plugins/office-engine/install", (c) => {
		return honoJson(c, 200, { progress: startLibreOfficeInstall(paths.dataDir) });
	});

	app.post("/api/plugins/office-engine/install/cancel", (c) => {
		const cancelled = cancelLibreOfficeInstall();
		return honoJson(c, 200, { cancelled, progress: getLibreOfficeInstallProgress() });
	});

	app.get("/api/plugins/office-engine/install/stream", (c) => {
		const stream = openSse(c, "install");
		if (stream.closed) return stream.response;

		let completing = false;
		const complete = async (progress: LibreOfficeInstallProgress) => {
			let overview: PluginsOverviewResponse | undefined;
			try {
				overview = await buildPluginsOverview(configStore.get(), { executionMode: resolveMode() });
			} catch {
				// The installer result remains useful even if engine inspection fails.
			}
			if (stream.closed) return;
			stream.send({ progress, overview }, "complete");
			stream.finish();
		};
		const handleProgress = (progress: LibreOfficeInstallProgress) => {
			if (completing || !stream.send(progress, "progress")) return;
			if (progress.stage === "done" || progress.stage === "cancelled" || progress.stage === "error") {
				completing = true;
				void complete(progress);
			}
		};

		stream.onClose(subscribeLibreOfficeInstall(handleProgress));
		// Reconnecting clients need the current snapshot before the next update.
		handleProgress(getLibreOfficeInstallProgress());
		return stream.response;
	});

	app.delete("/api/plugins/office-engine/managed", async (c) => {
		await uninstallManagedLibreOffice(paths.dataDir);
		return honoJson(c, 200, {
			overview: await buildPluginsOverview(configStore.get(), { executionMode: resolveMode() }),
		});
	});

	app.put("/api/plugins/:id", async (c) => {
		const id = c.req.param("id");
		if (!isPluginId(id)) return honoJson(c, 404, { error: "Unknown plugin" });
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const hasEnabled = body.enabled !== undefined;
		if (hasEnabled && typeof body.enabled !== "boolean") {
			return honoJson(c, 400, { error: "enabled must be a boolean" });
		}

		let officePathUpdate: { kind: "clear" } | { kind: "set"; path: string } | null = null;
		if (id === "office-engine" && "path" in body) {
			if (body.path === null || body.path === "") {
				officePathUpdate = { kind: "clear" };
			} else if (typeof body.path === "string") {
				const trimmed = body.path.trim();
				if (await isForbiddenOfficeEnginePath(trimmed, paths, ctx.workspaceRegistry)) {
					return honoJson(c, 400, { error: "Office engine path must not point inside workspace or data directories" });
				}
				const inspection = await inspectOfficeEngine(trimmed);
				if (inspection.status !== "available") {
					return honoJson(c, 400, {
						error: inspection.reason === "version_26_8_0_regression"
							? "LibreOffice 26.8.0 has a known CJK layout regression; please install 26.8.1 or newer"
							: "Executable soffice binary not found or failed version check at the specified path",
						inspection,
					});
				}
				officePathUpdate = { kind: "set", path: trimmed };
			} else {
				return honoJson(c, 400, { error: "path must be a string or null" });
			}
		}

		let generativeUiCapabilitiesUpdate: Partial<ResolvedGenerativeUiCapabilities> | null = null;
		if (id === "generative-ui" && body.capabilities !== undefined) {
			if (!body.capabilities || typeof body.capabilities !== "object" || Array.isArray(body.capabilities)) {
				return honoJson(c, 400, { error: "capabilities must be an object" });
			}
			const parsedCaps: Partial<ResolvedGenerativeUiCapabilities> = {};
			for (const [key, value] of Object.entries(body.capabilities as Record<string, unknown>)) {
				if (key !== "htmlView" && key !== "externalMedia" && key !== "forms") {
					return honoJson(c, 400, { error: `Unknown generative-ui capability: ${key}` });
				}
				if (typeof value !== "boolean") {
					return honoJson(c, 400, { error: `capabilities.${key} must be a boolean` });
				}
				parsedCaps[key] = value;
			}
			generativeUiCapabilitiesUpdate = parsedCaps;
		}

		const configChanged = hasEnabled || officePathUpdate !== null || generativeUiCapabilitiesUpdate !== null;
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
					case "generative-ui": {
						const prevGenUi = nextPlugins.generativeUi;
						const nextGenUi = {
							...prevGenUi,
							...(hasEnabled ? { enabled: body.enabled as boolean } : {}),
							...(generativeUiCapabilitiesUpdate
								? { capabilities: { ...prevGenUi?.capabilities, ...generativeUiCapabilitiesUpdate } }
								: {}),
						};
						nextPlugins.generativeUi = nextGenUi;
						break;
					}
					}
				return { ...current, plugins: nextPlugins };
			});
			if (officePathUpdate?.kind === "clear") setConfiguredLibreOfficePath(null);
			else if (officePathUpdate?.kind === "set") setConfiguredLibreOfficePath(officePathUpdate.path);
		}

		const overview = await buildPluginsOverview(latestConfig, { executionMode: resolveMode() });
		const updated = overview.plugins.find((p) => p.id === id);
		return honoJson(c, 200, { plugin: updated, overview });
	});
}
