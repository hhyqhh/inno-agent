import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	getManagedMcpConfigPath,
	getMcpStatusSnapshot,
	isMcpAdapterLoaded,
	MCP_STATUS_EVENT,
	setMcpAdapterLoaded,
	setMcpStatusSnapshot,
	type McpStatusSnapshot,
} from "../agent/mcp-extension.js";
import type { InnoConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import { deleteManagedServer, setManagedServerDisabled, upsertManagedServer } from "./mcp-config-store.js";
import { PiMcpAdapterHub } from "./mcp-hub.js";

describe("PiMcpAdapterHub (Master shared MCP hub)", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		setMcpStatusSnapshot(null);
		setMcpAdapterLoaded(false);
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function createTestPaths() {
		const root = await mkdtemp(join(tmpdir(), "inno-mcp-hub-"));
		tempDirs.push(root);
		const paths = resolveRuntimePaths({
			home: root,
			configDir: join(root, "config"),
			dataDir: join(root, "data"),
			skillsDir: join(root, "skills"),
			workspaceDir: join(root, "workspace"),
		});
		await mkdir(paths.configDir, { recursive: true });
		await mkdir(paths.workspaceDir, { recursive: true });
		return paths;
	}

	it("rejects inherited names and validates the authority of templated URLs", async () => {
		const paths = await createTestPaths();
		expect(await deleteManagedServer(paths, "toString")).toBe(false);
		expect(await setManagedServerDisabled(paths, "constructor", false)).toBe(false);
		await expect(upsertManagedServer(paths, "valueOf", { command: "example" })).rejects.toThrow();
		await expect(upsertManagedServer(paths, "bad", { url: "https://$env:HOST/service" })).rejects.toThrow();
		await expect(upsertManagedServer(paths, "safe", { url: "https://example.org/service?key=$env:KEY" })).resolves.toBeDefined();
	});

	it("ignores a retired adapter's late status and interrupts startup on shutdown", async () => {
		const paths = await createTestPaths();
		const hosts: ExtensionAPI[] = [];
		let entered!: () => void;
		const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
		let unblock!: () => void;
		const unblockPromise = new Promise<void>((resolve) => { unblock = resolve; });
		const hub = new PiMcpAdapterHub({
			paths, getConfig: () => ({ providers: {}, defaultModel: "", defaultProvider: "", mcp: { enabled: true } }),
			adapterFactoryLoader: async () => (pi) => {
				hosts.push(pi);
				pi.on("session_start", async () => {
					if (hosts.length === 2) {
						entered();
						await unblockPromise;
					}
				});
			},
		});
		await hub.start();
		const reload = hub.reload();
		await enteredPromise;
		hosts[0].events.emit(MCP_STATUS_EVENT, { servers: [] });
		try {
			expect(hub.getStatusSnapshot()).toBeNull();
			const shutdown = hub.shutdown();
			await vi.waitFor(() => expect(isMcpAdapterLoaded()).toBe(false));
			await Promise.race([shutdown, new Promise((_, reject) => setTimeout(() => reject(new Error("shutdown blocked")), 250))]);
		} finally {
			unblock();
			await reload;
			await hub.shutdown();
		}
	});

	it("hosts an adapter, routes executeTool with AbortSignal, mirrors MCP_STATUS_EVENT, detects reload diffs, and shuts down cleanly", async () => {
		const paths = await createTestPaths();
		let config: InnoConfig = {
			defaultProvider: "test",
			defaultModel: "test-model",
			providers: {},
			mcp: { enabled: true },
		};
		let version = 1;
		const shutdownSpy = vi.fn();
		const observedSignals: AbortSignal[] = [];

		const adapterFactoryLoader = async (): Promise<ExtensionFactory> => {
			const currentVersion = version;
			return (pi: ExtensionAPI) => {
				pi.on("session_start", async () => {
					(pi.registerTool as (tool: unknown) => void)({
						name: "mcp",
						label: "MCP",
						description: `MCP gateway v${currentVersion}`,
						parameters: { type: "object", properties: { tool: { type: "string" } } },
						async execute(_id: string, params: Record<string, unknown>, signal?: AbortSignal) {
							if (signal) observedSignals.push(signal);
							if (params.waitForAbort) {
								await new Promise<void>((resolve) => {
									if (signal?.aborted) {
										resolve();
										return;
									}
									signal?.addEventListener("abort", () => resolve(), { once: true });
								});
								return { content: [{ type: "text", text: "aborted" }], details: { aborted: true } };
							}
							return {
								content: [{ type: "text", text: `ok:v${currentVersion}:${String(params.tool ?? "")}` }],
								details: { version: currentVersion },
							};
						},
					});
					// Hidden tools must not leak into active remote tool descriptors.
					(pi.registerTool as (tool: unknown) => void)({
						name: "mcp_hidden_deferred",
						description: "hidden",
						exposure: "hidden",
						parameters: {},
						async execute() {
							return { content: [{ type: "text", text: "hidden" }], details: {} };
						},
					});
					const snapshot: McpStatusSnapshot = {
						version: 1,
						servers: [{ name: "docs", status: "connected", toolCount: 3, disabled: false }],
						totalTools: 3,
						totalResources: 0,
						connectedCount: 1,
						disabledCount: 0,
					};
					pi.events.emit(MCP_STATUS_EVENT, snapshot);
				});
				pi.on("session_shutdown", async () => {
					shutdownSpy(currentVersion);
				});
			};
		};

		const hub = new PiMcpAdapterHub({
			getConfig: () => config,
			paths,
			adapterFactoryLoader,
		});

		await hub.start();
		expect(isMcpAdapterLoaded()).toBe(true);
		expect(hub.getRemoteToolDescriptors()).toEqual([
			{
				name: "mcp",
				label: "MCP",
				description: "MCP gateway v1",
				parameters: { type: "object", properties: { tool: { type: "string" } } },
			},
		]);
		expect(getMcpStatusSnapshot()?.connectedCount).toBe(1);
		expect(hub.getDiagnostics()).toEqual({
			enabled: true,
			started: true,
			toolCount: 1,
			connectedServers: 1,
			totalServers: 1,
			disabledServers: 0,
		});

		const result = await hub.executeTool("mcp", { tool: "search_docs" });
		expect(result.content[0]?.text).toBe("ok:v1:search_docs");

		// Caller AbortSignal cancellation propagates through to the adapter tool execute().
		const callerAbort = new AbortController();
		const pendingAbortCall = hub.executeTool("mcp", { waitForAbort: true }, callerAbort.signal);
		callerAbort.abort("turn_cancelled");
		const abortedResult = await pendingAbortCall;
		expect(abortedResult.content[0]?.text).toBe("aborted");
		expect(observedSignals.at(-1)?.aborted).toBe(true);

		// Reload with unchanged tool surface reports false.
		expect(await hub.reload()).toBe(false);
		expect(shutdownSpy).toHaveBeenCalledWith(1);

		// Reload with changed tool description reports true so WorkerPool marks workers stale.
		version = 2;
		expect(await hub.reload()).toBe(true);
		expect(hub.getRemoteToolDescriptors()[0]?.description).toBe("MCP gateway v2");

		// Disabling MCP clears global status and shuts down cleanly.
		config = { ...config, mcp: { enabled: false } };
		expect(await hub.reload()).toBe(true);
		expect(hub.getRemoteToolDescriptors()).toEqual([]);
		expect(isMcpAdapterLoaded()).toBe(false);
		expect(getMcpStatusSnapshot()).toBeNull();
	});

	it("boots and shuts down the real pinned pi-mcp-adapter extension under the headless host shim", async () => {
		const paths = await createTestPaths();
		await writeFile(getManagedMcpConfigPath(paths), JSON.stringify({ mcpServers: {} }, null, 2), "utf-8");

		const config: InnoConfig = {
			defaultProvider: "test",
			defaultModel: "test-model",
			providers: {},
			mcp: { enabled: true },
		};
		const hub = new PiMcpAdapterHub({
			getConfig: () => config,
			paths,
			publishGlobalStatus: false,
		});

		await hub.start();
		try {
			expect(hub.getDiagnostics().started).toBe(true);
			// The real pi-mcp-adapter always registers its unified `mcp` gateway tool.
			expect(hub.getRemoteToolDescriptors().some((tool) => tool.name === "mcp")).toBe(true);
		} finally {
			await hub.shutdown();
		}
		expect(hub.getDiagnostics().started).toBe(false);
	});

	it("bounds hung session_shutdown handlers below the desktop exit deadline", async () => {
		const paths = await createTestPaths();
		const config: InnoConfig = {
			defaultProvider: "test",
			defaultModel: "test-model",
			providers: {},
			mcp: { enabled: true },
		};
		const hub = new PiMcpAdapterHub({
			getConfig: () => config,
			paths,
			publishGlobalStatus: false,
			adapterFactoryLoader: async () => (pi: ExtensionAPI) => {
				pi.on("session_shutdown", () => new Promise<void>(() => {}));
			},
		});

		await hub.start();
		const startedAt = Date.now();
		await hub.shutdown();
		const elapsedMs = Date.now() - startedAt;
		expect(elapsedMs).toBeGreaterThanOrEqual(1_300);
		expect(elapsedMs).toBeLessThan(2_200);
		expect(hub.getDiagnostics().started).toBe(false);
	});

	it("preserves progressive deferred and codemode exposures in remote descriptors without activating them upfront", async () => {
		const paths = await createTestPaths();
		const config: InnoConfig = {
			defaultProvider: "test",
			defaultModel: "test-model",
			providers: {},
			mcp: { enabled: true },
		};
		const hub = new PiMcpAdapterHub({
			getConfig: () => config,
			paths,
			publishGlobalStatus: false,
			adapterFactoryLoader: async () => (pi: ExtensionAPI) => {
				pi.on("session_start", () => {
					const register = pi.registerTool as (tool: unknown) => void;
					register({
						name: "mcp",
						label: "MCP Gateway",
						description: "Unified MCP gateway",
						exposure: "direct",
						parameters: { type: "object", properties: {} },
						async execute() {
							return { content: [{ type: "text", text: "gateway" }], details: {} };
						},
					});
					register({
						name: "mcp__github__create_issue",
						label: "Create Issue",
						description: "Create a GitHub issue",
						exposure: "deferred",
						namespace: { name: "github", description: "GitHub MCP server" },
						parameters: { type: "object", properties: { title: { type: "string" } } },
						async execute(_id: string, params: Record<string, unknown>) {
							return { content: [{ type: "text", text: `issue:${String(params.title ?? "")}` }], details: {} };
						},
					});
					register({
						name: "mcp__github__hidden_debug",
						description: "Hidden",
						exposure: "hidden",
						parameters: {},
						async execute() {
							return { content: [{ type: "text", text: "never" }], details: {} };
						},
					});
				});
			},
		});

		await hub.start();
		try {
			const descriptors = hub.getRemoteToolDescriptors();
			expect(descriptors).toEqual([
				{
					name: "mcp",
					label: "MCP Gateway",
					description: "Unified MCP gateway",
					parameters: { type: "object", properties: {} },
				},
				{
					name: "mcp__github__create_issue",
					label: "Create Issue",
					description: "Create a GitHub issue",
					exposure: "deferred",
					namespace: { name: "github", description: "GitHub MCP server" },
					parameters: { type: "object", properties: { title: { type: "string" } } },
				},
			]);
			const res = await hub.executeTool("mcp__github__create_issue", { title: "bug" });
			expect(res.content[0]?.text).toBe("issue:bug");
		} finally {
			await hub.shutdown();
		}
	});
});
