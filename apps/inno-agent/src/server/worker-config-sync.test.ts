import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CONTENT_HUB, type InnoConfig } from "../config.js";

const mocks = vi.hoisted(() => ({
	executorSyncConfig: vi.fn(),
	masterSyncConfig: vi.fn(),
}));

vi.mock("../agent/executor.js", () => ({
	getAgentExecutor: () => ({ syncConfig: mocks.executorSyncConfig }),
}));

vi.mock("../agent/pi-runner.js", () => ({
	reloadResources: vi.fn(async () => {}),
	syncConfig: mocks.masterSyncConfig,
}));

import { createWorkerConfigSyncTracker } from "./worker-config-sync.js";

function baseConfig(overrides: Partial<InnoConfig> = {}): InnoConfig {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {
			deepseek: {
				baseUrl: "https://api.deepseek.com/v1",
				apiKey: "secret",
				models: [{ id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 }],
			},
		},
		ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
		...overrides,
	} as InnoConfig;
}

describe("createWorkerConfigSyncTracker", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("retires workers on a mode-only change before another turn can use stale rules", () => {
		const markWorkersStale = vi.fn();
		const tracker = createWorkerConfigSyncTracker({
			getMcpHub: () => null,
			getWorkerPool: () => ({ markWorkersStale }) as never,
		});
		tracker.setPoolExtensionBaseline(baseConfig({ plugins: { permissionSystem: { mode: "auto" } } }), true);
		tracker.onConfigSync(baseConfig({ plugins: { permissionSystem: { mode: "default" } } }));
		expect(markWorkersStale).toHaveBeenCalledOnce();
	});

	it("skips worker syncConfig on UI-only config updates but syncs on thinking level changes", () => {
		const tracker = createWorkerConfigSyncTracker({ getMcpHub: () => null, getWorkerPool: () => null });
		const initial = baseConfig();
		tracker.setPoolExtensionBaseline(initial, true);

		tracker.onConfigSync(baseConfig({
			ui: { theme: "dark", closeBehavior: "ask", mathSingleDollar: false, sidebarState: { collapsedGroups: ["g1"] } },
		}));
		expect(mocks.masterSyncConfig).toHaveBeenCalledTimes(1);
		expect(mocks.executorSyncConfig).not.toHaveBeenCalled();

		const withThinking = baseConfig();
		withThinking.providers.deepseek.models[0].chatThinkingLevel = "xhigh";
		tracker.onConfigSync(withThinking);
		expect(mocks.executorSyncConfig).toHaveBeenCalledTimes(1);
	});

	it("skips worker syncConfig when Master-only github, contentHub, or disabled local mcp fields change", () => {
		const tracker = createWorkerConfigSyncTracker({
			getMcpHub: () => null,
			getWorkerPool: () => ({ disableLocalMcp: true }) as never,
		});
		const initial = baseConfig({
			github: { token: "gh-1" },
			contentHub: { ...DEFAULT_CONTENT_HUB, baseUrl: "https://hub.example/v1" },
			mcp: { enabled: false },
		});
		tracker.setPoolExtensionBaseline(initial, true);

		tracker.onConfigSync(
			baseConfig({
				github: { token: "gh-2" },
				contentHub: { ...DEFAULT_CONTENT_HUB, baseUrl: "https://hub.example/v2" },
				mcp: { enabled: true },
			}),
		);
		expect(mocks.masterSyncConfig).toHaveBeenCalledTimes(1);
		expect(mocks.executorSyncConfig).not.toHaveBeenCalled();

		// When workers run local MCP (disableLocalMcp: false), mcp changes do sync.
		const localMcpTracker = createWorkerConfigSyncTracker({
			getMcpHub: () => null,
			getWorkerPool: () => null,
			disableLocalMcp: false,
		});
		localMcpTracker.setPoolExtensionBaseline(initial, true);
		localMcpTracker.onConfigSync(
			baseConfig({
				github: { token: "gh-2" },
				contentHub: { ...DEFAULT_CONTENT_HUB, baseUrl: "https://hub.example/v2" },
				mcp: { enabled: true },
			}),
		);
		expect(mocks.executorSyncConfig).toHaveBeenCalledTimes(1);
	});
});
