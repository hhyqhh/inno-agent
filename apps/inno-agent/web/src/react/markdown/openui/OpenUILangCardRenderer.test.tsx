// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chat-store.js";
import { usePluginsStore } from "../../../stores/plugins-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useThemeStore } from "../../../stores/theme-store.js";
import { useChatScroll } from "../../chat/useChatScroll.js";
import { AgentTraceTimeline } from "../../chat/AgentTraceTimeline.js";
import { MarkdownArtifact } from "../../MarkdownArtifact.js";
import type { GenerativeUiCapabilities, PluginDescriptor } from "../../../types/plugins.js";
import { generativeUiLibrary } from "./library.js";
import { OpenUILangCardRenderer, OpenUiErrorBoundary } from "./OpenUILangCardRenderer.js";
import { resetOpenUiFallbackAttemptsForTest } from "./OpenUiNotice.js";

function setCapabilities(capabilities: Partial<GenerativeUiCapabilities> = {}) {
	const resolved: GenerativeUiCapabilities = {
		htmlView: capabilities.htmlView === true,
		externalMedia: capabilities.externalMedia === true,
		forms: capabilities.forms === true,
	};
	const plugin: PluginDescriptor = {
		id: "generative-ui",
		category: "agent",
		runtimeKind: "agent-extension",
		enabled: true,
		restartRequired: false,
		activation: "immediate",
		tools: [],
		surfaces: ["openui-lang-fence"],
		source: {
			project: "OpenUI (@openuidev/intelligent-ui-library)",
			author: "Thesys",
			website: "https://github.com/thesysdev/openui",
			license: "MIT",
			version: "0.0.8",
		},
		config: { generativeUiCapabilities: resolved },
	};
	usePluginsStore.setState({ plugins: [plugin], hasLoaded: true, isLoading: false, error: "" });
}

const initialSend = useChatStore.getState().send;

beforeEach(() => {
	resetOpenUiFallbackAttemptsForTest();
	setCapabilities();
	useThemeStore.setState({ current: "light", preference: "light" });
	useSessionsStore.setState({ currentSessionId: "sess-test" });
	useChatStore.setState({ isSending: false, lastUserPrompt: "帮我演示一下梯度下降", send: initialSend });
});

afterEach(() => {
	cleanup();
	useChatStore.setState({ send: initialSend });
	vi.restoreAllMocks();
});

const PANEL = [
	"```openui-lang",
	"root = Col([title, slider, total])",
	"$budget = 300",
	'title = Title("预算计算器", "md")',
	'slider = Slider($budget, 0, 1000, 100, "每月预算（元）")',
	'total = Text("可买书本：" + @Round($budget / 60) + " 本")',
	"```",
].join("\n");

function card(container: HTMLElement): HTMLElement {
	const node = container.querySelector<HTMLElement>("[data-inno-openui-card]");
	if (!node) throw new Error("OpenUI card not rendered");
	return node;
}

describe("OpenUI Lang card renderer (intelligent-ui-library)", () => {
	it("uses intelligent-ui-library with safe defaults", () => {
		expect(generativeUiLibrary.root).toBe("Col");
		expect(generativeUiLibrary.components.Col).toBeDefined();
		expect(generativeUiLibrary.components.Flashcard).toBeDefined();
		expect(generativeUiLibrary.components.Svg).toBeDefined();
		expect(generativeUiLibrary.components.HtmlView).toBeUndefined();
		expect(generativeUiLibrary.components.Image).toBeUndefined();
		expect(generativeUiLibrary.components.Form).toBeUndefined();
	});

	it("renders a completed fence as a bare themed card, not an artifact", async () => {
		const { container } = render(<MarkdownArtifact content={PANEL} />);

		await waitFor(() => expect(card(container).textContent).toContain("预算计算器"));
		expect(card(container).textContent).toContain("每月预算（元）");
		expect(card(container).textContent).toContain("可买书本：5 本");
		expect(card(container).querySelector("[data-openui-intelligent-mode='light']")).not.toBeNull();
		expect(card(container).innerHTML).toContain("openui-intelligent-title--size-xl");

		// Bare inline card: no artifact header, switcher, or height cap.
		expect(container.querySelector("[data-inno-artifact]")).toBeNull();
		expect(card(container).querySelector(".inno-markdown-content-header")).toBeNull();
		expect(card(container).querySelector("pre")).toBeNull();
		expect(card(container).textContent).not.toContain("部分内容无法渲染");
	});

	it("follows light/dark theme changes via the scoped ThemeProvider", async () => {
		const { container } = render(<MarkdownArtifact content={PANEL} />);
		await waitFor(() => expect(card(container).querySelector("[data-openui-intelligent-mode='light']")).not.toBeNull());

		useThemeStore.setState({ current: "dark", preference: "dark" });
		await waitFor(() => expect(card(container).querySelector("[data-openui-intelligent-mode='dark']")).not.toBeNull());
	});

	it("keeps a compact toolbar below the card with all four actions visible", async () => {
		const { container } = render(<MarkdownArtifact content={PANEL} />);
		await waitFor(() => expect(card(container).textContent).toContain("预算计算器"));

		const node = card(container);
		const toolbar = node.querySelector<HTMLElement>('[role="toolbar"]');
		expect(toolbar).not.toBeNull();
		expect(toolbar?.className).not.toContain("absolute");
		expect(toolbar?.className).not.toContain("opacity-");
		expect(node.className).toContain("border-inno-border");
		expect(node.lastElementChild?.contains(toolbar)).toBe(true);
		expect(Array.from(toolbar?.querySelectorAll("button") ?? []).map((button) => button.getAttribute("aria-label"))).toEqual([
			"查看源码",
			"复制源码",
			"下载源码",
			"放大查看",
		]);
	});

	it("preserves inline card state across source/preview toggles using hidden", async () => {
		const { container } = render(<MarkdownArtifact content={PANEL} />);
		await waitFor(() => expect(card(container).textContent).toContain("预算计算器"));

		fireEvent.click(card(container).querySelector<HTMLButtonElement>('[aria-label="查看源码"]')!);
		expect(card(container).querySelector("pre")?.textContent).toContain('title = Title("预算计算器", "md")');
		expect(card(container).querySelector("[data-openui-intelligent-mode='light']")?.closest("[hidden]")).not.toBeNull();

		fireEvent.click(card(container).querySelector<HTMLButtonElement>('[aria-label="预览"]')!);
		await waitFor(() => expect(card(container).querySelector("pre")).toBeNull());
		expect(card(container).querySelector("[data-openui-intelligent-mode='light']")?.closest("[hidden]")).toBeNull();
		expect(card(container).textContent).toContain("可买书本：5 本");
	});

	it("fills in a read-only preview from real chunks and unlocks it when the fence closes", async () => {
		const lines = PANEL.split("\n");
		const view = render(<MarkdownArtifact content={lines.slice(0, 4).join("\n")} streaming />);
		const frame = card(view.container);
		await waitFor(() => expect(frame.textContent).toContain("预算计算器"));
		expect(frame.querySelector("input")).toBeNull();
		expect(frame.querySelector('[role="toolbar"]')).toBeNull();
		expect(frame.textContent).not.toContain("部分内容无法渲染");
		const title = frame.querySelector(".openui-intelligent-title");
		view.rerender(<MarkdownArtifact content={lines.slice(0, 5).join("\n")} streaming />);
		await waitFor(() => expect(frame.querySelector("input")?.closest("[inert]")).toBeTruthy());
		expect(frame.querySelector(".openui-intelligent-title")).toBe(title);
		view.rerender(<MarkdownArtifact content={lines.slice(0, -1).join("\n")} streaming />);
		await waitFor(() => expect(frame.textContent).toContain("可买书本：5 本"));
		expect(frame.querySelector('[aria-busy="true"]')).not.toBeNull();
		view.rerender(<MarkdownArtifact content={PANEL} streaming />);
		await waitFor(() => expect(frame.querySelector('[role="toolbar"]')).not.toBeNull());
		const slider = frame.querySelector("input")!;
		expect(slider.closest("[inert]")).toBeNull();
		fireEvent.change(slider, { target: { value: "600" } });
		expect(frame.textContent).toContain("可买书本：10 本");
	});

	it("previews resolved SVG shapes while delaying optional capabilities and repair actions", async () => {
		setCapabilities({ htmlView: true, externalMedia: true, forms: true });
		const send = vi.fn(async () => {});
		useChatStore.setState({ send });
		const content = [
			"```openui-lang",
			"root = Col([figure, view, image, form, missing])",
			'figure = Svg([Circle(10,10,5,"info")],"0 0 20 20","关键点")',
			'view = HtmlView("<p>hi</p>", 120, "Demo")',
			'image = Image("https://example.invalid/preview.png", "图片")',
			'form = Form([Button("提交", @ToAssistant("发送"))])',
		].join("\n");
		const view = render(<MarkdownArtifact content={content} streaming />);
		const frame = card(view.container);
		await waitFor(() => expect(frame.querySelector(".openui-intelligent-svg circle")).not.toBeNull());
		expect(frame.querySelector("iframe, img, form, pre, [role=toolbar]")).toBeNull();
		expect(frame.textContent).not.toContain("让 AI 修复");
		expect(frame.textContent).not.toContain("提交");
		expect(send).not.toHaveBeenCalled();
	});

	it("keeps unfinished cards inert without character animation", async () => {
		setCapabilities({ htmlView: true });
		const content = [
			"```openui-lang",
			'root = Col([Title("演示"), HtmlView("<p>hi</p>", 120, "Demo")])',
		].join("\n");
		const view = render(<MarkdownArtifact content={content} streaming animate={false} />);
		const frame = card(view.container);
		await waitFor(() => expect(frame.textContent).toContain("演示"));
		expect(frame.querySelector("iframe")).toBeNull();
		expect(frame.querySelector(".openui-intelligent-title")?.closest("[inert]")).toBeTruthy();
	});

	it("does not confuse stopping an unanimated partial card with closing the fence", async () => {
		const send = vi.fn(async () => {});
		useChatStore.setState({ send });
		const content = "```openui-lang\nroot = Col([])";
		const view = render(<MarkdownArtifact content={content} streaming animate={false} />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		view.rerender(<MarkdownArtifact content={content} animate={false} />);
		await waitFor(() => expect(card(view.container).textContent).toContain("这张交互卡片暂时无法显示"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(send).not.toHaveBeenCalled();
	});

	it("ends streaming in a retained timeline body and retries a failed closed card once", async () => {
		const send = vi.fn(async () => {});
		useChatStore.setState({ send, isSending: true });
		const partial = '```openui-lang\nroot = UnknownRoot("预算")';
		const view = render(<AgentTraceTimeline showText liveBodies isSending steps={[]} fallbackText={partial} />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		act(() => useChatStore.setState({ isSending: false }));
		view.rerender(<AgentTraceTimeline showText liveBodies steps={[]} fallbackText={partial + "\n```"} />);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
		expect(view.container.querySelector(".inno-markdown--streaming")).toBeNull();
	});

	it("settles an unfinished card when the live timeline stops without a closing marker", async () => {
		const content = PANEL.slice(0, -4);
		const timeline = (sending: boolean) => (
			<AgentTraceTimeline
				showText
				liveBodies
				isSending={sending}
				steps={[{ id: "answer", kind: "answer", title: "回答", status: sending ? "active" : "completed", text: content }]}
			/>
		);
		const view = render(timeline(true));
		await waitFor(() => expect(card(view.container).querySelector("input")?.closest("[inert]")).toBeTruthy());
		view.rerender(timeline(false));
		await waitFor(() => expect(card(view.container).querySelector('[role="toolbar"]')).not.toBeNull());
		expect(card(view.container).querySelector('[aria-busy="true"]')).toBeNull();
	});

	it("opens fullscreen with the current program and omits the toolbar while streaming", async () => {
		const { container } = render(<MarkdownArtifact content={PANEL} />);
		await waitFor(() => expect(card(container).textContent).toContain("预算计算器"));

		fireEvent.click(card(container).querySelector<HTMLButtonElement>('[aria-label="放大查看"]')!);
		const dialog = await waitFor(() => {
			const node = document.body.querySelector<HTMLElement>('[role="dialog"]');
			if (!node) throw new Error("dialog not opened");
			return node;
		});
		expect(dialog.className).toContain("inno-markdown-fullscreen--wide");
		expect(dialog.querySelector(".inno-markdown-fullscreen-body > .p-6")).not.toBeNull();
		expect(dialog.textContent).toContain("预算计算器");
		expect(dialog.querySelector("[data-openui-intelligent-mode='light']")).not.toBeNull();
		fireEvent.click(dialog.querySelector<HTMLButtonElement>('[aria-label="退出全屏"]')!);
		await waitFor(() => expect(document.body.querySelector('[role="dialog"]')).toBeNull());

		cleanup();
		setCapabilities({ htmlView: true });
		const partial = [
			"```openui-lang",
			"root = Col([title, view])",
			'title = Title("流式卡片", "md")',
			'view = HtmlView("<p>hi</p>", 120, "Demo")',
		].join("\n");
		const streaming = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(card(streaming.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		const streamingCard = card(streaming.container);
		expect(streamingCard.querySelector('[role="toolbar"]')).toBeNull();
		expect(streamingCard.textContent).toContain("正在生成卡片…");
		// Safe content paints before the fence closes. Embedded HTML must wait.
		await waitFor(() => expect(streamingCard.textContent).toContain("流式卡片"));
		expect(streamingCard.querySelector("[data-openui-intelligent-mode='light']")?.closest("[inert]")).not.toBeNull();
		expect(streamingCard.querySelector("iframe")).toBeNull();
		expect(streamingCard.querySelector(".opacity-75")).toBeNull();
		expect(streamingCard.textContent).not.toContain("部分内容无法渲染");
	});

	it("mounts HtmlView outside hidden (display: none) when a streamed card settles so canvas layout stays accurate", async () => {
		setCapabilities({ htmlView: true });
		const partial = [
			"```openui-lang",
			"root = Col([view])",
			'view = HtmlView("<canvas id=\'c\'></canvas>", 320, "Canvas Demo")',
		].join("\n");
		const closed = `${partial}\n\`\`\``;
		const { container, rerender } = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(card(container).querySelector('[aria-busy="true"]')).not.toBeNull());
		expect(card(container).querySelector("iframe")).toBeNull();

		rerender(<MarkdownArtifact content={closed} streaming={false} />);
		await waitFor(() => expect(card(container).querySelector("iframe")).not.toBeNull());
		const iframe = card(container).querySelector("iframe")!;
		expect(iframe.closest("[hidden]")).toBeNull();
		await waitFor(() => expect(card(container).querySelector('[aria-busy="true"]')).toBeNull());
		expect(iframe.closest("[hidden]")).toBeNull();
	});

	it("keeps a finished card interactive while a second card in the same turn is still building", async () => {
		const twoCards = [
			"```openui-lang",
			"root = Col([t1])",
			't1 = Title("第一张完成", "md")',
			"```",
			"",
			"说明文字",
			"",
			"```openui-lang",
			"root = Col([t2])",
			't2 = Title("第二张构建中", "md")',
		].join("\n");
		const { container, rerender } = render(<MarkdownArtifact content={twoCards} streaming />);
		await waitFor(() => {
			const cards = container.querySelectorAll<HTMLElement>("[data-inno-openui-card]");
			expect(cards.length).toBe(2);
			expect(cards[0].textContent).toContain("第一张完成");
			expect(cards[1].querySelector('[aria-busy="true"]')).not.toBeNull();
		});
		const cards = container.querySelectorAll<HTMLElement>("[data-inno-openui-card]");
		expect(cards[0].querySelector('[aria-busy="true"]')).toBeNull();
		expect(cards[0].querySelector("[data-openui-intelligent-mode='light']")?.closest("[hidden]")).toBeNull();
		expect(cards[0].querySelector('[role="toolbar"]')).not.toBeNull();
		expect(cards[1].querySelector('[aria-busy="true"]')).not.toBeNull();
		await waitFor(() => expect(cards[1].textContent).toContain("第二张构建中"));
		expect(cards[1].querySelector("[data-openui-intelligent-mode='light']")?.closest("[inert]")).not.toBeNull();
		expect(cards[1].textContent).toContain("正在生成卡片…");

		// Even if the second fence is missing its closing backticks, ending the turn settles it.
		rerender(<MarkdownArtifact content={twoCards} streaming={false} />);
		await waitFor(() => expect(container.querySelectorAll("[aria-busy='true']").length).toBe(0));
		const settledCards = container.querySelectorAll<HTMLElement>("[data-inno-openui-card]");
		expect(settledCards[1].textContent).toContain("第二张构建中");
		expect(settledCards[1].querySelector("[data-openui-intelligent-mode='light']")?.closest("[hidden]")).toBeNull();
		expect(settledCards[1].querySelector('[role="toolbar"]')).not.toBeNull();
	});

	it("builds light/dark OpenUI themes without Unknown theme key warnings", async () => {
		vi.resetModules();
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		const mod = await import("./theme.js");
		expect(mod.INNO_OPENUI_LIGHT_THEME).toBeDefined();
		expect(mod.INNO_OPENUI_DARK_THEME).toBeDefined();
		const unknownKeyWarns = warnSpy.mock.calls.filter((args) =>
			String(args[0] ?? "").includes("Unknown theme key"),
		);
		expect(unknownKeyWarns).toEqual([]);
	});

	it("blocks HtmlView, Image and Form when capabilities are off, and renders HtmlView/Form when opted in", async () => {
		const withHtml = [
			"```openui-lang",
			"root = Col([title, view])",
			'title = Title("沙盒演示", "md")',
			'view = HtmlView("<p>hi</p>", 120, "Demo")',
			"```",
		].join("\n");

		const blocked = render(<MarkdownArtifact content={withHtml} />);
		await waitFor(() => expect(card(blocked.container).textContent).toContain("部分内容无法渲染"));
		expect(card(blocked.container).querySelector("iframe")).toBeNull();
		cleanup();

		setCapabilities({ htmlView: true });
		const allowed = render(<MarkdownArtifact content={withHtml} />);
		await waitFor(() => expect(card(allowed.container).querySelector("iframe")).not.toBeNull());
		const iframe = card(allowed.container).querySelector("iframe")!;
		expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
		expect(iframe.getAttribute("referrerpolicy")).toBe("no-referrer");
		cleanup();

		const withForm = [
			"```openui-lang",
			"root = Col([form])",
			"$name = \"Alice\"",
			'form = Form([Input($name, "Name"), Button("Submit", @ToAssistant("Send profile"))])',
			"```",
		].join("\n");
		const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		setCapabilities({ forms: true });
		const formRender = render(<MarkdownArtifact content={withForm} />);
		await waitFor(() => expect(card(formRender.container).querySelector("button")).not.toBeNull());
		const submitBtn = Array.from(card(formRender.container).querySelectorAll("button"))
			.find((btn) => btn.textContent?.includes("Submit"));
		expect(submitBtn).toBeDefined();
		fireEvent.click(submitBtn!);
		await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
		expect(String(writeText.mock.calls[0]?.[0])).toContain("Send profile");
	});

	it("opens validated http(s) @OpenUrl links regardless of forms capability and never copies literal open_url", async () => {
		const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
		const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

		const linkCard = [
			"```openui-lang",
			"root = Col([okBtn, badJsBtn, badRelBtn])",
			'okBtn = Button("Open Docs", @OpenUrl("https://example.com/docs"))',
			'badJsBtn = Button("Bad JS", @OpenUrl("javascript:alert(1)"))',
			'badRelBtn = Button("Bad Rel", @OpenUrl("/api/config"))',
			"```",
		].join("\n");

		for (const forms of [false, true]) {
			cleanup();
			openSpy.mockClear();
			writeText.mockClear();
			setCapabilities({ forms });
			const view = render(<MarkdownArtifact content={linkCard} />);
			await waitFor(() => expect(card(view.container).querySelectorAll("button").length).toBeGreaterThanOrEqual(3));

			const findBtn = (label: string) => Array.from(card(view.container).querySelectorAll("button"))
				.find((btn) => btn.textContent?.includes(label));

			fireEvent.click(findBtn("Open Docs")!);
			expect(openSpy, `forms=${forms}`).toHaveBeenCalledTimes(1);
			expect(openSpy, `forms=${forms}`).toHaveBeenCalledWith("https://example.com/docs", "_blank", "noopener,noreferrer");

			fireEvent.click(findBtn("Bad JS")!);
			fireEvent.click(findBtn("Bad Rel")!);
			expect(openSpy, `forms=${forms}`).toHaveBeenCalledTimes(1);
			expect(writeText, `forms=${forms}`).not.toHaveBeenCalled();
		}

		// With forms disabled, @ToAssistant must never copy to clipboard or open a window.
		cleanup();
		openSpy.mockClear();
		writeText.mockClear();
		setCapabilities({ forms: false });
		const toAssistantCard = [
			"```openui-lang",
			"root = Col([btn])",
			'btn = Button("Ask AI", @ToAssistant("Hidden prompt"))',
			"```",
		].join("\n");
		const blockedView = render(<MarkdownArtifact content={toAssistantCard} />);
		await waitFor(() => expect(card(blockedView.container).textContent).toContain("Ask AI"));
		const askBtn = Array.from(card(blockedView.container).querySelectorAll("button"))
			.find((btn) => btn.textContent?.includes("Ask AI"));
		expect(askBtn).toBeDefined();
		fireEvent.click(askBtn!);
		expect(writeText).not.toHaveBeenCalled();
		expect(openSpy).not.toHaveBeenCalled();
	});

	it("shows a compact status in the same frame while no root has streamed yet", async () => {
		const { container } = render(<MarkdownArtifact content={'前置说明\n\n```openui-lang\ntitle = Title("预'} streaming />);
		await waitFor(() => expect(container.querySelector("[data-inno-openui-card]")).not.toBeNull());
		expect(card(container).querySelector('[aria-busy="true"]')).not.toBeNull();
		expect(card(container).querySelector('[role="status"].min-h-12')).not.toBeNull();
		expect(card(container).textContent).toContain("正在生成卡片…");
	});

	it("does not flash a code block as the language name arrives in chunks", async () => {
		const view = render(<MarkdownArtifact content={"说明\n\n```op"} streaming />);
		expect(view.container.querySelector("pre")).toBeNull();
		view.rerender(<MarkdownArtifact content={"说明\n\n```openui"} streaming />);
		const frame = card(view.container);
		for (const language of ["openui-", "openui-l", "openui-lan", "openui-lang"]) {
			view.rerender(<MarkdownArtifact content={`说明\n\n\`\`\`${language}`} streaming />);
			expect(card(view.container)).toBe(frame);
			expect(view.container.querySelector("pre")).toBeNull();
		}
		view.rerender(<MarkdownArtifact content={"```openui-l\nplain text\n```"} />);
		await waitFor(() => expect(view.container.querySelector("pre")?.textContent).toContain("plain text"));
		expect(view.container.querySelector("[data-inno-openui-card]")).toBeNull();
	});

	it("keeps a tall card in the same frame without scrolling back to its title on completion", async () => {
		function Conversation({ content, streaming }: { content: string; streaming: boolean }) {
			const { scrollRef, handleChatScroll } = useChatScroll({
				currentSessionId: "sess-test", isWelcome: false, isLoadingHistory: false, messageCount: 1, pendingQuestion: null,
			});
			return (
				<div ref={scrollRef} onScroll={handleChatScroll} data-testid="scroll">
					<div data-conversation-content><MarkdownArtifact content={content} streaming={streaming} /></div>
				</div>
			);
		}
		const view = render(<Conversation content={PANEL.slice(0, 38)} streaming />);
		const frame = card(view.container);
		const scroll = view.getByTestId("scroll");
		Object.defineProperties(scroll, {
			scrollHeight: { value: 1400 },
			clientHeight: { value: 500 },
			scrollTop: { value: 900, writable: true },
		});
		vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 500));
		vi.spyOn(frame, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 700 - scroll.scrollTop, 560, 680));
		view.rerender(<Conversation content={PANEL.slice(0, -4)} streaming />);
		expect(card(view.container)).toBe(frame);
		await waitFor(() => expect(frame.querySelector("input")?.closest("[inert]")).toBeTruthy());
		view.rerender(<Conversation content={PANEL} streaming />);
		await waitFor(() => expect(frame.textContent).toContain("可买书本：5 本"));
		expect(scroll.scrollTop).toBe(900);
		const slider = frame.querySelector("input");
		view.rerender(<Conversation content={PANEL + "\n\n后续正文"} streaming={false} />);
		expect(card(view.container)).toBe(frame);
		expect(frame.querySelector("input")).toBe(slider);
		expect(scroll.scrollTop).toBe(900);
	});

	it("keeps empty programs visible and never retries an unclosed fence", async () => {
		const send = vi.fn(async () => {});
		useChatStore.setState({ send });
		const partial = "```openui-lang\nroot = Col([])";
		const view = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		view.rerender(<MarkdownArtifact content={partial} />);
		await waitFor(() => expect(card(view.container).textContent).toContain("这张交互卡片暂时无法显示"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(send).not.toHaveBeenCalled();
	});

	it("waits for capabilities and settles safely if the first load fails", async () => {
		usePluginsStore.setState({ isLoading: true, hasLoaded: false, error: "" });
		const view = render(<MarkdownArtifact content={PANEL} />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		await waitFor(() => expect(card(view.container).querySelector("input")?.closest("[inert]")).toBeTruthy());
		act(() => usePluginsStore.setState({ isLoading: false, error: "offline" }));
		await waitFor(() => expect(card(view.container).textContent).toContain("可买书本：5 本"));
		expect(card(view.container).querySelector('[aria-busy="true"]')).toBeNull();
	});

	it("keeps a failed historical card actionable without exposing source or auto-retrying", async () => {
		const sendSpy = vi.fn(async () => {});
		useChatStore.setState({ send: sendSpy });
		const broken = ["```openui-lang", 'root = UnknownRoot("预算")', "```"].join("\n");
		const { container } = render(<MarkdownArtifact content={broken} />);
		await waitFor(() => expect(card(container).textContent).toContain("这张交互卡片暂时无法显示"));
		expect(card(container).textContent).toContain("让 AI 修复");
		expect(card(container).querySelector('[aria-label="放大查看"]')).toBeNull();
		expect(card(container).querySelector('[aria-label="查看源码"]')).not.toBeNull();
		expect(container.querySelector("pre")).toBeNull();
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sendSpy).not.toHaveBeenCalled();
	});

	it("auto-retries once in plain Markdown with disableGenerativeUi when a freshly closed card fails fatally", async () => {
		const sendSpy = vi.fn(async () => {});
		useChatStore.setState({ send: sendSpy, isSending: true, lastUserPrompt: "讲解梯度下降" });
		const partial = ["```openui-lang", 'title = Title("未完成"'].join("\n");
		const { container, rerender } = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(container.querySelector("[data-inno-openui-card]")).not.toBeNull());

		// Fence closes cleanly but still has no valid root -> compact notice + single fallback turn.
		useChatStore.setState({ isSending: false });
		const brokenClosed = ["```openui-lang", 'root = UnknownRoot("预算")', "```"].join("\n");
		rerender(<MarkdownArtifact content={brokenClosed} streaming={false} />);
		await waitFor(() => expect(card(container).textContent).toContain("这张交互卡片暂时无法显示"));
		await waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
		expect(sendSpy).toHaveBeenCalledWith(
			expect.stringContaining("讲解梯度下降"),
			undefined,
			"sess-test",
			undefined,
			{ disableGenerativeUi: true },
		);

		// A second fatally broken card in the same turn must not trigger another retry.
		cleanup();
		const { container: c2, rerender: r2 } = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(c2.querySelector("[data-inno-openui-card]")).not.toBeNull());
		r2(<MarkdownArtifact content={brokenClosed} streaming={false} />);
		await waitFor(() => expect(card(c2).textContent).toContain("这张交互卡片暂时无法显示"));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sendSpy).toHaveBeenCalledTimes(1);
	});

	it("recovers when the same renderer receives corrected code after a fatal parse", async () => {
		const { container, rerender } = render(<OpenUILangCardRenderer language="openui-lang" code={'root = UnknownRoot("预算")'} isIncomplete={false} />);
		expect(container.querySelector("[data-openui-intelligent-mode]")).toBeNull();
		rerender(<OpenUILangCardRenderer language="openui-lang" code={'root = Col([Text("已修正")])'} isIncomplete={false} />);
		await waitFor(() => expect(container.textContent).toContain("已修正"));
	});

	it("waits for the reply to finish when a broken fence closes before streaming ends", async () => {
		const send = vi.fn(async () => {});
		useChatStore.setState({ send, isSending: true });
		const partial = '```openui-lang\nroot = UnknownRoot("预算")';
		const closed = partial + "\n```";
		const view = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		view.rerender(<MarkdownArtifact content={closed} streaming />);
		await waitFor(() => expect(view.container.querySelector('[aria-busy="true"]')).toBeNull());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(send).not.toHaveBeenCalled();
		act(() => useChatStore.setState({ isSending: false }));
		view.rerender(<MarkdownArtifact content={closed} />);
		await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
	});

	it("does not retry a failed stream against another session", async () => {
		const send = vi.fn(async () => {});
		useChatStore.setState({ send, isSending: true });
		const partial = '```openui-lang\nroot = UnknownRoot("预算")';
		const view = render(<MarkdownArtifact content={partial} streaming />);
		await waitFor(() => expect(card(view.container).querySelector('[aria-busy="true"]')).not.toBeNull());
		act(() => {
			useSessionsStore.setState({ currentSessionId: "somewhere-else" });
			useChatStore.setState({ isSending: false, lastUserPrompt: "另一个问题" });
		});
		view.rerender(<MarkdownArtifact content={partial + "\n```"} />);
		await waitFor(() => expect(view.container.querySelector('[aria-busy="true"]')).toBeNull());
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(send).not.toHaveBeenCalled();
	});

	it("keeps edited values when switching views and resets them for a different program", async () => {
		const view = render(<MarkdownArtifact content={PANEL} />);
		const slider = () => card(view.container).querySelector<HTMLInputElement>('input[type="range"]')!;
		await waitFor(() => expect(slider().value).toBe("300"));
		fireEvent.change(slider(), { target: { value: "600" } });
		expect(card(view.container).textContent).toContain("可买书本：10 本");
		fireEvent.click(view.getByLabelText("放大查看"));
		const expanded = view.getByRole("dialog").querySelector<HTMLInputElement>('input[type="range"]')!;
		expect(expanded.value).toBe("600");
		fireEvent.change(expanded, { target: { value: "900" } });
		fireEvent.click(view.getByLabelText("退出全屏"));
		expect(slider().value).toBe("900");
		fireEvent.click(view.getByLabelText("查看源码"));
		fireEvent.click(view.getByLabelText("预览"));
		expect(slider().value).toBe("900");
		fireEvent.change(slider(), { target: { value: "400" } });
		fireEvent.click(view.getByLabelText("放大查看"));
		fireEvent.change(view.getByRole("dialog").querySelector("input")!, { target: { value: "900" } });
		fireEvent.click(view.getByLabelText("退出全屏"));
		expect(slider().value).toBe("900");
		view.rerender(<MarkdownArtifact content={PANEL.replace("预算计算器", "新预算")} />);
		await waitFor(() => expect(card(view.container).textContent).toContain("新预算"));
		expect(slider().value).toBe("300");
	});

	it("catches render crashes inside OpenUiErrorBoundary without throwing upward", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		const onCrash = vi.fn();
		function Boom(): never {
			throw new Error("boom");
		}
		const { container } = render(
			<div>
				<span>正文仍在</span>
				<OpenUiErrorBoundary onCrash={onCrash}>
					<Boom />
				</OpenUiErrorBoundary>
			</div>,
		);
		expect(container.textContent).toContain("正文仍在");
		expect(onCrash).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});

	it("flattens nested @Each arrays inside Svg and G so shapes stay inside the main svg", async () => {
		const nestedSvg = [
			"```openui-lang",
			"root = Col([plot])",
			"pts = [{cx: 40, cy: 60}, {cx: 120, cy: 90}, {cx: 200, cy: 140}]",
			'plot = Svg([Line(10, 180, 250, 180, "muted", 1), @Each(pts, "p", Circle(p.cx, p.cy, 4, "chart1")), SvgText("谷底", 130, 195, 10, "muted", "middle")], "0 0 260 205", "trajectory")',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={nestedSvg} />);
		await waitFor(() => expect(card(container).querySelector("svg.openui-intelligent-svg")).not.toBeNull());
		const svgs = card(container).querySelectorAll("svg.openui-intelligent-svg");
		expect(svgs.length).toBe(1);
		expect(svgs[0].getAttribute("viewBox")).toBe("0 0 260 205");
		expect(svgs[0].querySelectorAll("circle").length).toBe(3);
		expect(card(container).querySelectorAll('svg[viewBox="0 0 100 100"]').length).toBe(0);
	});

	it("supports variadic @Concat with 3+ arrays inside Svg", async () => {
		const multiConcat = [
			"```openui-lang",
			"root = Col([plot])",
			'axes = [Line(10, 150, 240, 150, "muted", 1)]',
			'dots = [Circle(60, 80, 4, "info"), Circle(140, 60, 4, "chart1")]',
			'labels = [SvgText("w = 3", 120, 165, 10, "muted", "middle")]',
			'plot = Svg(@Concat(axes, dots, labels), "0 0 260 175", "multi-concat")',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={multiConcat} />);
		await waitFor(() => expect(card(container).querySelector("svg.openui-intelligent-svg")).not.toBeNull());
		const svg = card(container).querySelector("svg.openui-intelligent-svg");
		expect(svg?.querySelectorAll("line").length).toBe(1);
		expect(svg?.querySelectorAll("circle").length).toBe(2);
		expect(svg?.querySelectorAll("text").length).toBe(1);
	});

	it("normalizes Card([...], <number>) and Text(..., 'xl') without a warning banner, keeps warning banner + Fix with AI button for partial errors", async () => {
		const sendSpy = vi.fn<typeof initialSend>(async () => {});
		useChatStore.setState({ send: sendSpy, isSending: false });
		const shorthand = [
			"```openui-lang",
			"root = Col([head, demo, dots])",
			'head = Title("梯度下降", "md")',
			'demo = Card([Text("滑块区域")], 4)',
			'dots = Text("● ● ○ ○", "xl")',
			"```",
		].join("\n");
		const { container } = render(<MarkdownArtifact content={shorthand} />);
		await waitFor(() => expect(card(container).textContent).toContain("滑块区域"));
		expect(card(container).textContent).toContain("梯度下降");
		expect(card(container).textContent).toContain("● ● ○ ○");
		expect(card(container).textContent).not.toContain("部分内容无法渲染");
		expect(card(container).querySelector(".inno-markdown-preview-status")).toBeNull();
		cleanup();

		const badTextSize = [
			"```openui-lang",
			"root = Col([head, demo])",
			'head = Title("番茄钟", "md")',
			'demo = Text("内容", "huge")',
			"```",
		].join("\n");
		const invalidText = render(<MarkdownArtifact content={badTextSize} />);
		await waitFor(() => expect(card(invalidText.container).textContent).toContain("部分内容无法渲染"));
		expect(card(invalidText.container).textContent).toContain("/size");
		cleanup();

		const badSize = [
			"```openui-lang",
			"root = Col([head, demo])",
			'head = Title("Python 类型小实验台", true)',
			'demo = Card([Text("内容")], "soft")',
			"```",
		].join("\n");
		const invalid = render(<MarkdownArtifact content={badSize} />);
		await waitFor(() => expect(card(invalid.container).textContent).toContain("部分内容无法渲染"));
		expect(card(invalid.container).textContent).toContain("Python 类型小实验台");
		expect(card(invalid.container).textContent).toContain("/size");
		expect(card(invalid.container).querySelector(".inno-markdown-preview-status")).toBeNull();

		const repairBtn = Array.from(card(invalid.container).querySelectorAll("button"))
			.find((btn) => btn.textContent?.includes("让 AI 修复"));
		expect(repairBtn).toBeDefined();
		fireEvent.click(repairBtn!);
		expect(sendSpy).toHaveBeenCalledTimes(1);
		const repairPrompt = String(sendSpy.mock.calls[0]?.[0] ?? "");
		expect(repairPrompt).toContain("/size");
		expect(repairPrompt).toContain("「Python 类型小实验台」");
		expect(repairPrompt).not.toContain('demo = Card([Text("内容")], "soft")');
		expect(sendSpy.mock.calls[0]?.[4]).toBeUndefined();
	});
});
