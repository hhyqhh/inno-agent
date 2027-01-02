// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../i18n/locales/zh-CN.json";
import { ChatWelcome, getWelcomeGreetingPeriod, WelcomeIntroContext } from "./ChatWelcome.js";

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

		render(<ChatWelcome busyBlocker={null} composer={null} wsError="" />);

		const heading = screen.getByRole("heading", { level: 1 });
		expect(heading.textContent).toBe(expected);
		expect(heading.querySelector(".inno-welcome-accent")?.textContent).toBe("探索");
		// Follow the welcome container width continuously via cqi (no viewport or 510px step jumps).
		expect(heading.className).toContain("text-[length:clamp(22px,calc(12px_+_3.4cqi),34px)]");
		expect(heading.className).toContain("[:lang(en)_&]:text-[length:clamp(15px,4.2cqi,30px)]");
		expect(heading.className).not.toMatch(/max-\[\d+px\]/);
	});

	it("locks the dashboard heading slot height and bottom margin so horizontal sidebar drags do not shift the composer vertically", () => {
		const { container } = render(
			<ChatWelcome
				busyBlocker={null}
				composer={<div data-testid="composer" />}
				shortcuts={<div data-testid="shortcuts" />}
				wsError=""
			/>,
		);
		const headingWrap = container.querySelector(".inno-chat-welcome-heading");
		const heading = screen.getByRole("heading", { level: 1 });
		const titleSlot = heading.parentElement;

		expect(headingWrap?.className).toContain("mb-[29px]");
		expect(headingWrap?.className).not.toMatch(/@max-\[\d+px\]\/welcome:mb-/);
		expect(titleSlot?.className).toContain("h-[49px]");
		expect(titleSlot?.className).toContain("items-end");
	});

	it("updates greeting when time crosses into the next period", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 28, 10, 59, 30));

		render(<ChatWelcome busyBlocker={null} composer={null} wsError="" />);
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("早上好，想探索什么？");

		act(() => {
			vi.advanceTimersByTime(60_000);
		});

		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("中午好，想探索什么？");
	});
});

describe("ChatWelcome intro animation gating", () => {
	const welcome = (ready: boolean, compact = false) => (
		<WelcomeIntroContext.Provider value={ready}>
			<ChatWelcome busyBlocker={null} composer={<input />} wsError="" compactHome={compact} />
		</WelcomeIntroContext.Provider>
	);

	it("cancels stale entrances and retains the draft through rapid returns and ordinary rerenders", () => {
		vi.useFakeTimers();
		const { container, rerender } = render(welcome(true));
		const home = container.querySelector("section.inno-chat-welcome-section")!;
		const input = screen.getByRole<HTMLInputElement>("textbox");
		input.value = "draft";
		act(() => { vi.advanceTimersByTime(1000); });
		rerender(welcome(false));
		expect(home.hasAttribute("data-intro")).toBe(false);
		rerender(welcome(true));
		act(() => { vi.advanceTimersByTime(600); });
		expect(home.hasAttribute("data-intro")).toBe(true);
		fireEvent.pointerDown(input);
		rerender(welcome(true, true));
		expect(home.hasAttribute("data-intro")).toBe(false);
		rerender(welcome(false));
		rerender(welcome(true));
		expect(home.hasAttribute("data-intro")).toBe(true);
		expect(screen.getByRole("textbox")).toBe(input);
		expect(input.value).toBe("draft");
	});

	it("checks the current reduced motion preference on every return", () => {
		const root = document.documentElement;
		const original = root.dataset.reduceMotion;
		try {
			root.dataset.reduceMotion = "on";
			const { container, rerender } = render(welcome(true));
			expect(container.querySelector("[data-intro]")).toBeNull();
			rerender(welcome(false));
			root.dataset.reduceMotion = "off";
			rerender(welcome(true));
			expect(container.querySelector("[data-intro]")).not.toBeNull();
		} finally {
			if (original === undefined) delete root.dataset.reduceMotion;
			else root.dataset.reduceMotion = original;
		}
	});

	it("waits for startup reveal before enabling data-intro and finishing the intro window", () => {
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
			const { container, rerender } = render(welcome(false));
			const section = container.querySelector("section.inno-chat-welcome-section");
			expect(section?.hasAttribute("data-intro")).toBe(false);

			// Waiting behind a startup overlay must not consume the 1500ms intro timer.
			act(() => {
				vi.advanceTimersByTime(2000);
			});
			expect(section?.hasAttribute("data-intro")).toBe(false);

			rerender(welcome(true));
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
			<ChatWelcome busyBlocker={null} composer={null} wsError="" organizerOpen organizer={<div data-testid="organizer" />} />,
		);
		const organizerWrapper = container.querySelector(".inno-stable-scroll");
		expect(organizerWrapper?.className).toContain("[container-type:inline-size]");
		expect(organizerWrapper?.className).toContain("[container-name:welcome]");
		expect(container.querySelector(".inno-welcome-glide-orb")).toBeNull();
	});

	it("renders the isolated welcome glow orb leaf node outside organizer mode", () => {
		const { container } = render(
			<ChatWelcome busyBlocker={null} composer={null} wsError="" />,
		);
		const orb = container.querySelector(".inno-chat-welcome-section > .inno-welcome-glide-orb");
		expect(orb).not.toBeNull();
		expect(orb?.childElementCount).toBe(0);
	});

	it("renders intact IA mark and highlighted greeting underline parts without sheen overlays", () => {
		const { container } = render(
			<ChatWelcome busyBlocker={null} composer={null} wsError="" />,
		);
		expect(container.querySelector(".inno-welcome-mark-stroke")).not.toBeNull();
		expect(container.querySelector(".inno-welcome-mark-facet")).not.toBeNull();
		expect(container.querySelector(".inno-welcome-mark-star")).not.toBeNull();
		expect(container.querySelector(".inno-welcome-accent-stroke")).not.toBeNull();
		expect(container.querySelector(".inno-welcome-mark-sheen")).toBeNull();
		expect(container.querySelector(".inno-welcome-accent-sheen")).toBeNull();
	});
});
