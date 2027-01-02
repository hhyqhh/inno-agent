import { loadRequiredSandboxExtension } from "./sandbox-loader.js";
import {
	createCodemodeExtension,
	createToolSearchExtension,
	type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { ChannelRegistry } from "../../channels/channel.js";
import { isCodemodeEnabled, isCodemodeReadOnly, type InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createCodemodeReadOnlyGuardExtension } from "../codemode-guard.js";
import type { ConfigHolder } from "../config-holder.js";
import { createInnoExtension, type InnoExtensionDeps } from "../inno-extension.js";
import { createMcpStatusExtension, loadMcpAdapterExtension } from "../mcp-extension.js";
import { createObservabilityExtension } from "../observability-extension.js";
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

	if (params.sandbox) extensionFactories.push(await loadRequiredSandboxExtension());

	return { extensionFactories, codemodeEnabled, progressiveSearchEnabled };
}
