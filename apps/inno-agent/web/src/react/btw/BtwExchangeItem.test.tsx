// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { BtwExchange } from "../../types/btw.js";
import { BtwExchangeItem } from "./BtwExchangeItem.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string, options?: Record<string, unknown>) =>
			(fallback ?? _key).replace(/\{\{(\w+)\}\}/g, (match, name: string) => String(options?.[name] ?? match)),
	}),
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
});

describe("BtwExchangeItem", () => {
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
