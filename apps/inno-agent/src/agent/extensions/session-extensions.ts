import { extname } from "node:path";
import { fileURLToPath } from "node:url";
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
import { wrapSandboxExtension } from "./sandbox-bash-adapter.js";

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

	const smartCompact = await loadSmartCompactExtension(config, { managedByHost: Boolean(params.deps?.workerHost) });
	if (smartCompact) extensionFactories.push(smartCompact);

	if (!params.disableLocalMcp) {
		extensionFactories.push(createMcpStatusExtension());
		const mcpAdapter = await loadMcpAdapterExtension(config, params.paths);
		if (mcpAdapter) extensionFactories.push(mcpAdapter);
	}

	const codemodeEnabled = isCodemodeEnabled(config);
	// Always enable progressive tool_search so deferred domain tools (office,
	// scheduler, skill generator, practice lab, OCR, channels, computer use,
	// literature, and MCP) stay out of upfront context until discovered on demand.
	const progressiveSearchEnabled = true;
	extensionFactories.push(createToolSearchExtension());
	if (codemodeEnabled) {
		const codemodeReadOnly = isCodemodeReadOnly(config);
		extensionFactories.push(createCodemodeExtension({ models: !codemodeReadOnly }));
		extensionFactories.push(
			createCodemodeReadOnlyGuardExtension(() => isCodemodeReadOnly(params.configHolder.current)),
		);
	}

	if (params.sandbox) {
		const ext = extname(fileURLToPath(import.meta.url));
		const sandboxAdapterPath = fileURLToPath(new URL(`./sandbox-bash-adapter${ext}`, import.meta.url));
		let sandboxExtension: ExtensionFactory;
		try {
			const loaded = await importTsPlugin<unknown>("pi-sandbox", {
				default: true,
				alias: {
					"@earendil-works/pi-coding-agent": sandboxAdapterPath,
					"@mariozechner/pi-coding-agent": sandboxAdapterPath,
					"@mariozechner/pi-tui": "@earendil-works/pi-tui",
				},
			});
			if (typeof loaded !== "function") {
				throw new Error("pi-sandbox default export is not an ExtensionFactory");
			}
			sandboxExtension = loaded as ExtensionFactory;
		} catch (err) {
			logger.error({ err }, "[inno-server] Required pi-sandbox extension failed to load; refusing to run unconfined");
			throw new Error(
				`Required pi-sandbox extension failed to load (fail-closed): ${err instanceof Error ? err.message : String(err)}`,
				{ cause: err },
			);
		}
		extensionFactories.push(wrapSandboxExtension(sandboxExtension));
		logger.info("[inno-server] Sandbox extension loaded with bash env scrubbing and timeout guard");
	}

	return { extensionFactories, codemodeEnabled, progressiveSearchEnabled };
}
