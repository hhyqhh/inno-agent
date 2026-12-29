import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import type { InnoSettings, WebAccessSettings } from "../../types/settings.js";
import { getWebAccessSettings, saveWebAccessSettings } from "../../api/settings.js";
import { IntegrationsSettings } from "./IntegrationsSettings.js";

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

vi.mock("../../api/settings.js", () => ({
	getWebAccessSettings: vi.fn(),
	saveWebAccessSettings: vi.fn(),
	saveLiteratureReviewSettings: vi.fn(),
	probeLiteratureReviewSettings: vi.fn(),
}));

const WEB_ACCESS: WebAccessSettings = {
	defaultProvider: "duckduckgo",
	providers: [
		{ id: "duckduckgo", kind: "none", configured: false, maskedValue: "", keyOptional: true },
		{ id: "tavily", kind: "key", configured: true, maskedValue: "****1234" },
		{ id: "brave", kind: "key", configured: false, maskedValue: "" },
		{ id: "searxng", kind: "url", configured: false, maskedValue: "" },
	],
};

function makeSettings(): InnoSettings {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {},
		configuredModels: [],
		tavily: { apiKey: "****tvly" },
		ocrApi: { token: "", model: "PaddleOCR-VL-1.6", baseUrl: "" },
		contentHub: { type: "github", owner: "org", repo: "hub", ref: "main", skillsPath: "skills", presetsPath: "presets", baseUrl: "", token: "" },
		literatureReview: {
			enabled: false,
			runtimeSupported: true,
			chatProvider: "",
			chatModel: "",
			embedding: { baseUrl: "", model: "", apiKey: "", configured: false },
			semanticScholarApiKey: "",
			mailto: "",
		},
	} as InnoSettings;
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("IntegrationsSettings", () => {
	it("renders the overview meter, hero SVG, 5 service cards, and navigates sources/provider sub-pages with Escape back", async () => {
		vi.mocked(getWebAccessSettings).mockResolvedValue(WEB_ACCESS);
		vi.mocked(saveWebAccessSettings).mockResolvedValue({ ...WEB_ACCESS, defaultProvider: "tavily" });
		const footerHost = document.createElement("div");
		document.body.appendChild(footerHost);
		try {
			const { container } = render(<IntegrationsSettings settings={makeSettings()} footerHost={footerHost} />);

			// Hero art + service count (deep research + tavily + contentHub = 3 / 5).
			expect(container.querySelector('img[src$="settings-icons/services-hero.svg"]')).toBeTruthy();
			expect(screen.getByText("3")).toBeTruthy();
			expect(await screen.findByRole("button", { name: "4 个可选搜索源" })).toBeTruthy();

			// Open Manage sources by clicking the deep research card directly.
			fireEvent.click(screen.getByRole("button", { name: /深度调研/ }));
			expect(screen.getByRole("heading", { name: "管理搜索源" })).toBeTruthy();
			fireEvent.click(screen.getByRole("radio", { name: "已配置" }));
			expect(screen.getByText("tavily")).toBeTruthy();
			expect(screen.queryByText("brave")).toBeNull();

			// Enter single provider sub-page (portaled footer).
			fireEvent.click(screen.getByRole("button", { name: "管理" }));
			expect(screen.getByRole("heading", { name: "tavily" })).toBeTruthy();
			expect(footerHost.querySelector("footer")).toBeTruthy();
			expect(footerHost.textContent).toContain("清除");

			// Escape pops one level: provider -> sources -> overview.
			fireEvent.keyDown(window, { key: "Escape" });
			await waitFor(() => expect(screen.getByRole("heading", { name: "管理搜索源" })).toBeTruthy());
			fireEvent.keyDown(window, { key: "Escape" });
			await waitFor(() => expect(screen.getByRole("heading", { name: "服务连接" })).toBeTruthy());
		} finally {
			footerHost.remove();
		}
	});

	it("opens OCR, ContentHub, and LiteratureReview as in-place sub-pages retaining all real fields", async () => {
		vi.mocked(getWebAccessSettings).mockResolvedValue(WEB_ACCESS);
		const footerHost = document.createElement("div");
		document.body.appendChild(footerHost);
		try {
			render(<IntegrationsSettings settings={makeSettings()} footerHost={footerHost} />);

			// OCR retains endpoint baseUrl.
			fireEvent.click(screen.getByRole("button", { name: /图片文字识别/ }));
			expect(screen.getByPlaceholderText("https://paddleocr.aistudio-app.com/api/v2/ocr/jobs")).toBeTruthy();
			expect(footerHost.querySelector("footer")).toBeTruthy();
			fireEvent.keyDown(window, { key: "Escape" });

			// ContentHub retains ref, skillsPath, presetsPath.
			fireEvent.click(await screen.findByRole("button", { name: /内容源/ }));
			expect(screen.getByPlaceholderText("main")).toBeTruthy();
			expect(screen.getByPlaceholderText("skill-library")).toBeTruthy();
			expect(screen.getByPlaceholderText("workspace-templates")).toBeTruthy();
			fireEvent.keyDown(window, { key: "Escape" });

			// LiteratureReview retains embedding fields, probe button, and advanced toggle.
			fireEvent.click(await screen.findByRole("button", { name: /文献检索与精读/ }));
			expect(screen.getByLabelText("settings.literatureReview.embeddingBaseUrl")).toBeTruthy();
			expect(footerHost.textContent).toContain("settings.literatureReview.test");
		} finally {
			footerHost.remove();
		}
	});
});
