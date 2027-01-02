// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { MarkdownArtifact } from "./MarkdownArtifact.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string) => fallback ?? _key,
	}),
}));

afterEach(cleanup);

if (typeof Element !== "undefined" && !Element.prototype.scrollTo) {
	Element.prototype.scrollTo = () => { /* noop */ };
}

describe("code block header actions", () => {
	it("keeps the normal header compact with icon-only pills and leaves secondary tools in More", () => {
		const content = ["```typescript", "const ready = true;", "```"].join("\n");
		const { container, getByRole, queryByRole } = render(<MarkdownArtifact content={content} />);

		const header = container.querySelector('[data-streamdown="code-block-header"]');
		expect(header).not.toBeNull();
		expect(header?.textContent).toContain("TypeScript");
		const copyButton = header?.querySelector('button[aria-label="复制代码"]');
		expect(copyButton).not.toBeNull();
		expect(copyButton?.querySelector(".inno-markdown-toolbar-button-label")).toBeNull();
		expect(header?.querySelector('button[aria-label="运行代码"]')).toBeNull();
		const editButton = header?.querySelector('button[aria-label="编辑副本"]');
		expect(editButton).not.toBeNull();
		const fullscreenButton = header?.querySelector('button[aria-label="放大查看"]');
		expect(fullscreenButton).not.toBeNull();
		const moreButton = header?.querySelector('button[aria-label="更多"]');
		expect(moreButton).not.toBeNull();
		expect(moreButton?.querySelector(".inno-markdown-toolbar-button-label")).toBeNull();

		fireEvent.pointerDown(getByRole("button", { name: "更多" }), { button: 0, pointerType: "mouse" });
		expect(queryByRole("menuitem", { name: "编辑副本" })).toBeNull();
		expect(queryByRole("menuitem", { name: "放大查看" })).toBeNull();
		expect(getByRole("menuitem", { name: "自动换行" })).not.toBeNull();
		expect(queryByRole("menuitem", { name: "运行代码" })).toBeNull();
	});

	it("styles the Python card header with friendly title and pill-shaped blue Run action", () => {
		const { container, getByRole } = render(<MarkdownArtifact content={["```python", "print(1)", "```"].join("\n")} />);
		const header = container.querySelector('[data-streamdown="code-block-header"]');
		expect(header?.textContent).toContain("Python");
		const runButton = getByRole("button", { name: "运行代码" });
		expect(runButton.className).toContain("rounded-full");
		expect(runButton.className).toContain("inno-brand-button");
		expect(runButton.className).toContain("--inno-brand-btn-bg");
	});

	it("does not expose completion-only actions while a fence is streaming", async () => {
		const { container, queryByRole } = render(<MarkdownArtifact content={["```python", "print(1)"].join("\n")} streaming />);

		await waitFor(() => expect(container.querySelector('[data-streamdown="code-block-header"]')).not.toBeNull());
		expect(container.textContent).toContain("生成中");
		expect(queryByRole("button", { name: "运行代码" })).toBeNull();
		expect(queryByRole("button", { name: "更多" })).toBeNull();
	});

	it("gives an unlabelled ordinary fence the same title bar", async () => {
		const content = ["```", "1  338350", "2  338350", "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={content} />);

		const block = container.querySelector('[data-streamdown="code-block"]');
		await waitFor(() => expect(block).not.toBeNull());
		expect(block?.querySelector('[data-streamdown="code-block-header"]')).not.toBeNull();
		expect(block?.querySelector('[data-streamdown="code-block-header"] > span')?.textContent).toBe("");
		expect(block?.querySelector('[data-streamdown="code-block-copy-button"]')).not.toBeNull();
	});

	it("gives an unknown ordinary fence the same title bar", async () => {
		const content = ["```output", "1  338350", "2  338350", "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={content} />);

		const block = container.querySelector('[data-streamdown="code-block"]');
		await waitFor(() => expect(block).not.toBeNull());
		expect(block?.querySelector('[data-streamdown="code-block-header"]')).not.toBeNull();
		expect(block?.querySelector('[data-streamdown="code-block-header"] > span')?.textContent).toBe("output");
		expect(block?.querySelector('[data-streamdown="code-block-copy-button"]')).not.toBeNull();
	});

	it("renders txt fences through the synchronous enhanced code block renderer", () => {
		const content = ["```txt", "step 1: analyze", "step 2: draft", "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={content} />);

		expect(container.querySelector('[data-inno-code-block]')).not.toBeNull();
		expect(container.querySelector('[data-streamdown="code-block-header"]')?.textContent).toContain("纯文本");
	});

	it("defers syntax highlighting until a streaming code fence closes", async () => {
		const { code: codeHighlighter } = await import("@streamdown/code");
		const highlightSpy = vi.spyOn(codeHighlighter, "highlight");
		try {
			const { rerender } = render(<MarkdownArtifact content={["```typescript", "const n = 1;"].join("\n")} streaming />);
			expect(highlightSpy).not.toHaveBeenCalled();

			rerender(<MarkdownArtifact content={["```typescript", "const n = 1;", "```"].join("\n")} streaming />);
			await waitFor(() => expect(highlightSpy).toHaveBeenCalledTimes(1));
		} finally {
			highlightSpy.mockRestore();
		}
	});

	it("supports Cancel, Escape, and Ctrl/Cmd+Enter inside the copy editor", () => {
		const { container, getByRole, queryByRole } = render(<MarkdownArtifact content={["```python", "print(1)", "```"].join("\n")} />);
		fireEvent.click(getByRole("button", { name: "编辑副本" }));
		expect(getByRole("button", { name: "取消" })).not.toBeNull();
		expect(getByRole("button", { name: "应用更改" })).not.toBeNull();

		const editor = container.querySelector<HTMLTextAreaElement>("textarea.inno-markdown-code-editor")!;
		fireEvent.change(editor, { target: { value: "print(999)" } });
		fireEvent.click(getByRole("button", { name: "取消" }));
		expect(queryByRole("button", { name: "取消" })).toBeNull();
		expect(container.querySelector("[data-inno-code-body]")?.textContent).toContain("print(1)");

		fireEvent.click(getByRole("button", { name: "编辑副本" }));
		const editor2 = container.querySelector<HTMLTextAreaElement>("textarea.inno-markdown-code-editor")!;
		fireEvent.change(editor2, { target: { value: "print(42)" } });
		fireEvent.keyDown(editor2, { key: "Enter", ctrlKey: true });
		expect(container.querySelector("[data-inno-code-body]")?.textContent).toContain("print(42)");
	});

	it("shows bundled gradient icons, defaults txt to wrap, and collapses whole cards", () => {
		const content = ["```txt", "step 1: analyze", "step 2: draft", "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={content} />);
		const block = container.querySelector('[data-inno-code-block]')!;
		expect(block.getAttribute("data-wrap")).toBe("true");
		expect(block.querySelector('img[src="/content-card-icons/txt.svg"]')).not.toBeNull();

		const toggle = block.querySelector<HTMLButtonElement>('[data-streamdown="code-block-header"] button[aria-expanded]')!;
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(block.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");

		const unmapped = render(<MarkdownArtifact content={["```sql", "SELECT 1;", "```"].join("\n")} />);
		expect(unmapped.container.querySelector('[data-inno-code-block] img')).toBeNull();
	});

	it("folds long code blocks (>13 lines) to 9 lines and expands inline on demand", () => {
		const lines = Array.from({ length: 16 }, (_, idx) => `const line${idx + 1} = ${idx + 1};`);
		const { container, getByRole } = render(<MarkdownArtifact content={["```typescript", ...lines, "```"].join("\n")} />);
		const body = container.querySelector("[data-inno-code-body]")!;
		expect(body.textContent).toContain("line9");
		expect(body.textContent).not.toContain("line10");

		const expandBar = getByRole("button", { name: /展开剩余|expandRemainingLines/ });
		fireEvent.click(expandBar);
		expect(body.textContent).toContain("line16");
		expect(getByRole("button", { name: "收起长代码" })).not.toBeNull();

		fireEvent.click(getByRole("button", { name: "收起长代码" }));
		expect(body.textContent).not.toContain("line10");
	});
});
