import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMcpStore } from "../../stores/mcp-store.js";
import type { InnoSettings } from "../../types/settings.js";
import type { McpOverview } from "../../types/mcp.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { McpSettings } from "./McpSettings.js";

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

const OVERVIEW: McpOverview = {
	enabled: false,
	adapterLoaded: false,
	configPath: "/tmp/mcp-adapter.json",
	status: null,
	servers: [
		{
			name: "weather",
			transport: "stdio",
			definition: { command: "npx", args: ["-y", "@mcp/weather"], env: { API_KEY: "demo" } },
			source: { kind: "managed", path: "/tmp/mcp-adapter.json", editable: true },
			status: { name: "weather", status: "connected", toolCount: 2, disabled: false },
		},
		{
			name: "ext-readonly",
			transport: "http",
			definition: { url: "https://mcp.example.com/mcp" },
			source: { kind: "project", path: "/tmp/.mcp.json", editable: false },
		},
	],
};

function makeSettings(enabled: boolean): InnoSettings {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		providers: {},
		configuredModels: [],
		mcp: { enabled },
	} as InnoSettings;
}

afterEach(() => {
	cleanup();
	useMcpStore.setState(useMcpStore.getInitialState(), true);
	vi.restoreAllMocks();
});

describe("McpSettings", () => {
	it("keeps the server list visible with locked row switches when the master switch is off", () => {
		useMcpStore.setState({ overview: OVERVIEW, load: vi.fn(async () => undefined) });
		const { container } = render(<McpSettings settings={makeSettings(false)} />);

		expect(container.querySelector('img[src$="settings-icons/mcp.svg"]')).toBeTruthy();
		expect(container.querySelector('img[src$="settings-icons/weather.svg"]')).toBeTruthy();
		expect(screen.getByText("weather")).toBeTruthy();
		expect(screen.getByText("ext-readonly")).toBeTruthy();

		const rowSwitch = screen.getByRole("switch", { name: "weather" }) as HTMLButtonElement;
		expect(rowSwitch.disabled).toBe(true);
		expect(rowSwitch.getAttribute("aria-checked")).toBe("false");
		expect(container.querySelector("details")).toBeTruthy();
	});

	it("opens add/edit server as an in-place sub-page with JSON mode, real fields, and Escape return", async () => {
		useMcpStore.setState({ overview: OVERVIEW, load: vi.fn(async () => undefined) });
		const footerHost = document.createElement("div");
		document.body.appendChild(footerHost);
		try {
			render(<McpSettings settings={makeSettings(true)} footerHost={footerHost} />);

			// Inline delete confirmation banner sits under the server list card.
			fireEvent.click(screen.getByRole("button", { name: "common.delete" }));
			expect(screen.getByRole("alertdialog")).toBeTruthy();
			fireEvent.keyDown(window, { key: "Escape" });
			await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

			// Edit opens in-place sub-page preserving args/env and JSON toggle.
			fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(screen.getByRole("heading", { name: "settings.mcp.editServer" })).toBeTruthy();
			expect((screen.getByDisplayValue("API_KEY=demo") as HTMLTextAreaElement).value).toBe("API_KEY=demo");
			expect(footerHost.querySelector("footer")).toBeTruthy();

			fireEvent.click(screen.getByRole("button", { name: "settings.mcp.jsonMode" }));
			expect(screen.getByRole("button", { name: "settings.mcp.formMode" })).toBeTruthy();

			fireEvent.keyDown(window, { key: "Escape" });
			await waitFor(() => expect(screen.getByText("weather")).toBeTruthy());
			expect(footerHost.childElementCount).toBe(0);
		} finally {
			footerHost.remove();
		}
	});
});
