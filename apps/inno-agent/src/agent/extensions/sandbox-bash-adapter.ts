/**
 * Adapter module aliased as `@earendil-works/pi-coding-agent` when loading
 * `pi-sandbox` via `jiti`.
 *
 * `pi-sandbox` registers its own `bash` tool (last-wins) and invokes
 * `createBashToolDefinition(ctx.cwd, { operations, commandPrefix, shellPath })`
 * without passing a `spawnHook`. Re-exporting PI through this shim ensures
 * every sandboxed `bash` execution still passes through Inno's two-layer
 * `createBashEnvSpawnHook({ mode: "scrub" })` without mutating `process.env`
 * or modifying upstream `node_modules`.
 */
import {
	createBashToolDefinition as upstreamCreateBashToolDefinition,
	type BashToolOptions,
	type ExtensionAPI,
	type ExtensionFactory,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { num, opt, str } from "@earendil-works/pi-schema";
import { toolObj } from "../../shared/define-inno-tool.js";
import { createBashEnvSpawnHook } from "../../utils/subprocess-env.js";
import {
	DEFAULT_BASH_TIMEOUT_SECONDS,
	MAX_BASH_TIMEOUT_SECONDS,
	resolveBashTimeoutSeconds,
} from "../inno-extension.js";

export * from "@earendil-works/pi-coding-agent";

const sandboxBashEnvHook = createBashEnvSpawnHook({ mode: "scrub" });

export const createBashToolDefinition: typeof upstreamCreateBashToolDefinition = (
	cwd: string,
	options?: BashToolOptions,
) => {
	const upstreamHook = options?.spawnHook;
	const mergedHook: NonNullable<BashToolOptions["spawnHook"]> = upstreamHook
		? (ctx) => sandboxBashEnvHook(upstreamHook(ctx))
		: sandboxBashEnvHook;
	return upstreamCreateBashToolDefinition(cwd, {
		...options,
		spawnHook: mergedHook,
	});
};

/**
 * Wrap `pi-sandbox`'s `ExtensionFactory` so its last-wins `bash` registration
 * preserves Inno's `description` parameter and 60s default / 600s max timeout
 * enforcement instead of dropping them when `--sandbox` is active.
 */
export function wrapSandboxExtension(sandboxExtension: ExtensionFactory): ExtensionFactory {
	return (pi: ExtensionAPI) => {
		const adaptedPi = new Proxy(pi, {
			get(target, property) {
				if (property === "registerTool") {
					return (tool: ToolDefinition) => {
						if (tool.name !== "bash") {
							target.registerTool(tool);
							return;
						}
						const baseDescription = typeof tool.description === "string"
							? tool.description.replace(/\s*Optionally provide a timeout in seconds\.?\s*$/, "")
							: "Execute a bash command inside the OS sandbox.";
						const wrappedDescription = `${baseDescription} Defaults to a ${DEFAULT_BASH_TIMEOUT_SECONDS}s timeout (max ${MAX_BASH_TIMEOUT_SECONDS}s); pass \`timeout\` explicitly for legitimately long builds, installs, or test suites.`;
						const wrappedParameters = toolObj({
							command: str({ description: "Shell command to execute" }),
							description: opt(str({
								description: "Short human-readable summary of what this command does for the timeline UI. Keep concise.",
							})),
							timeout: opt(num({
								description: `Timeout in seconds (optional; defaults to ${DEFAULT_BASH_TIMEOUT_SECONDS}s, max ${MAX_BASH_TIMEOUT_SECONDS}s).`,
							})),
						});
						target.registerTool({
							...tool,
							description: wrappedDescription,
							parameters: wrappedParameters as unknown as typeof tool.parameters,
							execute: async (id, params, signal, onUpdate, ctx) => {
								const { description: _description, ...execParams } = params as {
									command: string;
									timeout?: number;
									description?: string;
								};
								const { timeoutSeconds, appliedDefault } = resolveBashTimeoutSeconds(execParams.timeout);
								try {
									return await tool.execute(
										id,
										{ ...execParams, timeout: timeoutSeconds } as Parameters<ToolDefinition["execute"]>[1],
										signal,
										onUpdate,
										ctx,
									);
								} catch (err) {
									if (err instanceof Error && /Command timed out after \d/.test(err.message)) {
										const hint = appliedDefault
											? `Tip: Default bash timeout is ${DEFAULT_BASH_TIMEOUT_SECONDS}s. Narrow the command scope or retry with an explicit \`timeout\` (up to ${MAX_BASH_TIMEOUT_SECONDS}s).`
											: `Tip: Narrow the command scope or split the work into smaller steps (max \`timeout\` is ${MAX_BASH_TIMEOUT_SECONDS}s).`;
										throw new Error(`${err.message}\n\n${hint}`);
									}
									throw err;
								}
							},
						});
					};
				}
				const value = Reflect.get(target, property) as unknown;
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		return sandboxExtension(adaptedPi);
	};
}
