// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginsPanel } from "./PluginsPanel.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { usePluginsStore } from "../stores/plugins-store.js";
import type { PluginDescriptor } from "../types/plugins.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | { platform?: string; name?: string; defaultValue?: string }) => {
			if (typeof fallback === "object" && fallback !== null) {
				if (typeof fallback.platform === "string") return `安装指引（${fallback.platform}）`;
				if (typeof fallback.name === "string") return `停用内置插件「${fallback.name}」`;
				return fallback.defaultValue ?? key;
			}
			const dict: Record<string, string> = {
				"plugins.tabs.all": "全部插件",
				"plugins.tabs.enabled": "已启用",
				"plugins.categories.office": "文档与办公",
				"plugins.categories.agent": "Agent 能力",
				"plugins.items.office-engine.name": "LibreOffice 文档引擎",
				"plugins.items.office-engine.desc": "高保真文档预览与编辑引擎",
				"plugins.items.word-editor.name": "Word 文档编辑",
				"plugins.items.word-editor.desc": "工作区内联编辑 Word 文档",
				"plugins.items.computer-use.name": "电脑控制",
				"plugins.items.computer-use.desc": "操控本机屏幕与浏览器",
				"plugins.actions.setup": "安装配置",
				"plugins.actions.enable": "启用",
				"plugins.actions.disable": "停用",
				"plugins.actions.uninstall": "卸载",
				"plugins.officeEngine.oneClickInstall": "一键安装",
				"plugins.officeEngine.stages.downloading": "正在下载安装包…",
				"plugins.status.notInstalled": "未安装",
				"plugins.backToMarket": "返回插件市场",
			};
			return dict[key] ?? fallback ?? key;
		},
		i18n: { language: "zh-CN" },
	}),
}));

const SAMPLE_PLUGINS: PluginDescriptor[] = [
	{
		id: "office-engine",
		category: "office",
		runtimeKind: "local-engine",
		enabled: true,
		restartRequired: false,
		activation: "restart",
		tools: ["office_engine_status", "office_create_document"],
		surfaces: ["word-high-fidelity-preview"],
		source: {
			project: "LibreOffice",
			author: "The Document Foundation",
			website: "https://www.libreoffice.org",
			license: "MPL-2.0",
		},
		config: {
			officeEngine: {
				status: "missing",
				source: null,
				path: null,
				configuredPath: null,
				version: null,
				pythonAvailable: false,
				platform: "darwin",
				reason: "not_found",
			},
		},
	},
	{
		id: "word-editor",
		category: "office",
		runtimeKind: "builtin-editor",
		enabled: true,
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
		id: "computer-use",
		category: "agent",
		runtimeKind: "agent-extension",
		enabled: false,
		restartRequired: false,
		activation: "restart",
		tools: ["find_roots", "observe_ui"],
		surfaces: [],
		source: {
			project: "@injaneity/pi-computer-use",
			author: "injaneity",
			website: "https://github.com/injaneity/pi-computer-use",
			license: "MIT",
			version: "0.5.1",
		},
	},
];

beforeEach(() => {
	usePluginsStore.setState(usePluginsStore.getInitialState(), true);
	usePluginsStore.setState({
		plugins: SAMPLE_PLUGINS,
		platform: "darwin",
		hasLoaded: true,
		isLoading: false,
		error: "",
		savingIds: new Set(),
		officeInstallProgress: null,
		load: vi.fn(async () => undefined),
	});
});

afterEach(() => {
	cleanup();
	usePluginsStore.setState(usePluginsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

describe("PluginsPanel", () => {
	it("renders grouped plugins with provenance and filters by search and enabled tab", () => {
		const { getByText, queryByText, getByPlaceholderText, getByRole } = render(<PluginsPanel />);

		expect(getByText("文档与办公")).toBeTruthy();
		expect(getByText("Agent 能力")).toBeTruthy();
		expect(getByText("EigenPal · Apache-2.0")).toBeTruthy();

		// Switch to enabled tab -> computer-use (disabled) is hidden
		fireEvent.click(getByRole("tab", { name: /已启用/ }));
		expect(queryByText("电脑控制")).toBeNull();
		expect(getByText("Word 文档编辑")).toBeTruthy();

		// Switch back to all and search by license / author
		fireEvent.click(getByRole("tab", { name: /全部插件/ }));
		fireEvent.change(getByPlaceholderText("搜索插件"), { target: { value: "injaneity" } });
		expect(getByText("电脑控制")).toBeTruthy();
		expect(queryByText("Word 文档编辑")).toBeNull();
	});

	it("opens LibreOffice detail view showing provenance, install guide, and manual path input", async () => {
		const { getByText, getByPlaceholderText } = render(<PluginsPanel />);

		fireEvent.click(getByText("LibreOffice 文档引擎"));

		await waitFor(() => {
			expect(getByText("返回插件市场")).toBeTruthy();
			expect(getByText("The Document Foundation")).toBeTruthy();
			expect(getByText("MPL-2.0")).toBeTruthy();
			expect(getByText("brew install --cask libreoffice")).toBeTruthy();
			expect(getByPlaceholderText("/Applications/LibreOffice.app/Contents/MacOS/soffice")).toBeTruthy();
			expect(getByText("office_create_document")).toBeTruthy();
		});
	});

	it("renders live progress bar on card and triggers one-click install", async () => {
		const installSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ startOfficeInstall: installSpy });
		const first = render(<PluginsPanel />);

		fireEvent.click(first.getByText("一键安装"));
		await waitFor(() => {
			expect(installSpy).toHaveBeenCalledOnce();
		});
		first.unmount();

		usePluginsStore.setState({
			officeInstallProgress: {
				stage: "downloading",
				percent: 42,
				receivedBytes: 120 * 1024 * 1024,
				totalBytes: 300 * 1024 * 1024,
				version: "26.8.3",
			},
		});
		const second = render(<PluginsPanel />);

		expect(second.getByText("42%")).toBeTruthy();
		const bar = second.getByRole("progressbar");
		expect(bar.getAttribute("aria-valuenow")).toBe("42");
	});

	it("toggles plugin via pill action button without navigating to detail view", async () => {
		const updateSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ update: updateSpy });
		const { getByText, queryByText } = render(<PluginsPanel />);

		fireEvent.click(getByText("停用"));

		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("word-editor", { enabled: false });
		});
		expect(queryByText("返回插件市场")).toBeNull();
	});

	it("auto-focuses office-engine detail view and starts install when requested from preview", async () => {
		const installSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ startOfficeInstall: installSpy });
		usePluginsStore.getState().requestOfficeEngineInstall();
		const { getByText } = render(<PluginsPanel />);

		await waitFor(() => {
			expect(getByText("返回插件市场")).toBeTruthy();
			expect(installSpy).toHaveBeenCalledOnce();
		});
		expect(usePluginsStore.getState().pendingFocusPluginId).toBeNull();
		expect(usePluginsStore.getState().pendingAutoInstallOffice).toBe(false);
	});
});
