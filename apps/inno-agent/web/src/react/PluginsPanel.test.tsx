// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginsPanel } from "./PluginsPanel.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { useAppStore } from "../stores/app-store.js";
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
				"plugins.actions.goSetup": "前往安装配置",
				"plugins.actions.viewAll": "查看全部插件",
				"plugins.actions.enable": "启用",
				"plugins.actions.disable": "停用",
				"plugins.actions.uninstall": "卸载",
				"plugins.officeEngine.stages.downloading": "正在下载安装包…",
				"plugins.status.notInstalled": "未安装",
				"plugins.status.incompatible": "不兼容",
				"plugins.status.restartRequired": "需重启",
				"plugins.backToMarket": "返回插件市场",
				"plugins.emptySearch": "没有找到匹配的插件",
				"plugins.emptyEnabled": "还没有启用插件",
				"plugins.spotlight.label": "精选推荐",
				"plugins.spotlight.switchLabel": "切换推荐内容",
				"plugins.spotlight.prev": "上一项",
				"plugins.spotlight.next": "下一项",
				"plugins.spotlight.mcp.choiceLabel": "MCP 服务",
				"plugins.spotlight.mcp.cta": "管理 MCP 服务",
				"plugins.spotlight.computerUse.choiceLabel": "电脑控制",
				"plugins.spotlight.computerUse.cta": "查看插件",
				"plugins.spotlight.generativeUi.choiceLabel": "生成式界面",
				"plugins.spotlight.generativeUi.cta": "查看插件",
				"plugins.enableConfirm.confirm": "确认启用",
				"plugins.enableConfirm.officeMissingTitle": "LibreOffice 尚未安装",
				"plugins.enableConfirm.computerUseTitle": "允许控制电脑？",
				"plugins.enableConfirm.generativeUiTitle": "启用生成式界面（OpenUI）？",
				"plugins.items.generative-ui.name": "生成式界面（OpenUI）",
				"plugins.items.generative-ui.desc": "允许模型在回答中渲染 OpenUI 交互组件",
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
	useAppStore.setState(useAppStore.getInitialState(), true);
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
	useAppStore.setState(useAppStore.getInitialState(), true);
	usePluginsStore.setState(usePluginsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

describe("PluginsPanel", () => {
	it("renders spotlight, borderless grouped rows with abnormal status pill, and filters by search and enabled tab", () => {
		const { getByText, queryByText, getByPlaceholderText, getByRole, getByLabelText } = render(<PluginsPanel />);

		expect(getByText("文档与办公")).toBeTruthy();
		expect(getByText("Agent 能力")).toBeTruthy();
		expect(getByLabelText("精选推荐")).toBeTruthy();
		expect(getByText("未安装")).toBeTruthy();
		expect(queryByText("EigenPal · Apache-2.0")).toBeNull();
		expect(queryByText("已就绪")).toBeNull();
		expect(queryByText("已停用")).toBeNull();

		// Switch to enabled tab -> spotlight and computer-use (disabled) are hidden
		fireEvent.click(getByRole("tab", { name: /已启用/ }));
		expect(queryByText("电脑控制")).toBeNull();
		expect(queryByText("精选推荐")).toBeNull();
		expect(getByText("Word 文档编辑")).toBeTruthy();

		// Switch back to all and search by author/license
		fireEvent.click(getByRole("tab", { name: /全部插件/ }));
		fireEvent.change(getByPlaceholderText("搜索插件"), { target: { value: "injaneity" } });
		expect(getByText("电脑控制")).toBeTruthy();
		expect(queryByText("Word 文档编辑")).toBeNull();
		expect(queryByText("精选推荐")).toBeNull();
	});

	it("opens MCP settings or plugin detail from spotlight and supports / search shortcut", async () => {
		const openSettingsSpy = vi.fn();
		useAppStore.setState({ openSettings: openSettingsSpy });
		const { getByText, getByPlaceholderText, getByRole, getByLabelText } = render(<PluginsPanel />);

		// `/` focuses search input
		const input = getByPlaceholderText("搜索插件");
		fireEvent.keyDown(window, { key: "/" });
		expect(document.activeElement).toBe(input);

		// Click MCP featured slide
		fireEvent.click(getByText("管理 MCP 服务"));
		expect(openSettingsSpy).toHaveBeenCalledWith("mcp");

		// Switch spotlight via indicator dot and arrows, then open active plugin detail view
		const switcher = getByRole("group", { name: "切换推荐内容" });
		const generativeChoice = Array.from(switcher.querySelectorAll("button")).find((btn) =>
			btn.textContent?.includes("生成式界面"),
		);
		expect(generativeChoice).toBeTruthy();
		fireEvent.click(generativeChoice!);
		expect(generativeChoice?.getAttribute("aria-pressed")).toBe("true");
		expect(getByText("把回答变成可交互卡片")).toBeTruthy();

		// Previous arrow moves from generative-ui (3) to computer-use (2)
		fireEvent.click(getByRole("button", { name: "上一项" }));
		const spotlight = getByLabelText("精选推荐");
		const activeSlide = spotlight.querySelector<HTMLButtonElement>('button[tabindex="0"]');
		expect(activeSlide?.textContent).toContain("把桌面操作交给助手");
		fireEvent.click(activeSlide!);
		await waitFor(() => {
			expect(getByText("返回插件市场")).toBeTruthy();
		});
	});

	it("auto-advances the spotlight carousel and pauses on hover", () => {
		vi.useFakeTimers();
		try {
			const { getByLabelText } = render(<PluginsPanel />);
			const spotlight = getByLabelText("精选推荐");
			const activeSlideText = () =>
				spotlight.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.textContent ?? "";

			expect(activeSlideText()).toContain("连接外部服务");
			act(() => {
				vi.advanceTimersByTime(5000);
			});
			expect(activeSlideText()).toContain("让代码处理重复工作");

			// Hover pauses autoplay
			fireEvent.mouseEnter(spotlight);
			act(() => {
				vi.advanceTimersByTime(10000);
			});
			expect(activeSlideText()).toContain("让代码处理重复工作");

			fireEvent.mouseLeave(spotlight);
			act(() => {
				vi.advanceTimersByTime(5000);
			});
			expect(activeSlideText()).toContain("把桌面操作交给助手");
		} finally {
			vi.useRealTimers();
		}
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

	it("renders live progress bar and percentage pill on row during installation", () => {
		usePluginsStore.setState({
			officeInstallProgress: {
				stage: "downloading",
				percent: 42,
				receivedBytes: 120 * 1024 * 1024,
				totalBytes: 300 * 1024 * 1024,
				version: "26.8.3",
			},
		});
		const { getByText, getByRole } = render(<PluginsPanel />);

		expect(getByText("42%")).toBeTruthy();
		const bar = getByRole("progressbar");
		expect(bar.getAttribute("aria-valuenow")).toBe("42");
	});

	it("toggles regular plugins directly via Switch without opening detail view", async () => {
		const updateSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ update: updateSpy });
		const { getByRole, queryByText } = render(<PluginsPanel />);

		fireEvent.click(getByRole("switch", { name: "Word 文档编辑" }));

		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("word-editor", { enabled: false });
		});
		expect(queryByText("返回插件市场")).toBeNull();
	});

	it("confirms before enabling computer-use via Switch", async () => {
		const updateSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ update: updateSpy });
		const { getByRole } = render(<PluginsPanel />);

		fireEvent.click(getByRole("switch", { name: "电脑控制" }));
		expect(updateSpy).not.toHaveBeenCalled();
		expect(getByRole("dialog", { name: "允许控制电脑？" })).toBeTruthy();
		expect(getByRole("heading", { level: 3, name: "允许控制电脑？" })).toBeTruthy();

		fireEvent.click(getByRole("button", { name: "确认启用" }));
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("computer-use", { enabled: true });
		});
	});

	it("confirms with compatibility notice before enabling generative-ui via Switch", async () => {
		const generativeUi: PluginDescriptor = {
			id: "generative-ui",
			category: "agent",
			runtimeKind: "agent-extension",
			enabled: false,
			restartRequired: false,
			activation: "immediate",
			tools: [],
			surfaces: ["openui-lang-fence"],
			source: {
				project: "OpenUI (@openuidev/intelligent-ui-library)",
				author: "Thesys",
				website: "https://github.com/thesysdev/openui",
				license: "MIT",
				version: "0.0.8",
			},
			config: { generativeUiCapabilities: { htmlView: false, externalMedia: false, forms: false } },
		};
		const updateSpy = vi.fn(async () => undefined);
		usePluginsStore.setState({ plugins: [...SAMPLE_PLUGINS, generativeUi], update: updateSpy });
		const { getByRole, getByText } = render(<PluginsPanel />);

		fireEvent.click(getByRole("switch", { name: "生成式界面（OpenUI）" }));
		expect(updateSpy).not.toHaveBeenCalled();
		expect(getByRole("dialog", { name: "启用生成式界面（OpenUI）？" })).toBeTruthy();
		expect(getByText(/部分模型可能无法稳定生成可渲染的交互界面/)).toBeTruthy();

		fireEvent.click(getByRole("button", { name: "确认启用" }));
		await waitFor(() => {
			expect(updateSpy).toHaveBeenCalledWith("generative-ui", { enabled: true });
		});
	});

	it("guides to setup when enabling missing office-engine via Switch", async () => {
		usePluginsStore.setState({
			plugins: SAMPLE_PLUGINS.map((p) => (p.id === "office-engine" ? { ...p, enabled: false } : p)),
		});
		const { getByRole, getByText } = render(<PluginsPanel />);

		fireEvent.click(getByRole("switch", { name: "LibreOffice 文档引擎" }));
		expect(getByRole("dialog", { name: "LibreOffice 尚未安装" })).toBeTruthy();
		expect(getByRole("heading", { level: 3, name: "LibreOffice 尚未安装" })).toBeTruthy();

		fireEvent.click(getByRole("button", { name: "前往安装配置" }));
		await waitFor(() => {
			expect(getByText("返回插件市场")).toBeTruthy();
		});
	});

	it("shows unified empty state action that resets search and tab", () => {
		const { getByPlaceholderText, getByText, getByRole } = render(<PluginsPanel />);

		fireEvent.click(getByRole("tab", { name: /已启用/ }));
		fireEvent.change(getByPlaceholderText("搜索插件"), { target: { value: "does-not-exist" } });
		expect(getByText("没有找到匹配的插件")).toBeTruthy();

		fireEvent.click(getByRole("button", { name: "查看全部插件" }));
		expect(getByRole("tab", { name: /全部插件/ }).getAttribute("aria-selected")).toBe("true");
		expect((getByPlaceholderText("搜索插件") as HTMLInputElement).value).toBe("");
		expect(getByText("Word 文档编辑")).toBeTruthy();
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
