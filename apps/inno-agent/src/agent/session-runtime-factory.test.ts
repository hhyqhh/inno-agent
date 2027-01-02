import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	createServices: vi.fn(),
	createFromServices: vi.fn(),
	createRuntime: vi.fn(),
	assembleExtensions: vi.fn(),
	applyTimeout: vi.fn(),
	syncProgressive: vi.fn(),
	settingsCreate: vi.fn(),
	settingsInMemory: vi.fn(),
	modelReset: vi.fn(),
	modelSync: vi.fn(),
	bindExtensions: vi.fn(),
	setThinkingLevel: vi.fn(),
	setActiveToolsByName: vi.fn(),
	setRebindSession: vi.fn(),
	runtimeNewSession: vi.fn(),
	waitForIdle: vi.fn(),
	reload: vi.fn(),
	beforeBind: vi.fn(),
	loggerError: vi.fn(),
}));

vi.mock("@earendil-works/pi-coding-agent", () => {
	class FakeModelRegistry {
		find = vi.fn(() => ({ id: "default-model" }));
		refresh = vi.fn(async () => undefined);
		constructor(readonly source: unknown) {}
	}
	return {
		createAgentSessionFromServices: mocks.createFromServices,
		createAgentSessionRuntime: mocks.createRuntime,
		createAgentSessionServices: mocks.createServices,
		ModelRegistry: FakeModelRegistry,
		SessionManager: { create: vi.fn(() => ({ sessionManager: true })) },
		SettingsManager: { create: mocks.settingsCreate, inMemory: mocks.settingsInMemory },
	};
});
vi.mock("./extensions/session-extensions.js", () => ({ assembleSessionExtensionFactories: mocks.assembleExtensions }));
vi.mock("./pi-settings-sync.js", () => ({
	applyDefaultProviderTimeoutAsync: mocks.applyTimeout,
	syncProgressiveDefaultToolsAsync: mocks.syncProgressive,
}));
vi.mock("./model-runtime-provider.js", () => ({ ModelRuntimeProvider: class {} }));
vi.mock("../logger.js", () => ({ logger: { error: mocks.loggerError } }));
vi.mock("../shared/thinking-settings.js", () => ({ resolveChatThinkingLevel: vi.fn(() => "high") }));

import { createSessionRuntime } from "./session-runtime-factory.js";

function makeSession(activeTools = ["read"]) {
	return {
		model: { id: "model" },
		agent: { waitForIdle: mocks.waitForIdle },
		bindExtensions: mocks.bindExtensions,
		setThinkingLevel: mocks.setThinkingLevel,
		getActiveToolNames: vi.fn(() => activeTools),
		setActiveToolsByName: mocks.setActiveToolsByName,
		reload: mocks.reload,
	};
}

describe("createSessionRuntime", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.assembleExtensions.mockResolvedValue({ extensionFactories: ["factory"], codemodeEnabled: true, progressiveSearchEnabled: false });
		mocks.createServices.mockResolvedValue({ diagnostics: ["diagnostic"], modelRuntime: {} });
		mocks.createFromServices.mockResolvedValue({ session: makeSession() });
		mocks.createRuntime.mockImplementation(async (createRuntime: (input: unknown) => Promise<unknown>) => {
			await createRuntime({ cwd: "/workspace", agentDir: "/agent", sessionManager: {} });
			const session = makeSession();
			return { session, newSession: mocks.runtimeNewSession, setRebindSession: mocks.setRebindSession };
		});
		mocks.settingsCreate.mockReturnValue({ settings: true });
	});

	it("creates, binds, and rebinds the runtime while preserving injected dependencies", async () => {
		const modelProvider = {
			reset: mocks.modelReset,
			syncProvidersInto: mocks.modelSync,
		} as never;
		const config = { defaultProvider: "default", defaultModel: "model" } as never;
		const result = await createSessionRuntime({
			paths: { sessionDir: "/sessions", skillsDir: "/skills" } as never,
			cwd: "/workspace",
			agentDir: "/agent",
			configHolder: { current: config },
			modelProvider,
			switchToSession: vi.fn(async () => undefined),
			beforeBind: mocks.beforeBind,
		});

		expect(mocks.assembleExtensions).toHaveBeenCalledWith(expect.objectContaining({ configHolder: expect.any(Object), paths: expect.any(Object) }));
		expect(mocks.applyTimeout).toHaveBeenCalledWith("/agent", 600_000);
		expect(mocks.syncProgressive).toHaveBeenCalledWith("/agent", { codemode: true, toolSearch: false });
		expect(mocks.modelReset).toHaveBeenCalledOnce();
		expect(mocks.modelSync).toHaveBeenCalledOnce();
		expect(mocks.beforeBind).toHaveBeenCalledOnce();
		expect(mocks.setThinkingLevel).toHaveBeenCalledWith("high");
		expect(mocks.bindExtensions).toHaveBeenCalledOnce();
		expect(mocks.setActiveToolsByName).toHaveBeenCalledWith(["read", "ls", "find", "grep"]);
		expect(result.session).toBeDefined();
		expect(mocks.setRebindSession).toHaveBeenCalledOnce();

		const rebind = mocks.setRebindSession.mock.calls[0][0] as (session: unknown) => Promise<void>;
		await rebind(makeSession(["read", "ls", "find", "grep"]));
		expect(mocks.bindExtensions).toHaveBeenCalledTimes(2);
	});

	it("keeps Worker model and thinking changes in an isolated SDK settings snapshot", async () => {
		const snapshot = { theme: "dark", defaultTools: ["+tool_search"] };
		mocks.settingsCreate.mockReturnValue({ getSettings: () => snapshot });
		mocks.settingsInMemory.mockReturnValue({ isolated: true });
		await createSessionRuntime({
			paths: { sessionDir: "/sessions", skillsDir: "/skills" } as never,
			cwd: "/workspace",
			agentDir: "/agent",
			configHolder: { current: { defaultProvider: "default", defaultModel: "model" } as never },
			modelProvider: { reset: mocks.modelReset, syncProvidersInto: mocks.modelSync } as never,
			extensionDeps: { workerHost: {} as never },
			switchToSession: vi.fn(async () => undefined),
		});
		expect(mocks.applyTimeout).not.toHaveBeenCalled();
		expect(mocks.syncProgressive).not.toHaveBeenCalled();
		expect(mocks.settingsInMemory).toHaveBeenCalledWith(snapshot);
		expect(mocks.createServices).toHaveBeenCalledWith(expect.objectContaining({ settingsManager: { isolated: true } }));
	});

	it("keeps the existing extension command actions wired to the owning runtime", async () => {
		const modelProvider = {
			reset: mocks.modelReset,
			syncProvidersInto: mocks.modelSync,
		} as never;
		const config = { defaultProvider: "default", defaultModel: "model" } as never;
		const switchToSession = vi.fn(async () => undefined);

		await createSessionRuntime({
			paths: { sessionDir: "/sessions", skillsDir: "/skills" } as never,
			cwd: "/workspace",
			agentDir: "/agent",
			configHolder: { current: config },
			modelProvider,
			switchToSession,
		});

		const actions = mocks.bindExtensions.mock.calls[0][0].commandContextActions;
		await actions.waitForIdle();
		await actions.newSession();
		await actions.switchSession("/sessions/next.jsonl");
		await actions.reload();

		expect(mocks.waitForIdle).toHaveBeenCalledOnce();
		expect(mocks.runtimeNewSession).toHaveBeenCalledOnce();
		expect(switchToSession).toHaveBeenCalledWith("/sessions/next.jsonl");
		expect(mocks.reload).toHaveBeenCalledOnce();
		expect(await actions.fork()).toEqual({ cancelled: true });
		expect(await actions.navigateTree()).toEqual({ cancelled: true });

		const error = new Error("extension failed");
		mocks.bindExtensions.mock.calls[0][0].onError(error);
		expect(mocks.loggerError).toHaveBeenCalledWith({ err: error }, "agent extension error");
	});
});
