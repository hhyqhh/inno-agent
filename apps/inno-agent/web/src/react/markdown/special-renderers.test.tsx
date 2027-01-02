// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string) => fallback ?? _key,
	}),
}));

const recoveryMocks = vi.hoisted(() => ({
	recover: vi.fn<(error: unknown) => boolean>(() => false),
}));

vi.mock("../../utils/dynamic-import-recovery.js", async () => {
	const actual = await vi.importActual<typeof import("../../utils/dynamic-import-recovery.js")>("../../utils/dynamic-import-recovery.js");
	return {
		...actual,
		recoverFromDynamicImportError: recoveryMocks.recover,
	};
});

// A renderer chunk can reject after Streamdown has already committed the
// message. Keep this test isolated from the real artifact implementation so
// the per-block boundary is exercised rather than the preview itself.
const artifactMocks = vi.hoisted(() => ({
	error: () => new Error("simulated artifact chunk failure"),
}));

vi.mock("./ArtifactRenderers.js", () => ({
	HtmlArtifactRenderer: () => { throw artifactMocks.error(); },
}));

const openUiMocks = vi.hoisted(() => ({ failed: true }));
vi.mock("./openui/OpenUILangCardRenderer.js", () => ({
	OpenUILangCardRenderer: () => {
		if (openUiMocks.failed) throw new Error("simulated OpenUI load failure");
		return <span>已恢复交互界面</span>;
	},
}));

vi.mock("./EnhancedCodeRenderer.js", () => ({
	EnhancedCodeRenderer: () => { throw new Error("simulated cold-start code renderer failure"); },
}));

import { MarkdownArtifact } from "../MarkdownArtifact.js";

afterEach(() => {
	cleanup();
	recoveryMocks.recover.mockReset();
	recoveryMocks.recover.mockReturnValue(false);
	artifactMocks.error = () => new Error("simulated artifact chunk failure");
	vi.restoreAllMocks();
});

describe("special markdown renderer failures", () => {
	it("retries a failed OpenUI preview in the same frame without dumping the program", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const partial = '前文\n\n```openui-lang\nroot = Col([Text("测试")])';
		const view = render(<MarkdownArtifact content={partial} streaming />);
		const frame = view.container.querySelector("[data-inno-openui-card]");
		await waitFor(() => expect(recoveryMocks.recover).toHaveBeenCalled());
		expect(frame?.querySelector("pre")).toBeNull();
		view.rerender(<MarkdownArtifact content={partial + "\n```"} />);
		const retry = await view.findByLabelText("重试预览");
		expect(frame?.querySelector("pre")).toBeNull();
		expect(view.container.textContent).toContain("前文");
		openUiMocks.failed = false;
		fireEvent.click(retry);
		await waitFor(() => expect(frame?.textContent).toContain("已恢复交互界面"));
	});

	it("keeps surrounding Markdown when the generic code renderer fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const source = [
			"前置文本仍然可见。",
			"",
			"```python",
			"print(1)",
			"```",
			"",
			"后置文本仍然可见。",
		].join("\n");

		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector(".inno-markdown-code-fallback")?.textContent).toContain("print(1)");
		});
		expect(container.textContent).toContain("前置文本仍然可见。");
		expect(container.textContent).toContain("后置文本仍然可见。");
		expect(container.querySelector(".inno-markdown > pre")).toBeNull();
		expect(error).toHaveBeenCalled();
	});

	it("keeps the rest of the message and shows HTML source when its renderer fails", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const source = [
			"前置文本仍然可见。",
			"",
			"```html",
			"<!doctype html><html><body><h1>故障回退</h1></body></html>",
			"```",
			"",
			"后置文本仍然可见。",
		].join("\n");

		const { container } = render(<MarkdownArtifact content={source} />);

		// Suspense should show only the preview loading surface. Source is a
		// recovery path for a failed renderer, not a transient first paint.
		expect(container.querySelector('[data-inno-source-fallback]')).toBeNull();

		await waitFor(() => {
			expect(container.querySelector('[data-inno-content-block="artifact"]')).not.toBeNull();
		});
		await waitFor(() => expect(error).toHaveBeenCalled());

		expect(container.textContent).toContain("前置文本仍然可见。");
		expect(container.textContent).toContain("后置文本仍然可见。");
		expect(container.textContent).toContain("预览加载失败，已展示源码");
		expect(container.textContent).not.toContain("正在加载预览");
		expect(container.querySelector('button[aria-label="重试预览"]')).not.toBeNull();
		expect(container.querySelector('[data-inno-source-fallback]')?.textContent).toContain("故障回退");
		expect(container.querySelector(".inno-markdown > pre")).toBeNull();
		expect(error).toHaveBeenCalled();
	});

	it("survives a renderer failure while the fence flips from streaming to complete", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const incomplete = ["前置文本仍然可见。", "", "```html", "<h1>故障回退</h1>", ""].join("\n");
		const complete = `${incomplete}\`\`\``;

		const { container, rerender } = render(<MarkdownArtifact content={incomplete} streaming />);
		// The renderer fails while the fence is still open, so the boundary
		// fallback renders its streaming (early-return) branch first.
		await waitFor(() => expect(error).toHaveBeenCalled());

		// Closing the fence flips isIncomplete on the same fallback instance.
		// A hook-order violation here would escalate to the outer boundary
		// and degrade the whole message to plain text.
		rerender(<MarkdownArtifact content={complete} streaming />);
		await waitFor(() => {
			expect(container.querySelector('[data-inno-source-fallback]')?.textContent).toContain("故障回退");
		});
		expect(container.textContent).toContain("前置文本仍然可见。");
		expect(container.querySelector(".inno-markdown > pre")).toBeNull();
	});

	it("suppresses the source fallback flash while reloading a stale dynamic-import chunk", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		artifactMocks.error = () => new TypeError("Failed to fetch dynamically imported module: /assets/OpenUILangCardRenderer-old.js");
		recoveryMocks.recover.mockReturnValue(true);

		const source = [
			"前置文本仍然可见。",
			"",
			"```html",
			"<h1>不应该闪出源码</h1>",
			"```",
		].join("\n");

		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => expect(recoveryMocks.recover).toHaveBeenCalledTimes(1));
		expect(container.querySelector("[data-inno-source-fallback]")).toBeNull();
		expect(container.textContent).not.toContain("不应该闪出源码");
		expect(container.textContent).not.toContain("预览加载失败");
		expect(container.textContent).toContain("前置文本仍然可见。");
		expect(error).toHaveBeenCalled();
	});

	it("restores the source fallback when dynamic-import reload is suppressed by cooldown", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		artifactMocks.error = () => new TypeError("Failed to fetch dynamically imported module: /assets/OpenUILangCardRenderer-old.js");
		recoveryMocks.recover.mockReturnValue(false);

		const source = [
			"```html",
			"<h1>冷却期兜底源码</h1>",
			"```",
		].join("\n");

		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => expect(recoveryMocks.recover).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(container.querySelector("[data-inno-source-fallback]")?.textContent).toContain("冷却期兜底源码"));
		expect(error).toHaveBeenCalled();
	});
});
