// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearNotices, NoticeHost } from "./ui/NoticeHost.js";
import { MarkdownArtifact } from "./MarkdownArtifact.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { isEnhancedCodeLanguage } from "./MarkdownRuntime.js";
import { useSettingsStore } from "../stores/settings-store.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string, vars?: Record<string, unknown>) => {
			const template = fallback ?? _key;
			if (!vars) return template;
			return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => String(vars[name] ?? match));
		},
	}),
}));

afterEach(cleanup);

describe("MarkdownArtifact", () => {
	it("renders the high-value response formats on one surface", async () => {
		const source = [
			"## 学习结果",
			"",
			"> [!NOTE]",
			"> 这是提示。",
			"",
			"| 项目 | 状态 |",
			"| --- | --- |",
			"| Markdown | 完成 |",
			"",
			"脚注说明[^1]。",
			"",
			"[^1]: 来自渲染测试。",
			"",
			"公式：\\(a^2+b^2=c^2\\)",
			"",
			"```typescript",
			"const ready = true;",
			"```",
		].join("\n");

		const { container, getByText } = render(<MarkdownArtifact content={source} />);

		expect(container.querySelector("h2")?.textContent).toBe("学习结果");
		expect(container.querySelector("table")?.textContent).toContain("Markdown");
		expect(container.querySelector(".markdown-alert")).not.toBeNull();
		expect(container.querySelector("[data-footnotes]")?.textContent).toContain("来自渲染测试");
		expect(container.querySelector(".katex")).not.toBeNull();
		expect(getByText("const ready = true;")).not.toBeNull();

		await waitFor(() => {
			expect(container.querySelector('[data-streamdown="code-block"]')).not.toBeNull();
		});
	});

	it("confirms copying Python code only after the clipboard write succeeds", async () => {
		const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		let finish!: () => void;
		const writeText = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
		try {
			const { getByRole, queryByText, findByText, unmount } = render(
				<><NoticeHost /><MarkdownArtifact content={"```python\nprint(1)\n```"} /></>,
			);
			fireEvent.click(getByRole("button", { name: "复制代码" }));
			expect(writeText).toHaveBeenCalledWith("print(1)\n");
			expect(queryByText("已复制到剪贴板")).toBeNull();
			finish();
			expect(await findByText("已复制到剪贴板")).toBeTruthy();
			unmount();
		} finally {
			clearNotices();
			if (previous) Object.defineProperty(navigator, "clipboard", previous);
			else Reflect.deleteProperty(navigator, "clipboard");
		}
	});

	it("renders a static Python fence with the final code block on first paint", () => {
		const { container } = render(<MarkdownArtifact content={["```python", "print(1)", "```"].join("\n")} />);

		expect(container.querySelector('[data-inno-code-block]')).not.toBeNull();
		expect(container.querySelector(".inno-markdown-code-fallback")).toBeNull();
	});

	it("opens only one tools menu for a fullscreen Mermaid diagram", async () => {
		const { getByRole } = render(<MarkdownArtifact content={"```mermaid\nflowchart LR\nA --> B\n```"} />);
		// The Mermaid renderer is a separate lazy chunk. A cold worktree must
		// finish importing it before this toolbar-interaction assertion.
		await waitFor(() => expect(getByRole("button", { name: "放大查看" })).not.toBeNull(), { timeout: 5_000 });
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		const dialog = getByRole("dialog", { name: "Mermaid 放大查看" });
		fireEvent.pointerDown(dialog.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!, { button: 0, pointerType: "mouse" });
		expect(document.querySelectorAll('[role="menu"]')).toHaveLength(1);
		expect(getByRole("menu").textContent).not.toContain("放大查看");
	});

	it("uses one language header in fullscreen, exposes direct actions, supports editing, and restores the inline code on exit", async () => {
		const { container, getByRole, queryByRole } = render(<MarkdownArtifact content={"```python\nprint(1)\n```"} />);
		await waitFor(() => expect(container.querySelector('[data-inno-code-block]')).not.toBeNull());
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		const dialog = getByRole("dialog", { name: "代码放大查看" });
		expect(dialog.className).toContain("inno-markdown-fullscreen--content");
		expect(dialog.querySelector(".inno-markdown-fullscreen-title")?.textContent).toBe("Python");
		expect(dialog.querySelector('[data-streamdown="code-block-header"]')).toBeNull();
		expect(dialog.querySelector('.inno-code-fullscreen [data-inno-code-body]')?.textContent).toContain("print(1)");
		expect(dialog.querySelector('button[aria-label="运行代码"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="编辑副本"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="自动换行"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="下载代码"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="更多"]')).toBeNull();

		// Fullscreen supports inline copy editing directly inside the modal.
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="编辑副本"]')!);
		const editor = dialog.querySelector<HTMLTextAreaElement>("textarea.inno-markdown-code-editor--fullscreen");
		expect(editor).not.toBeNull();
		fireEvent.change(editor!, { target: { value: "print(2)" } });
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="应用更改"]')!);
		expect(dialog.querySelector('.inno-code-fullscreen [data-inno-code-body]')?.textContent).toContain("print(2)");
		expect(dialog.querySelector('button[aria-label="恢复模型原文"]')).not.toBeNull();
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="恢复模型原文"]')!);
		expect(dialog.querySelector('.inno-code-fullscreen [data-inno-code-body]')?.textContent).toContain("print(1)");

		// Running code from fullscreen exits the modal so terminal output is visible.
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="运行代码"]')!);
		expect(queryByRole("dialog", { name: "代码放大查看" })).toBeNull();

		// Reopen and verify Escape & Exit button.
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(queryByRole("dialog", { name: "代码放大查看" })).toBeNull();
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		fireEvent.click(getByRole("dialog").querySelector<HTMLButtonElement>('button[aria-label="退出全屏"]')!);
		expect(container.querySelector('[data-streamdown="code-block-header"]')?.textContent).toContain("Python");
		expect(container.querySelector('[data-inno-code-body]')?.textContent).toContain("print(1)");
	});

	it("keeps an HTML artifact when it is followed by an SVG artifact", async () => {
		const source = [
			"这是两个独立的代码块，可以分别直接运行。",
			"",
			"**1. HTML：可点击计数按钮**",
			"",
			"```html",
			"<!DOCTYPE html>",
			"<html lang=\"zh\">",
			"<head>",
			"  <meta charset=\"UTF-8\" />",
			"  <title>计数器</title>",
			"  <style>body { display: flex; } button:hover { transform: translateY(-2px); }</style>",
			"</head>",
			"<body><div id=\"count\">0</div><button id=\"btn\">点我 +1</button>",
			"<script>document.getElementById('btn').addEventListener('click', () => {});</script>",
			"</body>",
			"</html>",
			"```",
			"",
			"**2. SVG：渐变圆与文字**",
			"",
			"```svg",
			"<svg width=\"300\" height=\"300\" viewBox=\"0 0 300 300\" xmlns=\"http://www.w3.org/2000/svg\">",
			"  <defs><linearGradient id=\"myGrad\"><stop offset=\"0%\" stop-color=\"#667eea\" /></linearGradient></defs>",
			"  <!-- 渐变圆 -->",
			"  <circle cx=\"150\" cy=\"150\" r=\"110\" fill=\"url(#myGrad)\" />",
			"  <!-- 圆内文字 -->",
			"  <text x=\"150\" y=\"150\">Hello</text>",
			"</svg>",
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector('[data-inno-artifact="html"] iframe')).not.toBeNull();
			expect(container.querySelector('[data-inno-artifact="svg"] iframe')).not.toBeNull();
		});
		expect(container.querySelector(".inno-markdown-code-fallback")).toBeNull();
	});

	it("renders raw gradient SVG with defs and text as an interactive SVG preview", async () => {
		const source = [
			"这是一个可直接保存为 `.svg` 的矢量图形文件：",
			"",
			'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300" viewBox="0 0 480 300" role="img" aria-label="渐变圆与文字">',
			"  <defs>",
			'    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">',
			'      <stop offset="0%" stop-color="#0f172a"/>',
			'      <stop offset="100%" stop-color="#1e3a8a"/>',
			"    </linearGradient>",
			'    <radialGradient id="circleGrad" cx="35%" cy="30%" r="75%">',
			'      <stop offset="0%" stop-color="#a5f3fc"/>',
			'      <stop offset="100%" stop-color="#6366f1"/>',
			"    </radialGradient>",
			"  </defs>",
			'  <rect width="480" height="300" rx="16" fill="url(#bgGrad)"/>',
			'  <circle cx="240" cy="132" r="72" fill="url(#circleGrad)"/>',
			'  <text x="240" y="140" text-anchor="middle" fill="#f8fafc">Inno</text>',
			"</svg>",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector('[data-inno-artifact="svg"] iframe')).not.toBeNull();
		});
		expect(container.querySelector('[data-inno-source-fallback]')).toBeNull();
	});

	it("routes a bare inline svg block to the svg artifact renderer", async () => {
		// Models sometimes emit raw <svg> without a fence; the sanitize schema
		// would strip defs/rect/text to an empty box, so the block is wrapped
		// into an ```svg fence before rendering.
		const source = [
			"这是本周天气的可视化 SVG：",
			"",
			"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 960 440\" width=\"100%\">",
			"  <defs><linearGradient id=\"tempBand\"><stop offset=\"0%\" stop-color=\"#fb923c\"/></linearGradient></defs>",
			"  <rect x=\"0\" y=\"0\" width=\"960\" height=\"440\" rx=\"16\" fill=\"#f8fafc\"/>",
			"  <text x=\"32\" y=\"40\" font-size=\"20\">上海未来一周天气</text>",
			"  <g stroke=\"#e2e8f0\"><line x1=\"90\" y1=\"100\" x2=\"870\" y2=\"100\"/></g>",
			"</svg>",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector('[data-inno-artifact="svg"] iframe')).not.toBeNull();
		});
		expect(container.querySelector(".inno-markdown-code-fallback")).toBeNull();
	});

	it("repairs an unfinished tail while tokens are still streaming", async () => {
		const { container } = render(<MarkdownArtifact content="正在生成 **重要内容" streaming />);

		await waitFor(() => {
			expect(container.querySelector('[data-streamdown="strong"]')?.textContent).toContain("重要内容");
			expect(container.textContent).not.toContain("**");
		});
	});

	it("animates a provider chunk by word instead of splitting every character", async () => {
		const { container } = render(<MarkdownArtifact content="Hello world" streaming />);

		await waitFor(() => {
			const animatedWords = Array.from(container.querySelectorAll("span[data-sd-animate]"))
				.map((node) => node.textContent);
			expect(animatedWords).toEqual(["Hello ", "world"]);
		});
	});

	it("does not mount executable raw elements from model output", () => {
		const { container } = render(
			<MarkdownArtifact content={'安全内容<script>window.__unsafe = true</script><iframe src="https://example.com"></iframe>'} />,
		);

		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("iframe")).toBeNull();
		expect(container.textContent).toContain("安全内容");
	});

	it("reuses a live HTML document when enlarging a preview and returns it on close", async () => {
		// jsdom has no state-preserving DOM move. Exercise the node lifecycle
		// here and verify iframe browsing-context retention in Chromium.
		const previous = Object.getOwnPropertyDescriptor(Element.prototype, "moveBefore");
		Object.defineProperty(Element.prototype, "moveBefore", {
			configurable: true,
			value(this: Element, node: Node, before: Node | null) { this.insertBefore(node, before); },
		});
		try {
			const source = ["```html", "<h1>Interactive</h1><script>window.n=1</script>", "```"].join("\n");
			const { container, getByRole, findByRole } = render(<MarkdownArtifact content={source} />);
			fireEvent.click(await findByRole("button", { name: "启用交互预览" }));
			const frame = container.querySelector("iframe")!;
			for (let i = 0; i < 2; i++) {
				fireEvent.click(getByRole("button", { name: "放大查看" }));
				const dialog = getByRole("dialog");
				expect(dialog.querySelector("iframe")).toBe(frame);
				expect(document.querySelectorAll("iframe")).toHaveLength(1);
				expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
				fireEvent.keyDown(document, { key: "Escape" });
				expect(container.querySelector("iframe")).toBe(frame);
			}
			fireEvent.click(getByRole("button", { name: "放大查看" }));
			const dialog = getByRole("dialog");
			fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="重置交互预览"]')!);
			expect(dialog.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
			fireEvent.click(dialog.querySelector<HTMLButtonElement>('[aria-label="查看源码"]')!);
			expect(document.querySelector("iframe")).toBeNull();
			fireEvent.click(dialog.querySelector<HTMLButtonElement>('[aria-label="预览"]')!);
			expect(dialog.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
			fireEvent.keyDown(document, { key: "Escape" });
			expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
		} finally {
			if (previous) Object.defineProperty(Element.prototype, "moveBefore", previous);
			else Reflect.deleteProperty(Element.prototype, "moveBefore");
		}
	});

	it("renders a completed HTML fence in a restricted artifact frame", async () => {
		const html = [
			"```html",
			"<!doctype html><html><head><title>课程卡片</title>",
			"<meta http-equiv=\"refresh\" content=\"0;url=https://example.com\"></head>",
			"<body><h1>你好</h1><script>window.parent.__unsafe = true</script></body></html>",
			"```",
		].join("\n");
		const { container, getByRole, queryByRole } = render(<MarkdownArtifact content={html} />);

		await waitFor(() => expect(container.querySelector('[data-inno-artifact="html"]')).not.toBeNull());
		const frame = container.querySelector<HTMLIFrameElement>("iframe");
		expect(frame).not.toBeNull();
		expect(frame?.getAttribute("sandbox")).toBe("");
		expect(frame?.getAttribute("srcdoc")).toContain("Content-Security-Policy");
		expect(frame?.getAttribute("srcdoc")).not.toContain("http-equiv=\"refresh\"");
		expect(container.textContent).toContain("课程卡片");
		expect(getByRole("radio", { name: "预览" }).textContent).toBe("预览");
		expect(getByRole("radio", { name: "查看源码" }).textContent).toBe("源码");
		expect(getByRole("radio", { name: "分屏查看" })).not.toBeNull();
		expect(getByRole("button", { name: "复制源码" }).querySelector(".inno-markdown-toolbar-button-label")).toBeNull();
		expect(getByRole("button", { name: "编辑副本" }).querySelector(".inno-markdown-toolbar-button-label")).toBeNull();
		expect(getByRole("button", { name: "放大查看" }).querySelector(".inno-markdown-toolbar-button-label")).toBeNull();
		expect(getByRole("button", { name: "更多" }).querySelector(".inno-markdown-toolbar-button-label")).toBeNull();
		const enableInteractiveButton = getByRole("button", { name: "启用交互预览" });
		expect(enableInteractiveButton.closest("[data-inno-markdown-toolbar]")).not.toBeNull();
		fireEvent.pointerMove(enableInteractiveButton, { clientX: 1, clientY: 1, pointerType: "mouse" });
		await waitFor(() => expect(getByRole("tooltip").textContent).toContain("受限沙盒"));
		fireEvent.click(enableInteractiveButton);
		expect(getByRole("button", { name: "重置交互预览" })).not.toBeNull();
		fireEvent.pointerDown(getByRole("button", { name: "更多" }), { button: 0, pointerType: "mouse" });
		expect(getByRole("menuitem", { name: "分屏查看" })).not.toBeNull();
		expect(queryByRole("menuitem", { name: "放大查看" })).toBeNull();
		expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
		expect(container.querySelector("iframe")?.getAttribute("srcdoc")).toContain("script-src 'unsafe-inline'");
		fireEvent.keyDown(document, { key: "Escape" });
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		const fullscreenDialog = getByRole("dialog");
		expect(fullscreenDialog.querySelector('button[aria-label="重置交互预览"]')).not.toBeNull();
		expect(fullscreenDialog.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
		fireEvent.click(fullscreenDialog.querySelector<HTMLButtonElement>('button[aria-label="退出全屏"]')!);
		fireEvent.click(getByRole("button", { name: "重置交互预览" }));
		expect(container.querySelector("iframe")?.getAttribute("sandbox")).toBe("");
	});

	it("keeps an unfinished HTML artifact in source mode while streaming", async () => {
		const { container } = render(<MarkdownArtifact content={'```html\n<html><body><h1>仍在生成'} streaming />);

		await waitFor(() => expect(container.querySelector('[data-inno-artifact="html"]')).not.toBeNull());
		expect(container.querySelector("iframe")).toBeNull();
		expect(container.textContent).toContain("生成中");
		expect(container.textContent).toContain("仍在生成");
	});

	it("switches a completed HTML artifact directly to preview", async () => {
		const openingFence = ["```html", "<!doctype html><html><body><h1>预览内容"].join("\n");
		const completedFence = `${openingFence}</h1></body></html>\n\`\`\``;
		const { container, rerender } = render(<MarkdownArtifact content={openingFence} streaming />);

		await waitFor(() => expect(container.querySelector('[data-inno-artifact="html"]')).not.toBeNull());
		rerender(<MarkdownArtifact content={completedFence} streaming />);

		expect(container.querySelector('[data-inno-artifact="html"] iframe')).not.toBeNull();
		expect(container.querySelector('[data-inno-artifact="html"] pre')).toBeNull();
	});

	it("routes the additional Cherry-style diagram languages to special views", async () => {
		const source = [
			"```svg",
			'<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" /></svg>',
			"```",
			"",
			"```echarts",
			'{"xAxis":{"type":"category","data":["A"]},"yAxis":{},"series":[{"type":"bar","data":[1]}]}',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector('[data-inno-artifact="svg"]')).not.toBeNull();
			expect(container.querySelector('[data-inno-artifact="echarts"]')).not.toBeNull();
		});
	});

	it("does not let the generic code renderer intercept Mermaid diagrams", () => {
		expect(isEnhancedCodeLanguage("mermaid")).toBe(false);
		expect(isEnhancedCodeLanguage("typescript")).toBe(true);
	});

	it("loads Mermaid without leaving the response behind a render-time suspension", async () => {
		const source = [
			"图示如下：",
			"",
			"```mermaid",
			"flowchart LR",
			"A[开始] --> B[完成]",
			"```",
			"",
			"图示结束。",
		].join("\n");
		const { container, getByRole } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => {
			expect(container.querySelector(".inno-mermaid-suspense-placeholder")).toBeNull();
			expect(container.querySelector("[data-inno-mermaid-preview]")).not.toBeNull();
			expect(getByRole("radio", { name: "图表" })).not.toBeNull();
			expect(getByRole("button", { name: "复制代码" })).not.toBeNull();
			expect(getByRole("button", { name: "重置视图" })).not.toBeNull();
		}, { timeout: 5000 });
		fireEvent.click(getByRole("radio", { name: "代码" }));
		expect(container.querySelector("[data-inno-mermaid-source]")).not.toBeNull();
		expect(getByRole("button", { name: "缩小" })).toHaveProperty("disabled", true);
		expect(getByRole("button", { name: "放大" })).toHaveProperty("disabled", true);
		expect(getByRole("button", { name: "重置视图" })).toHaveProperty("disabled", true);
		fireEvent.click(getByRole("radio", { name: "图表" }));
		expect(getByRole("button", { name: "缩小" })).toHaveProperty("disabled", false);
		expect(getByRole("button", { name: "放大" })).toHaveProperty("disabled", false);
		expect(container.textContent).toContain("图示如下");
		expect(container.textContent).toContain("图示结束");
		expect(container.querySelector(".inno-mermaid-suspense-placeholder")).toBeNull();

		// Like artifact and code cards, the outer Mermaid shell keeps no min-height so collapse reaches the header.
		const mermaidCard = container.querySelector<HTMLElement>("[data-inno-mermaid-preview]")!;
		expect(mermaidCard.className).not.toContain("min-h-[calc(");
		const collapseBtn = mermaidCard.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
		fireEvent.click(collapseBtn);
		expect(collapseBtn.getAttribute("aria-expanded")).toBe("false");
		expect(mermaidCard.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	});

	it("sanitizes SVG preview elements, event handlers, and external paint URLs", async () => {
		const source = [
			"```svg",
			'<svg viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><foreignObject><div>unsafe</div></foreignObject><circle cx="5" cy="5" r="4" fill="url(https://attacker.example/p)" /></svg>',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);
		await waitFor(() => expect(container.querySelector('[data-inno-artifact="svg"] iframe')).not.toBeNull());
		const srcdoc = container.querySelector<HTMLIFrameElement>('iframe')?.getAttribute("srcdoc") ?? "";
		expect(srcdoc).not.toContain("<script");
		expect(srcdoc).not.toContain("foreignObject");
		expect(srcdoc).not.toContain("onload");
		expect(srcdoc).not.toContain("attacker.example");
		expect(srcdoc).toContain("circle");
	});

	it("uses the shared error surface for invalid SVG instead of a bare SVG text fallback", async () => {
		const source = [
			"```svg",
			'<svg viewBox="0 0 10 10"><stop stop-color="#48db" stop-color="#48dbfb" /></svg>',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => expect(container.querySelector('[data-inno-preview-error="svg"]')).not.toBeNull());
		expect(container.querySelector(".inno-markdown-svg-preview-frame")).toBeNull();
		expect(container.querySelector(".inno-markdown-preview-status-icon")).not.toBeNull();
		expect(container.textContent).toContain("SVG 格式有误");
		expect(container.querySelector(".inno-markdown-preview-error")).toBeNull();
	});

	it("fits generated PlantUML SVGs to the available preview width", async () => {
		const generatedSvg = '<svg width="360" height="220" viewBox="0 0 360 220" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="220" /></svg>';
		const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
			ok: true,
			status: 200,
			text: async () => generatedSvg,
		} as Response);
		try {
			const source = ["```plantuml", "@startuml", "Alice -> Bob: hello", "@enduml", "```"].join("\n");
			const { container, getByRole } = render(<MarkdownArtifact content={source} />);

			// Must NOT transmit diagram source to public plantuml.com before explicit consent.
			await waitFor(() => expect(getByRole("button", { name: "发送并渲染 PlantUML" })).toBeTruthy());
			expect(fetchMock).not.toHaveBeenCalled();
			fireEvent.click(getByRole("button", { name: "发送并渲染 PlantUML" }));

			await waitFor(() => expect(container.querySelector('[data-inno-artifact="plantuml"] .inno-markdown-svg-preview')).not.toBeNull());
			const preview = container.querySelector<HTMLElement>('[data-inno-artifact="plantuml"] .inno-markdown-svg-preview')!;
			const frame = container.querySelector<HTMLIFrameElement>('[data-inno-artifact="plantuml"] iframe')!;
			expect(preview.style.width).toBe("min(100%, 480px)");
			expect(preview.style.aspectRatio).toBeTruthy();
			expect(frame.className).toContain("inno-markdown-svg-preview-frame");
			expect(frame.srcdoc).toContain("svg{display:block;width:100% !important;height:auto !important");
			expect(getByRole("button", { name: "缩小" })).toHaveProperty("disabled", false);
			expect(getByRole("button", { name: "放大" })).toHaveProperty("disabled", false);
			fireEvent.click(getByRole("button", { name: "放大" }));
			expect(frame.style.transform).toBe("scale(1.25)");
			expect(getByRole("button", { name: "重置视图" })).toHaveProperty("disabled", false);
			fireEvent.click(getByRole("button", { name: "重置视图" }));
			await waitFor(() => {
				const currentFrame = container.querySelector<HTMLIFrameElement>('[data-inno-artifact="plantuml"] iframe');
				expect(currentFrame).not.toBeNull();
				expect(currentFrame?.style.transform).toBe("");
			});
			// Unzoomed SVG previews must not hijack pointer drag so vertical chat scrolling stays natural.
			const panSurface = container.querySelector<HTMLElement>('[data-inno-artifact="plantuml"] .inno-markdown-svg-pan-surface')!;
			fireEvent.pointerDown(panSurface, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
			expect(panSurface.className).not.toContain("is-dragging");
			// Zoom in first, then verify drag panning and double-click reset.
			fireEvent.click(getByRole("button", { name: "放大" }));
			fireEvent.pointerDown(panSurface, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
			expect(panSurface.className).toContain("is-dragging");
			fireEvent.pointerMove(panSurface, { clientX: 140, clientY: 130, movementX: 40, movementY: 30 });
			await waitFor(() => expect(container.querySelector<HTMLIFrameElement>('[data-inno-artifact="plantuml"] iframe')?.style.transform).toMatch(/^translate3d\(40px,\s*30px,\s*0(?:px)?\)\s*scale\(1\.25\)$/));
			fireEvent.pointerUp(panSurface, { pointerId: 1, clientX: 140, clientY: 130 });
			fireEvent.doubleClick(panSurface);
			await waitFor(() => expect(container.querySelector<HTMLIFrameElement>('[data-inno-artifact="plantuml"] iframe')?.style.transform).toBe(""));
			fireEvent.click(getByRole("button", { name: "放大查看" }));
			const fullscreenDialog = getByRole("dialog");
			await waitFor(() => expect(fullscreenDialog.querySelector("iframe")).not.toBeNull());
			expect(fullscreenDialog.querySelector<HTMLElement>(".inno-markdown-svg-preview")?.style.aspectRatio).toBe("");
			expect(fullscreenDialog.querySelector<HTMLIFrameElement>("iframe")?.srcdoc).toContain("height:auto !important");
			fireEvent.click(fullscreenDialog.querySelector<HTMLButtonElement>('button[aria-label="退出全屏"]')!);
		} finally {
			fetchMock.mockRestore();
		}
	});

	it("adds zoom controls to inline SVG previews", async () => {
		const source = [
			"```svg",
			'<svg width="200" height="120" viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"><rect width="200" height="120" /></svg>',
			"```",
		].join("\n");
		const { container, getByRole } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => expect(container.querySelector('[data-inno-artifact="svg"] .inno-markdown-svg-preview-frame')).not.toBeNull());
		const frame = container.querySelector<HTMLIFrameElement>('[data-inno-artifact="svg"] iframe')!;
		fireEvent.click(getByRole("button", { name: "放大" }));
		expect(frame.style.transform).toBe("scale(1.25)");
		fireEvent.click(getByRole("button", { name: "缩小" }));
		expect(frame.style.transform).toBe("");
	});

	it("keeps prices as text by default and assigns collision-safe heading ids", () => {
		const { container } = render(<MarkdownArtifact content={["## 价格", "", "套餐是 $20，折扣后 $15。", "", "## 价格"].join("\n")} />);
		const headings = Array.from(container.querySelectorAll("h2"));
		expect(container.querySelector(".katex")).toBeNull();
		expect(container.textContent).toContain("$20");
		expect(headings[0]?.id).toMatch(/^inno-.+-价格$/);
		expect(headings[1]?.id).toMatch(/^inno-.+-价格-2$/);
	});

	it("shows source context and asks before opening an external link", async () => {
		const open = vi.spyOn(window, "open").mockImplementation(() => null);
		const { getByRole, getByText } = render(<MarkdownArtifact content="[参考来源](https://example.com/article)" />);
		const link = getByRole("link", { name: "参考来源" });
		fireEvent.pointerMove(link, { clientX: 1, clientY: 1, pointerType: "mouse" });
		await waitFor(() => expect(getByRole("tooltip").textContent).toContain("example.com"));
		fireEvent.click(link);
		expect(open).not.toHaveBeenCalled();
		expect(getByRole("dialog", { name: "打开外部链接确认" })).not.toBeNull();
		fireEvent.click(getByText("继续打开"));
		expect(open).toHaveBeenCalledWith("https://example.com/article", "_blank", "noopener,noreferrer");
		open.mockRestore();
	});

	it("adds rich-copy, Excel, and fullscreen actions to tables", async () => {
		const { getByRole, queryByRole } = render(<MarkdownArtifact content={["| 项目 | 状态 |", "| --- | --- |", "| 表格 | 完成 |"].join("\n")} />);
		const copyButton = getByRole("button", { name: "复制为富文本" });
		const moreButton = getByRole("button", { name: "更多" });
		expect(copyButton).not.toBeNull();
		expect(copyButton.getAttribute("aria-pressed")).toBeNull();
		expect(copyButton.getAttribute("title")).toBeNull();
		expect(moreButton.getAttribute("aria-haspopup")).toBe("menu");
		expect(moreButton.getAttribute("aria-expanded")).toBe("false");
		expect(queryByRole("menuitem", { name: "导出 Excel" })).toBeNull();
		fireEvent.pointerDown(moreButton, { button: 0, pointerType: "mouse" });
		await waitFor(() => expect(moreButton.getAttribute("aria-expanded")).toBe("true"));
		expect(getByRole("menuitem", { name: "导出 Excel" })).not.toBeNull();
		expect(getByRole("menuitem", { name: "放大查看表格" })).not.toBeNull();
		fireEvent.keyDown(document, { key: "Escape" });
		expect(queryByRole("menu")).toBeNull();
		fireEvent.pointerDown(moreButton, { button: 0, pointerType: "mouse" });
		fireEvent.click(getByRole("menuitem", { name: "放大查看表格" }));
		expect(getByRole("dialog", { name: "表格放大查看" })).not.toBeNull();
		expect(getByRole("dialog", { name: "表格放大查看" }).querySelector(".inno-markdown-toolbar-button-label")?.textContent).toBe("复制为富文本");
		expect(getByRole("dialog", { name: "表格放大查看" }).querySelector("[aria-label=\"退出全屏\"] .inno-markdown-toolbar-button-label")?.textContent).toBe("退出全屏");
		expect(document.body.style.overflow).toBe("hidden");
		fireEvent.keyDown(document, { key: "Escape" });
		expect(queryByRole("dialog", { name: "表格放大查看" })).toBeNull();
		expect(document.body.style.overflow).toBe("");
	});

	it("keeps content rendering while compact mode hides custom controls", async () => {
		const source = ["| 项目 | 状态 |", "| --- | --- |", "| 表格 | 完成 |", "", "```typescript", "const compact = true;", "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={source} compact />);
		await waitFor(() => expect(container.querySelector('[data-inno-content-block="code"]')).not.toBeNull());
		expect(container.querySelector('[data-inno-content-block="table"]')).not.toBeNull();
		expect(container.querySelector('[data-inno-content-block="table"] [data-inno-markdown-toolbar]')).toBeNull();
		expect(container.querySelector('[data-inno-content-block="code"] [data-inno-toolbar-button]')).toBeNull();
		expect(container.textContent).toContain("compact = true");
	});

	it("can opt in to single-dollar math without changing LaTeX delimiters", () => {
		const previous = useSettingsStore.getState().settings;
		useSettingsStore.setState({
			settings: { ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: true } } as typeof previous,
		});
		try {
			const { container } = render(<MarkdownArtifact content="变量 $x+1$，价格仍可由用户自行决定写法。" />);
			expect(container.querySelector(".katex")).not.toBeNull();
		} finally {
			useSettingsStore.setState({ settings: previous });
		}
	});

	it("renders numbered Markdown sources as compact citation badges", () => {
		const { getByRole } = render(<MarkdownArtifact content="结论来自资料 [1](https://example.com/source)。" />);
		const citation = getByRole("link", { name: "引用 1：example.com" });
		expect(citation.textContent).toBe("1");
		expect(citation.className).toContain("rounded-full");
	});

	it("avoids external favicon fetches on hover and disables non-http(s) link targets", () => {
		const { container, getByRole } = render(<MarkdownArtifact content={'[合法链接](https://example.com/ok) [危险](javascript:alert(1))'} />);
		const link = getByRole("link", { name: "合法链接" });
		fireEvent.mouseEnter(link);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
	});

	it("opens live split view with Cancel/Apply on artifact edit and mirrors controls in fullscreen", async () => {
		const source = ["```svg", '<svg width="100" height="80" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="40" r="30"/></svg>', "```"].join("\n");
		const { container, getByRole, queryByRole } = render(<MarkdownArtifact content={source} />);

		await waitFor(() => expect(container.querySelector('[data-inno-artifact="svg"] .inno-markdown-svg-preview-frame')).not.toBeNull());
		fireEvent.click(getByRole("button", { name: "编辑副本" }));

		expect(container.querySelector(".inno-markdown-artifact-split")).not.toBeNull();
		expect(getByRole("button", { name: "取消" })).not.toBeNull();
		expect(getByRole("button", { name: "应用更改" })).not.toBeNull();

		const editor = container.querySelector<HTMLTextAreaElement>("textarea.inno-markdown-artifact-editor")!;
		fireEvent.change(editor, { target: { value: "<svg></svg>" } });
		fireEvent.keyDown(editor, { key: "Escape" });
		expect(queryByRole("button", { name: "取消" })).toBeNull();
		expect(container.querySelector(".inno-markdown-artifact-split")).toBeNull();

		// Fullscreen header keeps preview/source/split/wrap/edit parity.
		fireEvent.click(getByRole("button", { name: "放大查看" }));
		const dialog = getByRole("dialog");
		expect(dialog.querySelector('button[aria-label="分屏查看"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="自动换行"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="编辑副本"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="下载源码"]')).not.toBeNull();
		expect(dialog.querySelector('button[aria-label="更多"]')).toBeNull();

		// Escape inside fullscreen edit cancels editing without closing fullscreen.
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('button[aria-label="编辑副本"]')!);
		const fullEditor = dialog.querySelector<HTMLTextAreaElement>("textarea.inno-markdown-artifact-editor")!;
		fireEvent.keyDown(fullEditor, { key: "Escape" });
		expect(queryByRole("dialog")).not.toBeNull();
		expect(dialog.querySelector("textarea.inno-markdown-artifact-editor")).toBeNull();
	});

	it("renders csv and md fenced blocks as previewable artifact cards without recursion", async () => {
		const csvContent = ["```csv", '表达式,输出,类型', '"a, b",1,"多行\n内容"', "```"].join("\n");
		const csvView = render(<MarkdownArtifact content={csvContent} />);
		await waitFor(() => expect(csvView.container.querySelector('[data-inno-artifact="csv"] table')).not.toBeNull());
		const table = csvView.container.querySelector('[data-inno-artifact="csv"] table')!;
		expect(table.textContent).toContain("表达式");
		expect(table.textContent).toContain("a, b");
		expect(csvView.container.querySelector('img[src="/content-card-icons/csv.svg"]')).not.toBeNull();

		// Whole-card collapse toggles the artifact body cleanly.
		const collapseBtn = csvView.container.querySelector<HTMLButtonElement>('[data-inno-artifact="csv"] button[aria-expanded]')!;
		fireEvent.click(collapseBtn);
		expect(collapseBtn.getAttribute("aria-expanded")).toBe("false");
		expect(csvView.container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");

		const mdContent = [
			"````markdown",
			"# 随堂笔记",
			"",
			"- **字符串** 与整数",
			"",
			"```md",
			"## 内嵌不递归",
			"```",
			"````",
		].join("\n");
		const mdView = render(<MarkdownArtifact content={mdContent} />);
		await waitFor(() => expect(mdView.container.querySelector('[data-inno-artifact="markdown"] h1')).not.toBeNull());
		expect(mdView.container.querySelector('[data-inno-artifact="markdown"] h1')?.textContent).toBe("随堂笔记");
		expect(mdView.container.querySelectorAll('[data-inno-artifact="markdown"]')).toHaveLength(1);
		expect(mdView.container.querySelector('img[src="/content-card-icons/md.svg"]')).not.toBeNull();
	});
});
