import {
	createCodemodeExtension,
	createToolSearchExtension,
	type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { ChannelRegistry } from "../../channels/channel.js";
import { isCodemodeEnabled, isCodemodeReadOnly, type InnoConfig } from "../../config.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import { createCodemodeReadOnlyGuardExtension } from "../codemode-guard.js";
import type { ConfigHolder } from "../config-holder.js";
import { createInnoExtension, type InnoExtensionDeps } from "../inno-extension.js";
import { createMcpStatusExtension, loadMcpAdapterExtension } from "../mcp-extension.js";
import { createObservabilityExtension } from "../observability-extension.js";
import { importTsPlugin } from "../plugin-loader.js";
import { loadSmartCompactExtension } from "../smart-compact-extension.js";

export async function assembleSessionExtensionFactories(params: {
	configHolder: ConfigHolder;
	paths: RuntimePaths;
	channelRegistry?: ChannelRegistry;
	deps?: InnoExtensionDeps;
	disableLocalMcp?: boolean;
	sandbox?: boolean;
}): Promise<{
	extensionFactories: ExtensionFactory[];
	codemodeEnabled: boolean;
	progressiveSearchEnabled: boolean;
}> {
	const config: InnoConfig = params.configHolder.current;
	const innoExtension = createInnoExtension(
		params.configHolder,
		params.paths,
		params.channelRegistry,
		params.deps,
	);
	const extensionFactories: ExtensionFactory[] = [
		createObservabilityExtension(),
		innoExtension,
	];

	const smartCompact = await loadSmartCompactExtension(config);
	if (smartCompact) extensionFactories.push(smartCompact);

	if (!params.disableLocalMcp) {
		extensionFactories.push(createMcpStatusExtension());
		const mcpAdapter = await loadMcpAdapterExtension(config, params.paths);
		if (mcpAdapter) extensionFactories.push(mcpAdapter);
	}

	const codemodeEnabled = isCodemodeEnabled(config);
	const progressiveSearchEnabled = config.mcp?.enabled === true || codemodeEnabled;
	if (progressiveSearchEnabled) {
		extensionFactories.push(createToolSearchExtension());
	}
	if (codemodeEnabled) {
		extensionFactories.push(createCodemodeExtension());
		extensionFactories.push(
			createCodemodeReadOnlyGuardExtension(() => isCodemodeReadOnly(params.configHolder.current)),
		);
	}

	if (params.sandbox) {
		try {
			const sandboxExtension = await importTsPlugin<ExtensionFactory>("pi-sandbox", {
				default: true,
				alias: {
					"@mariozechner/pi-coding-agent": "@earendil-works/pi-coding-agent",
					"@mariozechner/pi-tui": "@earendil-works/pi-tui",
				},
			});
			if (typeof sandboxExtension === "function") {
				extensionFactories.push(sandboxExtension);
				logger.info("[inno-server] Sandbox extension loaded");
			}
		} catch (err) {
			logger.warn({ err }, "[inno-server] Failed to load pi-sandbox (TS-source package loaded via jiti; check that the pinned version in package.json was not changed)");
		}
	}

	return { extensionFactories, codemodeEnabled, progressiveSearchEnabled };
}
