import { act, cleanup, fireEvent, render as rawRender, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../ui/index.js";
import { ContextUsage, formatContextTokens, formatLatencyMs, formatTokensPerSec } from "./ContextUsage.js";
import { CONTEXT_USAGE_CACHE_STORAGE_KEY } from "./useContextUsage.js";
import { fetchSessionContextUsage, type SessionContextUsage } from "../../api/sessions.js";
vi.mock("../../api/sessions.js", () => ({ fetchSessionContextUsage: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, args?: Record<string, string>) => key === "contextUsage.summary"
	? `Context window:\n${args?.percent} used (${args?.remaining} left)\n${args?.amount} tokens used`
	: args?.amount ?? key }) }));
const fetchUsage = vi.mocked(fetchSessionContextUsage);
const data: SessionContextUsage = {
	sessionId: "s1", status: "ready", source: "sdk", tokens: 65700, contextWindow: 262144, percent: 25.1,
	breakdown: [{ id: "system", tokens: 1000, percent: 0.4 }, { id: "messages", tokens: 64700, percent: 24.7 }],
};
beforeEach(() => {
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
	window.localStorage.clear();
	fetchUsage.mockReset(); fetchUsage.mockResolvedValue(data);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const renderUsage = () => render(<ContextUsage sessionId="s1" streaming={false} revision="1" />);

describe("ContextUsage", () => {
	it("shows a tooltip and a portaled breakdown; restores focus on Escape", async () => {
		const { container } = renderUsage();
		const trigger = await screen.findByRole("button", { name: /25.1%/ });
		fireEvent.mouseEnter(trigger);
		const tooltip = screen.getByRole("tooltip");
		expect(tooltip.textContent).toBe("Context window:\n25.1% used (74.9% left)\n66k / 262k tokens used");
		expect(tooltip.style.width).toBe("240px");
		fireEvent.click(trigger);
		const panel = screen.getByRole("dialog");
		expect(container.contains(panel)).toBe(false);
		expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("25.1");
		expect(document.activeElement).toBe(screen.getByRole("button", { name: "contextUsage.close" }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(document.activeElement).toBe(trigger);
	});
	it("closes on outside click and on the close button", async () => {
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /25.1%/ });
		fireEvent.click(trigger); fireEvent.pointerDown(document.body);
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.click(trigger); fireEvent.click(screen.getByRole("button", { name: "contextUsage.close" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.queryByRole("tooltip")).toBeNull();
	});
	it("does not open a panel when usage is unavailable", async () => {
		fetchUsage.mockRejectedValue(new Error("offline"));
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /contextUsage.failed/ });
		fireEvent.mouseEnter(trigger);
		expect(screen.getByRole("tooltip").style.width).toBe("180px");
		fireEvent.click(trigger);
		expect(screen.queryByRole("dialog")).toBeNull();
	});
	it("retries while the selected session is still being activated", async () => {
		fetchUsage
			.mockResolvedValueOnce({ ...data, status: "inactive", tokens: null, contextWindow: null, percent: null, breakdown: [] })
			.mockResolvedValueOnce(data);
		renderUsage();
		await waitFor(() => expect(fetchUsage).toHaveBeenCalledTimes(2), { timeout: 1_500 });
		expect(await screen.findByRole("button", { name: /25.1%/ })).toBeTruthy();
	});
	it("waits for activation before requesting the selected session usage", async () => {
		const { rerender } = render(<ContextUsage sessionId="s1" streaming={false} revision="1" activating />);
		expect(fetchUsage).not.toHaveBeenCalled();
		rerender(<ContextUsage sessionId="s1" streaming={false} revision="2" activating={false} />);
		expect(await screen.findByRole("button", { name: /25.1%/ })).toBeTruthy();
		expect(fetchUsage).toHaveBeenCalledTimes(1);
	});
	it("restores only the cached summary and fetches details before opening", async () => {
		window.localStorage.setItem(CONTEXT_USAGE_CACHE_STORAGE_KEY, JSON.stringify({
			s1: { sessionId: "s1", status: "ready", source: "sdk", tokens: 65700, contextWindow: 262144, percent: 25.1, updatedAt: Date.now() },
		}));
		let finish!: (value: SessionContextUsage) => void;
		fetchUsage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
		renderUsage();
		const trigger = screen.getByRole("button", { name: /25.1%/ });
		fireEvent.click(trigger);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect((JSON.parse(window.localStorage.getItem(CONTEXT_USAGE_CACHE_STORAGE_KEY) ?? "{}").s1 as Record<string, unknown>).breakdown).toBeUndefined();
		await act(async () => { finish(data); });
		expect(await screen.findByRole("dialog")).toBeTruthy();
		const cached = (JSON.parse(window.localStorage.getItem(CONTEXT_USAGE_CACHE_STORAGE_KEY) ?? "{}").s1 as Record<string, unknown>);
		expect(cached.tokens).toBe(65700);
		expect(cached.breakdown).toBeUndefined();
	});
	it("keeps the cached summary while the target session is inactive", async () => {
		window.localStorage.setItem(CONTEXT_USAGE_CACHE_STORAGE_KEY, JSON.stringify({
			s1: { sessionId: "s1", status: "ready", source: "sdk", tokens: 65700, contextWindow: 262144, percent: 25.1, updatedAt: Date.now() },
		}));
		fetchUsage.mockResolvedValue({ sessionId: "s1", status: "inactive", source: "sdk", tokens: null, contextWindow: null, percent: null, breakdown: [] });
		renderUsage();
		expect(await screen.findByRole("button", { name: /25.1%/ })).toBeTruthy();
	});
	it("keeps compaction unknown and clamps the ring but not the actual percentage", async () => {
		fetchUsage.mockResolvedValue({ ...data, status: "pending", tokens: null, percent: null, breakdown: [] });
		const { unmount } = renderUsage();
		fireEvent.click(await screen.findByRole("button", { name: /contextUsage.pending/ }));
		expect(screen.queryByRole("dialog")).toBeNull();
		unmount();
		fetchUsage.mockResolvedValue({ ...data, percent: 120 });
		renderUsage();
		fireEvent.click(await screen.findByRole("button", { name: /120%/ }));
		expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("100");
		expect(screen.getByRole("dialog").textContent).toContain("120.0%");
	});
	it("aborts old requests and ignores late responses after switching sessions", async () => {
		let finish!: (value: SessionContextUsage) => void;
		fetchUsage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
		const { rerender } = render(<ContextUsage key="s1" sessionId="s1" streaming={false} revision="1" />);
		const signal = fetchUsage.mock.calls[0][1];
		fetchUsage.mockResolvedValue({ ...data, sessionId: "s2", tokens: 100, percent: 0.1 });
		rerender(<ContextUsage key="s2" sessionId="s2" streaming={false} revision="1" />);
		expect(signal?.aborted).toBe(true);
		await screen.findByRole("button", { name: /0.1%/ });
		await act(async () => { finish(data); });
		expect(screen.queryByRole("button", { name: /25.1%/ })).toBeNull();
	});
	it("refreshes at turn completion and rejects mismatched session data", async () => {
		const { rerender } = renderUsage();
		await screen.findByRole("button", { name: /25.1%/ });
		fetchUsage.mockResolvedValue({ ...data, sessionId: "wrong" });
		rerender(<ContextUsage key="s2" sessionId="s2" streaming={false} revision="2" />);
		await waitFor(() => expect(screen.getByRole("button").getAttribute("aria-label")).toContain("contextUsage.failed"));
	});
	it("centers the breakdown panel horizontally over the trigger icon", async () => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
		Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /25.1%/ });
		vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
			left: 500, right: 536, top: 700, bottom: 736, width: 36, height: 36, x: 500, y: 700, toJSON: () => ({}),
		});
		fireEvent.click(trigger);
		const panel = screen.getByRole("dialog");
		// Trigger center = 518, panel width = 336 => left = 518 - 168 = 350.
		expect(panel.style.left).toBe("350px");
	});
	it("delays hover hint under production TooltipProvider and cancels on leave", async () => {
		vi.useFakeTimers();
		rawRender(
			<TooltipProvider delayDuration={220} skipDelayDuration={0}>
				<ContextUsage sessionId="s1" streaming={false} revision="1" />
			</TooltipProvider>,
		);
		await act(async () => { await Promise.resolve(); });
		const trigger = screen.getByRole("button", { name: /25.1%/ });
		fireEvent.mouseEnter(trigger);
		act(() => { vi.advanceTimersByTime(250); });
		expect(screen.queryByRole("tooltip")).toBeNull();
		fireEvent.mouseLeave(trigger);
		act(() => { vi.advanceTimersByTime(300); });
		expect(screen.queryByRole("tooltip")).toBeNull();

		fireEvent.mouseEnter(trigger);
		act(() => { vi.advanceTimersByTime(380); });
		expect(screen.getByRole("tooltip")).toBeTruthy();
	});
	it("formats tokens, latency and throughput", () => {
		expect(formatContextTokens(262144)).toBe("262.1K");
		expect(formatContextTokens(2000000)).toBe("2.0M");
		expect(formatContextTokens(0)).toBe("0");
		expect(formatLatencyMs(640)).toBe("640ms");
		expect(formatLatencyMs(1250)).toBe("1.25s");
		expect(formatLatencyMs(1200)).toBe("1.2s");
		expect(formatLatencyMs(12340)).toBe("12.3s");
		expect(formatTokensPerSec(62.44)).toBe("62.4");
		expect(formatTokensPerSec(148.6)).toBe("149");
	});
	it("renders cache hit, throughput, TTFT and cumulative cards when telemetry is available", async () => {
		fetchUsage.mockResolvedValue({
			...data,
			cache: {
				hitPercent: 88.4,
				latestHitPercent: 94.1,
				readTokens: 128400,
				writeTokens: 14200,
				inputTokens: 6100,
				outputTokens: 6200,
				turns: 4,
			},
			speed: {
				latestTokensPerSec: 62.4,
				avgTokensPerSec: 58.1,
				latestTtftMs: 1200,
				avgTtftMs: 1500,
				samples: 4,
			},
		});
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /25.1%/ });
		fireEvent.mouseEnter(trigger);
		expect(screen.getByRole("tooltip").querySelector(".inno-context-tooltip-perf")).toBeTruthy();
		fireEvent.click(trigger);
		const panel = screen.getByRole("dialog");
		expect(screen.getAllByRole("heading", { level: 3 }).map((el) => el.textContent)).toEqual([
			"contextUsage.title",
			"contextUsage.metrics.sectionTitle",
		]);
		expect(panel.textContent).toContain("88.4%");
		expect(panel.textContent).toContain("62.4");
		expect(panel.textContent).toContain("tok/s");
		expect(panel.textContent).toContain("1.2s");
		expect(panel.textContent).toContain("154.9K");
		expect(panel.querySelector('.inno-context-metric-row[data-tone="good"]')).toBeTruthy();
	});
	it("gracefully shows dash when provider does not report cache hit rate", async () => {
		fetchUsage.mockResolvedValue({
			...data,
			cache: {
				hitPercent: null,
				latestHitPercent: null,
				readTokens: 0,
				writeTokens: 0,
				inputTokens: 5000,
				outputTokens: 400,
				turns: 1,
			},
		});
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /25.1%/ });
		fireEvent.click(trigger);
		const panel = screen.getByRole("dialog");
		const cacheRow = panel.querySelector('.inno-context-metric-row[data-tone="muted"]');
		expect(cacheRow?.textContent).toContain("—");
		const cacheValues = cacheRow?.querySelector(".inno-context-metric-values");
		expect(cacheValues).toBeTruthy();
		fireEvent.pointerMove(cacheValues!);
		await waitFor(() => {
			expect(screen.getByRole("tooltip").textContent).toBe("contextUsage.metrics.noCacheReported");
		});
	});
	it("renders post-compaction estimates with tooltip hint and opens the full popover", async () => {
		fetchUsage.mockResolvedValue({
			...data,
			source: "estimated",
			postCompaction: true,
			tokens: 18500,
			percent: 7.1,
		});
		renderUsage();
		const trigger = await screen.findByRole("button", { name: /7.1%/ });
		fireEvent.mouseEnter(trigger);
		expect(screen.getByRole("tooltip").textContent).toContain("contextUsage.postCompactionTooltipHint");
		fireEvent.click(trigger);
		const panel = screen.getByRole("dialog");
		expect(panel.textContent).toContain("7.1%");
		expect(panel.textContent).toContain("contextUsage.postCompactionNote");
	});
});
