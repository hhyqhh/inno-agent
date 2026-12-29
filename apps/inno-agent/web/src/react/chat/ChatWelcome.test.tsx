// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../i18n/locales/zh-CN.json";
import { ChatWelcome, getWelcomeGreetingPeriod } from "./ChatWelcome.js";

vi.mock("react-i18next", () => {
	const t = (key: string, fallback?: string) => {
		const parts = key.split(".");
		let current: unknown = zhCN;
		for (const part of parts) {
			if (current && typeof current === "object" && part in current) {
				current = (current as Record<string, unknown>)[part];
			} else {
				return typeof fallback === "string" ? fallback : key;
			}
		}
		return typeof current === "string" ? current : (typeof fallback === "string" ? fallback : key);
	};
	return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

vi.mock("../terminal/TerminalDrawer.js", () => ({ TerminalDrawer: () => null }));

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("getWelcomeGreetingPeriod", () => {
	it.each([
		[0, "lateNight"],
		[4, "lateNight"],
		[5, "morning"],
		[10, "morning"],
		[11, "noon"],
		[13, "noon"],
		[14, "afternoon"],
		[17, "afternoon"],
		[18, "evening"],
		[23, "evening"],
	] as const)("maps hour %i to %s", (hour, expected) => {
		expect(getWelcomeGreetingPeriod(new Date(2026, 11, 28, hour, 30, 0))).toBe(expected);
	});
});

describe("ChatWelcome time-based greeting", () => {
	it.each([
		[8, "早上好，想探索什么？"],
		[12, "中午好，想探索什么？"],
		[15, "下午好，想探索什么？"],
		[20, "晚上好，想探索什么？"],
		[2, "夜深了，想探索什么？"],
	])("renders expected Chinese greeting at hour %i", (hour, expected) => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 28, hour, 15, 0));

		render(<ChatWelcome questionHint={null} busyBlocker={null} composer={null} wsError="" />);

		const heading = screen.getByRole("heading", { level: 1 });
		expect(heading.textContent).toBe(expected);
		expect(heading.querySelector(".inno-welcome-accent")?.textContent).toBe("探索");
		// Follow the welcome container width rather than the native window viewport
		// so opening the right workspace from a narrow window does not jump title size.
		expect(heading.className).toContain("@max-[510px]/welcome:text-[22px]");
		expect(heading.className).not.toMatch(/(?<![@/])max-\[510px\]:text-\[22px\]/);
	});

	it("updates greeting when time crosses into the next period", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 28, 10, 59, 30));

		render(<ChatWelcome questionHint={null} busyBlocker={null} composer={null} wsError="" />);
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("早上好，想探索什么？");

		act(() => {
			vi.advanceTimersByTime(60_000);
		});

		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("中午好，想探索什么？");
	});
});

describe("ChatWelcome intro animation gating", () => {
	it("waits for introReady before enabling data-intro and finishing the intro window", () => {
		vi.useFakeTimers();
		const originalMatchMedia = window.matchMedia;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		}));

		try {
			const { container, rerender } = render(
				<ChatWelcome questionHint={null} busyBlocker={null} composer={null} wsError="" introReady={false} />,
			);
			const section = container.querySelector("section.inno-chat-welcome-section");
			expect(section?.hasAttribute("data-intro")).toBe(false);

			// Waiting behind a startup overlay must not consume the 1500ms intro timer.
			act(() => {
				vi.advanceTimersByTime(2000);
			});
			expect(section?.hasAttribute("data-intro")).toBe(false);

			rerender(<ChatWelcome questionHint={null} busyBlocker={null} composer={null} wsError="" introReady />);
			expect(section?.hasAttribute("data-intro")).toBe(true);

			act(() => {
				vi.advanceTimersByTime(1500);
			});
			expect(section?.hasAttribute("data-intro")).toBe(false);
		} finally {
			window.matchMedia = originalMatchMedia;
		}
	});
});

describe("ChatWelcome organizer container", () => {
	it("defines the welcome inline-size container so ShortcutShelf container queries resolve inside organizer mode", () => {
		const { container } = render(
			<ChatWelcome questionHint={null} busyBlocker={null} composer={null} wsError="" organizerOpen organizer={<div data-testid="organizer" />} />,
		);
		const organizerWrapper = container.querySelector(".inno-stable-scroll");
		expect(organizerWrapper?.className).toContain("[container-type:inline-size]");
		expect(organizerWrapper?.className).toContain("[container-name:welcome]");
	});
});
