import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), main: vi.fn() }));
vi.mock("@earendil-works/pi-coding-agent", () => ({ main: mocks.main }));
vi.mock("jiti/static", () => ({ createJiti: () => ({ import: mocks.load }) }));
vi.mock("./agent/extensions/sandbox-bash-adapter.js", () => ({ wrapSandboxExtension: (factory: unknown) => factory }));
vi.mock("./runtime.js", () => ({
	parseRuntimeArgs: () => ({ options: { sandbox: true }, rest: [] }),
	resolveRuntimePaths: () => ({}),
	applyRuntimeEnvironment: vi.fn(),
}));
vi.mock("./config.js", () => ({ loadConfig: () => ({}), isCodemodeEnabled: () => false }));
vi.mock("./agent/inno-extension.js", () => ({ createInnoExtension: vi.fn() }));
vi.mock("./agent/pi-runner.js", () => ({ syncProgressiveDefaultToolsAsync: vi.fn() }));
vi.mock("./agent/mcp-extension.js", () => ({ createMcpStatusExtension: vi.fn(), loadMcpAdapterExtension: vi.fn() }));
vi.mock("./agent/smart-compact-extension.js", () => ({ loadSmartCompactExtension: vi.fn() }));
vi.mock("./mcp/mcp-config-store.js", () => ({ seedManagedMcpConfig: vi.fn() }));
vi.mock("./office/engine-locator.js", () => ({ prependLibreOfficeToPath: vi.fn() }));
vi.mock("./storage/file-store.js", () => ({ ensureDir: vi.fn() }));
vi.mock("./scheduler/job-store.js", () => ({ JobStore: class {} }));
vi.mock("./scheduler/job-runner.js", () => ({}));
vi.mock("./checkins/check-in-store.js", () => ({ CheckInStore: class {} }));
vi.mock("./scheduler/scheduler-tools.js", () => ({ createSchedulerTools: () => [] }));
vi.mock("./utils/process-fallback.js", () => ({ installProcessFallbacks: vi.fn() }));
vi.mock("./utils/fetch-logger.js", () => ({ installFetchLogger: vi.fn() }));
vi.mock("./utils/proxy-bypass.js", () => ({ applyProviderProxyBypass: vi.fn() }));
vi.mock("undici", () => ({ setGlobalDispatcher: vi.fn(), EnvHttpProxyAgent: class {} }));
vi.mock("./logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const originalTitle = process.title;
afterEach(() => {
	process.title = originalTitle;
	vi.resetModules();
	vi.clearAllMocks();
});

it.each(["unavailable", "invalid export"])("refuses CLI startup with a requested but %s sandbox", async (failure) => {
	if (failure === "unavailable") mocks.load.mockRejectedValueOnce(new Error("missing package"));
	else mocks.load.mockResolvedValueOnce({});
	await expect(import("./cli.js")).rejects.toThrow(/Required pi-sandbox/);
	expect(mocks.load).toHaveBeenCalledWith("pi-sandbox", { default: true });
	expect(mocks.main).not.toHaveBeenCalled();
});
