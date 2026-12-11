import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelsSettings } from "./ChannelsSettings.js";
import type { InnoSettings } from "../../types/settings.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("../../api/settings.js", () => ({
	feishuQrRegister: vi.fn(),
	feishuQrStatus: vi.fn(),
	wechatQrLogin: vi.fn(),
	wechatQrStatus: vi.fn(),
	wechatStatus: vi.fn(async () => ({ connected: false })),
}));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

const baseSettings = {
	defaultProvider: "openai",
	defaultModel: "gpt-4o",
	providers: {},
} as InnoSettings;

describe("ChannelsSettings", () => {
	it("renders the Feishu and WeChat brand SVG icons instead of generic fallback icons", () => {
		render(<ChannelsSettings settings={baseSettings} />);

		const feishuTitle = screen.getByText("settings.channels.feishu.title");
		const feishuCard = feishuTitle.closest("section, div")?.parentElement?.parentElement;
		const feishuSvg = feishuCard?.querySelector("svg[viewBox='0 0 48 48']");
		expect(feishuSvg).not.toBeNull();
		expect(feishuSvg?.getAttribute("aria-hidden")).toBe("true");
		expect([...(feishuSvg?.querySelectorAll("path") ?? [])].map((path) => path.getAttribute("fill"))).toEqual([
			"#00d6b9",
			"#163c9a",
			"#3370ff",
		]);

		const wechatTitle = screen.getByText("settings.channels.wechat.title");
		const wechatCard = wechatTitle.closest("section, div")?.parentElement?.parentElement;
		const wechatSvg = wechatCard?.querySelector("svg[viewBox='0 0 24 24'][fill='#07C160']");
		expect(wechatSvg).not.toBeNull();
		expect(wechatSvg?.getAttribute("aria-hidden")).toBe("true");
		expect(wechatSvg?.querySelector("path")?.getAttribute("d")).toContain("M8.691 2.188");
	});
});
