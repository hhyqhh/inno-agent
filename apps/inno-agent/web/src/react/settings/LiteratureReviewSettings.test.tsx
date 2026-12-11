import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import type { InnoSettings, LiteratureReviewSettings } from "../../types/settings.js";
import { probeLiteratureReviewSettings, saveLiteratureReviewSettings } from "../../api/settings.js";
import { LiteratureReviewSettingsCard } from "./LiteratureReviewSettings.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../api/settings.js", () => ({
	saveLiteratureReviewSettings: vi.fn(),
	probeLiteratureReviewSettings: vi.fn(),
}));

const VIEW: LiteratureReviewSettings = {
	enabled: false,
	runtimeSupported: true,
	chatProvider: "",
	chatModel: "",
	embedding: { baseUrl: "https://embed.example.com/v1", model: "embed-v1", apiKey: "****cret", configured: true },
	semanticScholarApiKey: "****olar",
	mailto: "research@example.com",
};

function makeSettings(overrides: Partial<LiteratureReviewSettings> = {}): InnoSettings {
	return {
		defaultProvider: "remote",
		defaultModel: "chat-v1",
		providers: {},
		configuredModels: [],
		literatureReview: { ...VIEW, ...overrides },
	} as InnoSettings;
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("literature review settings", () => {
	it("saves enablement and preserves masked credentials", async () => {
		vi.mocked(saveLiteratureReviewSettings).mockResolvedValue({ ...VIEW, enabled: true });
		render(<LiteratureReviewSettingsCard settings={makeSettings()} />);
		fireEvent.click(screen.getByText("settings.literatureReview.title"));
		fireEvent.click(screen.getByRole("switch", { name: "settings.literatureReview.enable" }));
		fireEvent.click(screen.getByRole("button", { name: "common.save" }));
		await waitFor(() => expect(saveLiteratureReviewSettings).toHaveBeenCalledOnce());
		expect(saveLiteratureReviewSettings).toHaveBeenCalledWith(expect.objectContaining({
			enabled: true,
			embedding: expect.objectContaining({ apiKey: "****cret" }),
			semanticScholarApiKey: "****olar",
		}));
	});

	it("tests the draft remote chat and embedding configuration without saving first", async () => {
		vi.mocked(probeLiteratureReviewSettings).mockResolvedValue({
			chat: { ok: true, message: "OK" },
			embedding: { ok: true, message: "OK", dimensions: 1024 },
		});
		render(<LiteratureReviewSettingsCard settings={makeSettings()} />);
		fireEvent.click(screen.getByText("settings.literatureReview.title"));
		fireEvent.change(screen.getByLabelText("settings.literatureReview.embeddingModel"), { target: { value: "embed-v2" } });
		fireEvent.click(screen.getByRole("button", { name: "settings.literatureReview.test" }));
		await waitFor(() => expect(probeLiteratureReviewSettings).toHaveBeenCalledOnce());
		expect(probeLiteratureReviewSettings).toHaveBeenCalledWith(expect.objectContaining({
			embedding: expect.objectContaining({ model: "embed-v2", apiKey: "****cret" }),
		}));
		expect(saveLiteratureReviewSettings).not.toHaveBeenCalled();
		expect(await screen.findByText("settings.literatureReview.probe.embedding: OK")).toBeTruthy();
	});

	it("shows the Node runtime requirement when the server is unsupported", () => {
		render(<LiteratureReviewSettingsCard settings={makeSettings({ runtimeSupported: false })} />);
		fireEvent.click(screen.getByText("settings.literatureReview.title"));
		expect(screen.getByText("settings.literatureReview.unsupported")).toBeTruthy();
	});

	it("renders unified settings card primitives, custom Select, and collapsible advanced fields", () => {
		const { container } = render(<LiteratureReviewSettingsCard settings={makeSettings({ enabled: true })} />);
		expect(container.querySelector("select")).toBeNull();
		expect(container.querySelector("details")).toBeNull();
		expect(screen.getByText("common.enabled")).toBeTruthy();
		expect(screen.getByText("settings.literatureReview.ready")).toBeTruthy();

		fireEvent.click(screen.getByText("settings.literatureReview.title"));
		expect(screen.getByRole("combobox", { name: "settings.literatureReview.chatModel" })).toBeTruthy();

		const advancedToggle = screen.getByRole("button", { name: "settings.literatureReview.advanced" });
		expect(advancedToggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(advancedToggle);
		expect(advancedToggle.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByLabelText("settings.literatureReview.semanticScholarApiKey")).toBeTruthy();
		expect(screen.getByLabelText("settings.literatureReview.mailto")).toBeTruthy();
	});
});
