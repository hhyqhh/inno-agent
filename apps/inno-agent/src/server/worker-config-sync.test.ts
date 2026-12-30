import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";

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
});
