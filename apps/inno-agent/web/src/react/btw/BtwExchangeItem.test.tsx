// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { askBtwStream, getBtwState } from "../../api/btw.js";
import { createBtwStore } from "../../stores/btw-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { BtwExchange } from "../../types/btw.js";
import { BtwExchangeItem } from "./BtwExchangeItem.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string, options?: Record<string, unknown>) =>
			(typeof fallback === "string" ? fallback : _key).replace(/\{\{(\w+)\}\}/g, (match, name: string) => String(options?.[name] ?? match)),
	}),
}));

vi.mock("../../api/btw.js", () => ({
	askBtwStream: vi.fn(),
	getBtwState: vi.fn(),
	saveBtwState: vi.fn(async () => undefined),
}));

vi.mock("../MarkdownArtifact.js", () => ({
	MarkdownArtifact: ({ content }: { content: string }) => <div>{content}</div>,
}));

beforeEach(() => {
	vi.stubGlobal("ResizeObserver", class {
		observe() {}
		disconnect() {}
	});
});

afterEach(() => {
	cleanup();
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe("BtwExchangeItem", () => {
	it.each([
		["done", "重新生成"],
		["error", "btw.retry"],
	] as const)("requests a new answer once when clicking a restored %s exchange", async (status, label) => {
		const store = createBtwStore();
		const exchange = { id: "prior", question: "历史问题", answer: status === "done" ? "原回答" : "", status };
		vi.mocked(getBtwState).mockResolvedValueOnce({
			session: {
				nextTabNumber: 2, activeTabId: "tab",
				tabs: [{ id: "tab", number: 1, draft: "", scrollTop: 0, exchanges: [exchange] }],
			},
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: true, minimized: false,
		});
		vi.mocked(askBtwStream).mockResolvedValue({ answer: "新回答" });
		await store.getState().hydrateSession("s1");
		render(
			<BtwExchangeItem
				exchange={store.getState().threadFor("s1")[0]}
				isDocked={false}
				pending={false}
				copiedQuestion={false}
				copiedAnswer={false}
				canBringBack={false}
				bringingBackBusy={false}
				isBringingBack={false}
				savingNoteBusy={false}
				isSavingNote={false}
				onCopy={vi.fn()}
				onRetry={id => void store.getState().retry("s1", "tab", id)}
				onBringBack={vi.fn()}
				onSaveAsNote={vi.fn()}
			/>,
		);
		const retry = screen.getByRole("button", { name: label });
		fireEvent.click(retry);
		fireEvent.click(retry);
		expect(askBtwStream).toHaveBeenCalledOnce();
		await waitFor(() => expect(store.getState().threadFor("s1")).toMatchObject([
			{ id: "prior", question: "历史问题", answer: "新回答", status: "done" },
		]));
	});

	it("passes taskProcessDisplay from useSettingsStore into AgentTraceTimeline", () => {
		const previousSettings = useSettingsStore.getState().settings;
		useSettingsStore.setState({
			settings: {
				...(previousSettings ?? {}),
				ui: {
					...(previousSettings?.ui ?? { theme: "light", closeBehavior: "ask", mathSingleDollar: false }),
					taskProcessDisplay: "expanded",
				},
			} as typeof previousSettings,
		});

		const exchange: BtwExchange = {
			id: "btw-1",
			question: "请检查源码",
			answer: "检查完成",
			status: "done",
			startedAt: "2026-04-06T00:00:00.000Z",
			finishedAt: "2026-04-06T00:00:02.000Z",
			traceSteps: [
				{ id: "tool:1", kind: "tool", status: "completed", title: "读取文件", toolName: "read" },
			],
		};

		render(
			<BtwExchangeItem
				exchange={exchange}
				isDocked={false}
				pending={false}
				copiedQuestion={false}
				copiedAnswer={false}
				canBringBack={false}
				bringingBackBusy={false}
				isBringingBack={false}
				savingNoteBusy={false}
				isSavingNote={false}
				onCopy={vi.fn()}
				onRetry={vi.fn()}
				onBringBack={vi.fn()}
				onSaveAsNote={vi.fn()}
			/>,
		);

		const toggle = screen.getByRole("button", { name: /收起工作过程/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
	});
});
