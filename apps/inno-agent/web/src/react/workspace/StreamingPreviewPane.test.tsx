// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StreamingWorkspacePreview } from "../../stores/workspace-store.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { StreamingPreviewPane } from "./WorkspacePreviewPanes.js";

vi.mock("react-i18next", () => {
	const t = (_key: string, fallback?: string) => (typeof fallback === "string" ? fallback : _key);
	return { useTranslation: () => ({ t }) };
});

function makePreview(overrides: Partial<StreamingWorkspacePreview> = {}): StreamingWorkspacePreview {
	return {
		id: "tool-1",
		title: "正在写入 index.html",
		path: "index.html",
		language: "html",
		stage: "正在生成内容",
		content: "<div>\n    <span>hello</span>\n</div>",
		status: "streaming",
		source: "tool",
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

describe("StreamingPreviewPane", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("uses the unified single-row WorkspaceFileBar without repeating the tab title or rendering a sticky hint banner", () => {
		const { container } = render(<StreamingPreviewPane preview={makePreview()} sidebarOpen={false} />);

		const fileBar = container.querySelector<HTMLElement>(".inno-workspace-filebar");
		expect(fileBar).toBeTruthy();
		expect(within(fileBar!).getByText("正在生成内容")).toBeTruthy();
		expect(within(fileBar!).getByText("3 行")).toBeTruthy();
		expect(within(fileBar!).queryByText("正在写入 index.html")).toBeNull();
		expect(screen.queryByText(/长内容正在右侧生成/)).toBeNull();

		const scrollBox = container.querySelector<HTMLElement>(".workspace-scroll.inno-scroll-edge-fade");
		expect(scrollBox).toBeTruthy();
	});

	it("keeps the title visible for assistant previews without a file path", () => {
		const { container } = render(
			<StreamingPreviewPane
				preview={makePreview({ path: undefined, title: "Generated summary", source: "assistant", stage: undefined })}
				sidebarOpen={false}
			/>,
		);
		const fileBar = container.querySelector<HTMLElement>(".inno-workspace-filebar")!;
		expect(within(fileBar).getByText("Generated summary")).toBeTruthy();
		expect(within(fileBar).getByText("正在生成")).toBeTruthy();
	});

	it("renders code with line numbers and preserved indentation by default, and toggles wrap mode cleanly", () => {
		const { container } = render(<StreamingPreviewPane preview={makePreview()} sidebarOpen={false} />);

		const codePre = container.querySelector<HTMLElement>("pre.whitespace-pre");
		expect(codePre).toBeTruthy();
		expect(codePre!.textContent).toContain("<span>hello</span>");

		const gutterPre = container.querySelector<HTMLElement>("[aria-hidden='true'] > pre");
		expect(gutterPre?.textContent).toBe("1\n2\n3");

		const wrapButton = screen.getByRole("button", { name: "自动换行" });
		expect(wrapButton.getAttribute("aria-pressed")).toBe("false");

		fireEvent.click(wrapButton);
		expect(wrapButton.getAttribute("aria-pressed")).toBe("true");
		expect(container.querySelector("pre.whitespace-pre")).toBeNull();
		expect(container.querySelectorAll(".whitespace-pre-wrap")).toHaveLength(3);
	});

	it("pauses auto-follow when the user scrolls up and resumes when scrolled back to bottom", () => {
		vi.useFakeTimers();
		try {
			const { container, rerender } = render(<StreamingPreviewPane preview={makePreview()} sidebarOpen={false} />);
			const scrollBox = container.querySelector<HTMLElement>(".workspace-scroll")!;
			let scrollHeight = 400;
			Object.defineProperty(scrollBox, "scrollHeight", { configurable: true, get: () => scrollHeight });
			Object.defineProperty(scrollBox, "clientHeight", { configurable: true, value: 200 });
			scrollBox.scrollTop = 200;

			// User scrolls up away from bottom
			scrollBox.scrollTop = 40;
			fireEvent.scroll(scrollBox);

			scrollHeight = 520;
			rerender(<StreamingPreviewPane preview={makePreview({ content: "<div>\n  <span>1</span>\n  <span>2</span>\n</div>" })} sidebarOpen={false} />);
			vi.advanceTimersByTime(150);
			expect(scrollBox.scrollTop).toBe(40);

			// User scrolls back near bottom
			scrollBox.scrollTop = 310;
			fireEvent.scroll(scrollBox);

			scrollHeight = 640;
			rerender(<StreamingPreviewPane preview={makePreview({ content: "<div>\n  <span>1</span>\n  <span>2</span>\n  <span>3</span>\n</div>" })} sidebarOpen={false} />);
			vi.advanceTimersByTime(150);
			expect(scrollBox.scrollTop).toBe(640);
		} finally {
			vi.useRealTimers();
		}
	});
});
