import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { ModelsSettings } from "./ModelsSettings.js";
import { validateHeaderRows } from "./ConnectionSettingsPanel.js";
import { formatTokens, isValidHttpUrl, validateModelLimits } from "./shared.js";

const mockPromptConfirm = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../ui/PromptHost.js", async (original) => ({
	...await original<typeof import("../ui/PromptHost.js")>(),
	promptConfirm: mockPromptConfirm,
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, defaultOrOpts?: string | Record<string, unknown>, maybeOpts?: Record<string, unknown>) => {
			const opts = typeof defaultOrOpts === "object" ? defaultOrOpts : maybeOpts;
			const template = typeof defaultOrOpts === "string"
				? defaultOrOpts
				: (typeof opts?.defaultValue === "string" ? opts.defaultValue : key);
			if (!opts) return template;
			return template.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(opts[k] ?? ""));
		},
		i18n: { language: "zh-CN" },
	}),
}));

function makeSettings(): InnoSettings {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {
			deepseek: {
				baseUrl: "https://api.deepseek.com/v1",
				apiKey: "****1234",
				api: "openai-completions",
				models: [
					{
						id: "deepseek-flash",
						name: "DeepSeek V4.1 Flash",
						reasoning: true,
						thinkingLevels: ["off", "low", "high", "xhigh"],
						thinkingLabels: { xhigh: "max" },
						input: ["text", "image"],
						contextWindow: 1048576,
						maxTokens: 131072,
					},
					{
						id: "deepseek-v4-pro",
						name: "DeepSeek V4 Pro",
						reasoning: true,
						thinkingLevels: ["off", "low", "high"],
						input: ["text"],
						contextWindow: 1048576,
						maxTokens: 65536,
					},
				],
			},
			kimi: {
				baseUrl: "https://api.moonshot.cn/v1",
				apiKey: "****5678",
				api: "openai-completions",
				models: [
					{
						id: "kimi-k2.6",
						name: "Kimi K2.6",
						reasoning: true,
						thinkingLevels: ["off", "high"],
						thinkingLabels: { high: "on" },
						input: ["text", "image"],
						contextWindow: 262144,
						maxTokens: 16384,
					},
				],
			},
		},
		configuredModels: [
			{
				id: "deepseek-flash",
				name: "DeepSeek V4.1 Flash",
				provider: "deepseek",
				reasoning: true,
				thinkingLevels: ["off", "low", "high", "xhigh"],
				thinkingLabels: { xhigh: "max" },
				input: ["text", "image"],
				contextWindow: 1048576,
				maxTokens: 131072,
			},
			{
				id: "deepseek-v4-pro",
				name: "DeepSeek V4 Pro",
				provider: "deepseek",
				reasoning: true,
				thinkingLevels: ["off", "low", "high"],
				input: ["text"],
				contextWindow: 1048576,
				maxTokens: 65536,
			},
			{
				id: "kimi-k2.6",
				name: "Kimi K2.6",
				provider: "kimi",
				reasoning: true,
				thinkingLevels: ["off", "high"],
				thinkingLabels: { high: "on" },
				input: ["text", "image"],
				contextWindow: 262144,
				maxTokens: 16384,
			},
		],
		ui: {
			theme: "light",
			closeBehavior: "ask",
			mathSingleDollar: false,
			providerOrder: ["kimi", "deepseek"],
		},
	} as InnoSettings;
}

afterEach(() => {
	cleanup();
	mockPromptConfirm.mockClear();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

describe("ModelsSettings helpers", () => {
	it("formats token counts cleanly and validates URLs, limits, and headers", () => {
		expect(formatTokens(1048576)).toBe("1M");
		expect(formatTokens(1000000)).toBe("1M");
		expect(formatTokens(10000000)).toBe("10M");
		expect(formatTokens(262144)).toBe("262K");
		expect(formatTokens(131072)).toBe("131K");
		expect(formatTokens(8192)).toBe("8K");

		expect(isValidHttpUrl("https://api.deepseek.com/v1")).toBe(true);
		expect(isValidHttpUrl("ftp://example.com")).toBe(false);
		expect(isValidHttpUrl("not-a-url")).toBe(false);

		expect(validateModelLimits("128000", "8192")).toBeNull();
		expect(validateModelLimits("1000", "2000")).toBe("exceeds");
		expect(validateModelLimits("0", "100")).toBe("invalid");

		expect(validateHeaderRows([{ id: 1, name: "X-Org", value: "abc" }]).error).toBeUndefined();
		expect(validateHeaderRows([{ id: 1, name: "X-Org", value: "" }]).error).toBe("incomplete");
		expect(validateHeaderRows([{ id: 1, name: "Bad Header", value: "1" }]).error).toBe("invalidName");
		expect(validateHeaderRows([
			{ id: 1, name: "X-Org", value: "a" },
			{ id: 2, name: "x-org", value: "b" },
		]).error).toBe("duplicate");
	});
});

describe("ModelsSettings UI", () => {
	it("renders model rows without 3D SVG icons or visible drag grips, keeping quick delete buttons", () => {
		const deleteModel = vi.fn(async () => undefined);
		useSettingsStore.setState({ deleteModel });
		const { container } = render(<ModelsSettings settings={makeSettings()} />);

		// Hero card displays the orbital artwork while list rows keep monochrome Lucide icons only.
		expect(container.querySelector('img[src$="model-facets/hero-art.svg"]')).toBeTruthy();
		for (const row of screen.getAllByRole("article")) {
			expect(row.querySelector('img[src*="model-facets"]')).toBeNull();
			// Fixed parameter and action columns keep every row aligned even when "默认" vs "设为默认" differs in width.
			expect(row.className).toContain("@[640px]:grid-cols-[minmax(0,1fr)_224px_162px]");
		}
		// Invisible grip pattern: no grip icon buttons rendered on model rows.
		expect(container.querySelector(".lucide-grip-vertical")).toBeNull();

		const deleteBtn = screen.getByRole("button", { name: "删除模型 DeepSeek V4 Pro" });
		fireEvent.click(deleteBtn);
		expect(mockPromptConfirm).toHaveBeenCalledOnce();
	});

	it("opens ModelParamPanel with 3D facet icons, supports ArrowDown on thinking menu, and validates maxTokens <= contextWindow", async () => {
		const saveProvider = vi.fn(async () => undefined);
		useSettingsStore.setState({ saveProvider });
		const { container } = render(<ModelsSettings settings={makeSettings()} />);

		fireEvent.click(screen.getByRole("button", { name: "调整 Kimi K2.6 的参数" }));
		expect(screen.getByRole("heading", { name: "模型参数" })).toBeTruthy();

		// Sub-panel displays cleaned 3D facet icons via <img>.
		expect(container.querySelector('img[src$="model-facets/images.svg"]')).toBeTruthy();
		expect(container.querySelector('img[src$="model-facets/brain.svg"]')).toBeTruthy();

		// Toggle-only model (kimi-k2.6) renders reasoning mode label and opens cleanly via ArrowDown without crashing.
		const trigger = screen.getByRole("button", { name: /默认推理模式/ });
		trigger.focus();
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		expect(await screen.findByRole("menu")).toBeTruthy();

		// Dismiss menu first, then trigger validation for maxTokens > contextWindow.
		fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
		const inputs = container.querySelectorAll('input[inputmode="numeric"]');
		fireEvent.change(inputs[0], { target: { value: "8192" } });
		fireEvent.change(inputs[1], { target: { value: "16384" } });
		fireEvent.click(screen.getByRole("button", { name: "保存更改" }));
		expect(screen.getByRole("alert").textContent).toContain("最大输出不能超出上下文窗口");
		expect(saveProvider).not.toHaveBeenCalled();

		// Escape inside ModelParamPanel returns to the list instead of closing SettingsOverlay.
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("button", { name: "调整 Kimi K2.6 的参数" })).toBeTruthy());
	});

	it("orders providers by ui.providerOrder and only reorders models on Alt+ArrowDown (never bare ArrowDown)", async () => {
		const saveModelOrder = vi.fn(async () => undefined);
		useSettingsStore.setState({ saveModelOrder });
		render(<ModelsSettings settings={makeSettings()} />);

		const firstRow = screen.getByRole("article", { name: /DeepSeek V4.1 Flash/ });
		fireEvent.keyDown(firstRow, { key: "ArrowDown" });
		expect(saveModelOrder).not.toHaveBeenCalled();

		fireEvent.keyDown(firstRow, { key: "ArrowDown", altKey: true });
		expect(saveModelOrder).toHaveBeenCalledWith({
			modelOrder: ["deepseek:deepseek-v4-pro", "deepseek:deepseek-flash", "kimi:kimi-k2.6"],
		});

		fireEvent.click(screen.getByRole("radio", { name: /提供方 2/ }));
		const articles = screen.getAllByRole("article");
		expect(articles[0].textContent).toContain("Kimi");
		expect(articles[1].textContent).toContain("DeepSeek");
		// Provider rows reuse the rounded card style without drag reordering.
		expect(articles[0].className).toContain("rounded-2xl");
		expect(articles[0].className).toContain("bg-[var(--inno-settings-card-bg)]");
		fireEvent.keyDown(articles[0], { key: "ArrowDown", altKey: true });
		expect(saveModelOrder).toHaveBeenCalledTimes(1);

		// Provider sort menu sorts by model count descending (DeepSeek: 2 before Kimi: 1).
		const sortTrigger = screen.getByRole("button", { name: "排序提供方" });
		sortTrigger.focus();
		fireEvent.keyDown(sortTrigger, { key: "ArrowDown" });
		fireEvent.click(await screen.findByRole("menuitemradio", { name: "模型数量" }));
		await waitFor(() => {
			const sorted = screen.getAllByRole("article");
			expect(sorted[0].textContent).toContain("DeepSeek");
			expect(sorted[1].textContent).toContain("Kimi");
		});
	});

	it("navigates add model and edit provider flows as in-place sub-pages without opening nested dialogs", async () => {
		const { container } = render(<ModelsSettings settings={makeSettings()} />);

		// Add model enters an embedded picker sub-page with breadcrumbs and zero nested dialogs.
		fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("navigation", { name: "添加模型" }).textContent).toContain("模型");
		expect(screen.getByRole("heading", { name: "选择提供方" })).toBeTruthy();

		// Custom endpoint opens ConnectionSettingsPanel in-place with back/cancel pointing to the picker.
		fireEvent.click(screen.getByRole("button", { name: "自定义接入" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("heading", { name: "连接设置" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "选择提供方" })).toBeTruthy();
		expect(screen.getByText("应用后继续配置密钥与模型")).toBeTruthy();
		expect(container.querySelector('img[src$="model-facets/shield-check.svg"]')).toBeTruthy();
		expect(container.querySelector('img[src$="model-facets/network.svg"]')).toBeTruthy();

		// Escape from the initial custom connection view returns directly to the picker.
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("heading", { name: "选择提供方" })).toBeTruthy());

		// Applying custom connection settings proceeds to the custom setup page, where ConnectionSettingsPanel returns to setup.
		fireEvent.click(screen.getByRole("button", { name: "自定义接入" }));
		fireEvent.change(screen.getByPlaceholderText("my-provider"), { target: { value: "my-api" } });
		fireEvent.change(screen.getByPlaceholderText("https://api.example.com/v1"), { target: { value: "https://example.com/v1" } });
		fireEvent.click(screen.getByRole("button", { name: "应用连接设置" }));
		await waitFor(() => expect(screen.getByRole("navigation", { name: "自定义" })).toBeTruthy());

		fireEvent.click(screen.getByRole("button", { name: /连接设置/ }));
		expect(screen.getByRole("button", { name: "自定义" })).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("navigation", { name: "自定义" })).toBeTruthy());

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("heading", { name: "选择提供方" })).toBeTruthy());

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("button", { name: "添加模型" })).toBeTruthy());

		// Edit provider on the Providers tab also opens in-place with zero dialogs.
		fireEvent.click(screen.getByRole("radio", { name: /提供方 2/ }));
		fireEvent.click(screen.getAllByRole("button", { name: "编辑提供方" })[0]);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("navigation", { name: "管理提供方" })).toBeTruthy();

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(screen.getByRole("radio", { name: /提供方 2/ })).toBeTruthy());
	});

	it("preserves search per tab and keeps edits when discard is declined", async () => {
		render(<ModelsSettings settings={makeSettings()} />);
		fireEvent.change(screen.getByPlaceholderText("搜索模型…"), { target: { value: "Kimi" } });
		fireEvent.click(screen.getByRole("radio", { name: /提供方 2/ }));
		fireEvent.change(screen.getByPlaceholderText("搜索提供方…"), { target: { value: "deepseek" } });
		fireEvent.click(screen.getByRole("radio", { name: /我的模型 3/ }));
		expect(screen.getByDisplayValue("Kimi")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "调整 Kimi K2.6 的参数" }));
		fireEvent.change(screen.getByDisplayValue("Kimi K2.6"), { target: { value: "Draft" } });
		mockPromptConfirm.mockResolvedValueOnce(false);
		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(mockPromptConfirm).toHaveBeenCalledOnce());
		expect(screen.getByDisplayValue("Draft")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		await waitFor(() => expect(screen.getByDisplayValue("Kimi")).toBeTruthy());
		fireEvent.click(screen.getByRole("radio", { name: /提供方 2/ }));
		expect(screen.getByDisplayValue("deepseek")).toBeTruthy();
	});

	it("stages manual models until applied and filters the list to the selection", () => {
		render(<ModelsSettings settings={makeSettings()} />);
		fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
		fireEvent.click(screen.getByRole("button", { name: /火山引擎/ }));
		const manual = () => screen.getByPlaceholderText(/手动输入模型 ID/);
		fireEvent.change(manual(), { target: { value: "local-model" } });
		fireEvent.keyDown(manual(), { key: "Enter" });
		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		expect(screen.queryByRole("checkbox", { name: "local-model" })).toBeNull();
		fireEvent.keyDown(manual(), { key: "Enter" });
		fireEvent.click(screen.getByRole("button", { name: "应用并选中" }));
		fireEvent.click(screen.getByRole("button", { name: /^已选 / }));
		expect(screen.getByRole("checkbox", { name: "local-model" })).toBeTruthy();
		expect(screen.queryAllByRole("checkbox", { checked: false })).toHaveLength(0);
	});

	it("portals the embedded setup footer into footerHost outside the scroll container and returns to picker on Cancel", async () => {
		const footerHost = document.createElement("div");
		document.body.appendChild(footerHost);
		try {
			render(<ModelsSettings settings={makeSettings()} footerHost={footerHost} />);

			fireEvent.click(screen.getByRole("button", { name: "添加模型" }));
			expect(footerHost.childElementCount).toBe(0);

			fireEvent.click(screen.getByRole("button", { name: /火山引擎/ }));
			expect(footerHost.querySelector("footer")).toBeTruthy();
			expect(footerHost.textContent).toContain("保持当前默认模型");
			// Clicking Cancel on setup returns to provider picker when entered from picker.
			fireEvent.click(screen.getByRole("button", { name: "取消" }));
			await waitFor(() => expect(screen.getByRole("heading", { name: "选择提供方" })).toBeTruthy());
			expect(footerHost.childElementCount).toBe(0);
		} finally {
			footerHost.remove();
		}
	});
});
