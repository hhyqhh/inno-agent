import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readAppCss } from "./read-app-css.test-helper.js";

describe("message actions", () => {
	it("reveals the timestamp on hover or visible focus via single-property color without layer-promotion prose flicker", async () => {
		const bubbleTsx = await readFile(new URL("./react/chat/MessageBubble.tsx", import.meta.url), "utf8");
		const btwItemTsx = await readFile(new URL("./react/btw/BtwExchangeItem.tsx", import.meta.url), "utf8");
		const actionsClass = bubbleTsx.match(/const USER_MESSAGE_ACTIONS_CLASS =\s*"([^"]+)";/)?.[1] ?? "";
		const assistantActionsClass = bubbleTsx.match(/const ASSISTANT_MESSAGE_ACTIONS_CLASS =\s*"([^"]+)";/)?.[1] ?? "";
		const buttonClass = bubbleTsx.match(/const MESSAGE_ACTION_BUTTON_CLASS =\s*"([^"]+)";/)?.[1] ?? "";

		for (const rowClass of [actionsClass, assistantActionsClass]) {
			expect(rowClass).toContain("text-transparent");
			expect(rowClass).toContain("transition-[color]");
			expect(rowClass).toContain("duration-0");
			expect(rowClass).toContain("group-hover/msg:text-inno-text-muted");
			expect(rowClass).toContain("has-[:focus-visible]:text-inno-text-muted");
			expect(rowClass).toContain("motion-reduce:transition-none");
			expect(rowClass).not.toContain("duration-[var(--inno-dur-ui)]");
			expect(rowClass).not.toContain("opacity-0");
			expect(rowClass).not.toContain("transition-opacity");
			expect(rowClass).not.toContain("transition-colors");
			expect(rowClass).not.toContain("focus-within");
		}
		expect(bubbleTsx).not.toContain("group group/msg");
		expect(btwItemTsx).not.toContain("group group/msg");
		expect(actionsClass).toContain("top-full");
		expect(actionsClass).toContain("pt-0.5");
		expect(btwItemTsx).toContain("transition-[color] duration-0");
		expect(btwItemTsx).toContain("group-hover/msg:text-inno-text-muted");
		expect(btwItemTsx).not.toContain("transition-opacity");
		expect(buttonClass).toContain("transition-[background-color]");
		expect(buttonClass).not.toMatch(/transition-\[[^\]]*(?<![-\w])color\b/);
		expect(buttonClass).toContain("enabled:hover:text-inherit");
	});

	it("lifts mid-turn steer bubbles on hover and reveals their floating action row without a pill border or fill", async () => {
		const css = await readAppCss();
		const primitivesTsx = await readFile(new URL("./react/chat/TraceTimelinePrimitives.tsx", import.meta.url), "utf8");

		expect(primitivesTsx).toContain("group-hover/steer:-translate-y-[6px]");
		expect(primitivesTsx).toContain("group-has-[>.inno-steer-message-actions:has(:focus-visible)]/steer:-translate-y-[6px]");
		expect(primitivesTsx).toContain("group-hover/steer:opacity-100");
		expect(primitivesTsx).toContain("group-hover/steer:pointer-events-auto");
		expect(primitivesTsx).toContain("has-[:focus-visible]:opacity-100");
		expect(primitivesTsx).toContain("has-[:focus-visible]:pointer-events-auto");
		expect(primitivesTsx).toContain("inno-steer-message-actions-pill inline-flex items-center gap-1 whitespace-nowrap p-0 border-0 bg-transparent shadow-none");
		const messageRule = css.match(/\.inno-message\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(messageRule).not.toContain("box-shadow");
		const settledOverflowRule = css.match(/\.inno-ui-collapsible\[data-state="open"\]\[data-settled="true"\]\s*>\s*\.inno-ui-collapsible-inner\s*\{([^}]*)\}/);
		expect(settledOverflowRule?.[1]).toContain("overflow: visible");
	});
});

describe("conversation footer", () => {
	it("masks the full footer width behind the dock bar, todo pill, and composer while keeping top arcs transparent and avoiding the scrollbar", async () => {
		const conversationTsx = await readFile(new URL("./react/chat/ChatConversation.tsx", import.meta.url), "utf8");
		expect(conversationTsx).toContain("inno-conversation-composer-backdrop pointer-events-none absolute left-0 right-2.5 -bottom-[var(--inno-conversation-composer-bottom)] z-0");
		expect(conversationTsx).toContain(
			"top-0 [background:linear-gradient(to_bottom,transparent_0,transparent_16px,var(--inno-chat-bg)_28px)]",
		);
		expect(conversationTsx).toContain(
			"group-has-[.inno-todo-widget,.inno-subagent-pill]/composer-layer:top-0 group-has-[.inno-todo-widget,.inno-subagent-pill]/composer-layer:[background:linear-gradient(to_bottom,transparent_0,transparent_12px,var(--inno-chat-bg)_34px)]",
		);
		expect(conversationTsx).not.toMatch(/inno-conversation-composer-content[^"]*rounded-/);
	});
});

describe("fullscreen preview toolbar layout", () => {
	it("anchors top-level panes by semantic classes instead of child order", async () => {
		const css = await readAppCss();

		const mainPane = css.match(/\.app-layout > :is\(\.inno-desktop-chat-shell, \.inno-feature-page\)\s*\{([^}]*)\}/)?.[1] ?? "";
		const workbench = css.match(/\.inno-desktop-workbench\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(mainPane).toContain("right: 0;");
		expect(workbench).toContain("grid-row: 1;");
		expect(workbench).toContain("height: 100%;");
		expect(css).toContain(".app-layout > .workspace-panel");
		expect(css).toContain(".app-layout--workspace-collapsed > .workspace-panel");
		expect(css).not.toContain(".app-layout > :nth-child(3)");
		expect(css).not.toContain(".app-layout--workspace-collapsed > :nth-child(3)");
	});

	it("keeps macOS preview tabs outside the title safe area", async () => {
		const appCss = await readAppCss();
		const fullModeLayout = appCss.match(/\.app-layout--desktop:not\(\.app-layout--windows\)\.app-layout--workspace-full \.inno-window-chrome\s*\{([^}]*)\}/)?.[1] ?? "";
		const fullGridCols = appCss.match(/\.app-layout--workspace-full > \.inno-window-chrome--chat-grid\s*\{([^}]*)\}/)?.[1] ?? "";
		const fullChatHeader = appCss.match(/\.app-layout--desktop:not\(\.app-layout--windows\)\.app-layout--chat\.app-layout--workspace-full \.inno-window-chrome-chat-header > \.inno-conversation-header\s*\{([^}]*)\}/)?.[1] ?? "";
		const fullHeaderActions = appCss.match(/\.app-layout--desktop\.app-layout--chat\.app-layout--workspace-full \.inno-conversation-header-actions\s*\{([^}]*)\}/)?.[1] ?? "";
		const previewSlot = await readFile(new URL("./react/DesktopWindowChrome.tsx", import.meta.url), "utf8");

		expect(fullModeLayout).not.toContain("--inno-workspace-full-header-slot");
		expect(appCss).not.toContain("--inno-workspace-full-header-slot: 240px");
		expect(fullModeLayout).toContain("var(--inno-window-chrome-navigation-count)");
		expect(fullModeLayout).toContain("--inno-chrome-full-left-col: var(--inno-workspace-full-tabs-left)");
		expect(fullGridCols).toContain("--inno-chrome-left-col: var(--inno-chrome-full-left-col)");
		expect(fullGridCols).toContain("--inno-chrome-right-col: calc(100% - var(--inno-chrome-full-left-col))");
		expect(fullChatHeader).toContain("padding-right: 0");
		expect(fullChatHeader).not.toContain("padding-right: calc(");
		// All three right-edge controls share the same 30px stride; btw stays
		// absolute inside preview-slot so it slides smoothly across half <-> full.
		expect(previewSlot).toContain("gap-[var(--inno-window-chrome-action-gap)]");
		expect(fullHeaderActions).toContain("right: calc(16px + (var(--inno-window-chrome-control-size) + var(--inno-window-chrome-action-gap)) * 2)");
		const questionButton = appCss.match(/\.app-layout--desktop\.app-layout--chat\.app-layout--workspace-full \.inno-conversation-btw-control\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(questionButton).toContain("width: var(--inno-window-chrome-control-size)");
		expect(questionButton).toContain("height: var(--inno-window-chrome-control-size)");
	});

	it("fades only the full-height panel boundary in fullscreen and retains the toolbar separator", async () => {
		const appCss = await readAppCss();
		const panel = appCss.match(/(?<![\w -])\.inno-desktop-workbench > \.workspace-panel--merged\s*\{([^}]*)\}/)?.[1] ?? "";
		const fullPanel = appCss.match(/\.app-layout--workspace-full \.inno-desktop-workbench > \.workspace-panel--merged\s*\{([^}]*)\}/)?.[1] ?? "";
		const toolbarDivider = appCss.match(/\.app-layout--desktop:not\(\.app-layout--windows\)\.app-layout--workspace-full \.inno-window-chrome-preview-divider\s*\{([^}]*)\}/)?.[1] ?? "";
		// The full-view override must beat the active-title selector (five class /
		// attribute selectors), otherwise both nearby separators remain visible.
		const titleDivider = appCss.match(/\.app-layout--desktop\.app-layout--chat\.app-layout--workspace-full \.inno-window-chrome\.has-conversation-tabs > \.inno-window-chrome-divider\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(panel).toContain("border-left: 1px solid var(--inno-border)");
		// The border fades on the sidebar grid's curve: its edge travels with the
		// chat shell's grid track during sidebar toggles in the full view.
		expect(panel).toContain("border-left-color 220ms cubic-bezier(0.4, 0, 0.2, 1)");
		expect(fullPanel).toContain("width: 100%");
		expect(fullPanel).toContain("border-left-color: transparent");
		expect(fullPanel).not.toMatch(/(?:opacity: 0|visibility: hidden|border-left: 0)/);
		expect(toolbarDivider).toContain("opacity: 1");
		expect(toolbarDivider).toContain("visibility: visible");
		expect(titleDivider).toContain("opacity: 0");
		expect(titleDivider).toContain("visibility: hidden");
	});

	it("anchors the fullscreen separator to the expanded sidebar boundary", async () => {
		const appCss = await readAppCss();
		const alignedDivider = appCss.match(/\.app-layout--desktop:not\(\.app-layout--windows\)\.app-layout--workspace-full\.app-layout--sidebar-expanded \.inno-window-chrome-preview-divider\s*\{([^}]*)\}/)?.[1] ?? "";
		// Track origin + divider offset = sidebar boundary at every sidebar width.
		expect(alignedDivider).toContain("left: calc(var(--sidebar-w) - var(--inno-workspace-full-tabs-left))");
	});

	it("moves only the shared track and keeps the plus next to short tab lists", async () => {
		const appCss = await readAppCss();
		const divider = appCss.match(/\.inno-window-chrome-preview-divider\s*\{([^}]*)\}/)?.[1] ?? "";
		const strip = appCss.match(/\.inno-workspace-tabs-strip\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(divider).toContain("left: -11px");
		expect(divider).not.toMatch(/transition: (left|right)/);
		expect(strip).toContain("flex: 0 1 auto");
		expect(strip).toContain("overflow-x: auto");
		const tabsTsx = await readFile(new URL("./react/ui/Tabs.tsx", import.meta.url), "utf8");
		const ghostVariant = tabsTsx.match(/ghost:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
		expect(ghostVariant).toContain("max-w-full");
	});

	it("tracks the split edge at pointer rate during a live drag without invalidating .app-layout", async () => {
		const appCss = await readAppCss();
		// Non-inheriting @property keeps per-frame width updates local to the two
		// resizing pane hosts instead of broadcasting style invalidation from .app-layout.
		expect(appCss).toMatch(/@property --inno-workspace-live-width\s*\{[^}]*inherits:\s*false/);
		expect(appCss).not.toMatch(/\.workspace-resizing \.app-layout\s*\{[^}]*--workspace-w:\s*var\(--inno-workspace-live-width/);
		const panelRule = appCss.match(/\.workspace-resizing :is\(([^)]+)\)\s*\{([^}]*)\}/);
		expect(panelRule?.[1]).toContain(".inno-desktop-workbench > .workspace-panel--merged");
		expect(panelRule?.[2]).toContain("width: max(0px, var(--inno-workspace-live-width, var(--workspace-w)))");
		// The chat boundary is sized inline by React through a px var; during a
		// drag it must read the same pointer-rate width or its edge trails the
		// strip and drag line by a frame.
		const chatContent = appCss.match(/\.workspace-resizing \.app-layout--desktop\.app-layout--chat \.inno-desktop-workbench > \.inno-desktop-chat-content\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(chatContent).toContain("width: max(0px, calc(100% - var(--inno-workspace-live-width, var(--workspace-w))))");
		// This rule must outrank the later default grid transition, including on PPT.
		const grid = appCss.match(/\.workspace-resizing \.app-layout--desktop\.app-layout--chat > \.inno-window-chrome\.inno-window-chrome--chat-grid\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(grid).toContain("--inno-chrome-right-col: calc(100% - var(--inno-workspace-drag-left))");
		expect(grid).toContain("transition: none");
		expect(appCss).not.toContain("--inno-workspace-drag-offset");
		// Only the transparent selection layer may skip layout. The canvas stays painted.
		expect(appCss).toMatch(/:is\(\.workspace-resizing, \[data-window-layout-resizing\], \.workspace-panel\[inert\], \.workspace-panel\[data-animate-width\]\) \.inno-pdf-scroll \.textLayer\s*\{\s*content-visibility: hidden;/);
		// Floating PDF/Office toolbar drops its 16px backdrop blur while resizing.
		expect(appCss).toMatch(/:is\(\.workspace-resizing,\s*\.inno-ui-resizing-columns,\s*\[data-window-resizing\],\s*\[data-window-layout-resizing\]\)\s+\.inno-pdf-toolbar\s*\{[^}]*backdrop-filter:\s*none/);
	});

	it("disables the browser workspace width transition during a live splitter drag", async () => {
		const appCss = await readAppCss();
		const rule = [...appCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) =>
			selectors.includes(".workspace-resizing .app-layout--browser .inno-desktop-workbench > .workspace-panel")
				&& body.includes("transition: none"),
		);
		expect(rule).toBeDefined();
		expect(rule![1]).toContain(".workspace-resizing .app-layout > .workspace-panel");
		expect(rule![2]).toContain("transition: none");
	});

	it("disables the browser shell edge transition during a live workspace drag", async () => {
		const appCss = await readAppCss();
		const rule = [...appCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) =>
			selectors.includes(".workspace-resizing .app-layout--browser > :is(.inno-desktop-chat-shell, .inno-feature-page)")
				&& body.includes("transition: none"),
		);
		expect(rule).toBeDefined();
		expect(rule![2]).toContain("transition: none");
	});

	it("keeps the workspace start page grid on the pointer timeline during a drag", async () => {
		const appCss = await readAppCss();
		const rule = [...appCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, selectors, body]) =>
			selectors.includes(".workspace-resizing .inno-workspace-browser")
				&& body.includes("transition: none"),
		);
		expect(rule).toBeDefined();
		expect(rule![2]).toContain("transition: none");
	});

	it("moves the toolbar and body directly while dragging the sidebar", async () => {
		const css = await readAppCss();
		expect(css).toContain('.app-layout--sidebar-collapsed > [id="session-sidebar"]');
		expect(css).not.toMatch(/\.app-layout--sidebar-(?:expanded|collapsed)\s*>\s*:nth-child\(1\)/);
		const rule = Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g)).find(([, selectors, body]) =>
			selectors.includes(".inno-ui-resizing-columns .inno-desktop-sidebar-panel") && body.includes("transition: none"));
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-desktop-chat-content");
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-desktop-workbench > .workspace-panel--merged");
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-window-chrome--chat-grid");
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-window-chrome-preview-tabs");
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-window-chrome-divider");
		expect(rule?.[1]).toContain(".inno-ui-resizing-columns .inno-window-chrome-chat-header > .inno-conversation-header");
		expect(css).toContain(".inno-desktop-chat-shell.is-sidebar-grid-transitioning");
		// Reversible drag-collapse preview & regret-restore transitions remain active on both panes while dragging.
		expect(css).toContain("[data-sidebar-drag-collapsed]");
		expect(css).toContain("[data-sidebar-drag-restoring]");
		expect(css).toContain("[data-workspace-drag-collapsed]");
		expect(css).toContain("[data-workspace-drag-restoring]");
	});

	it("keeps toolbar and body geometry synchronous throughout native window resizing", async () => {
		const css = await readAppCss();
		const rule = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].find(([, selectors, body]) =>
			selectors.includes("[data-window-layout-resizing]") && body.includes("transition: none"));
		expect(rule).toBeDefined();
		expect(rule![1]).toContain(":is([data-window-resizing], [data-window-layout-resizing]) .app-layout--desktop:not(.app-layout--workspace-collapsed) :is(");
		for (const target of [
			".inno-desktop-workbench > .workspace-panel--merged",
			".inno-desktop-chat-content",
			".inno-window-chrome--chat-grid",
			".inno-window-chrome-preview-divider",
			".inno-window-chrome-preview-terminal",
			".inno-window-chrome-preview-tabs",
			".inno-conversation-header-actions",
			".inno-desktop-chat-shell",
			".inno-window-chrome-chat-header > .inno-conversation-header",
		]) {
			expect(rule![1].split(":is([data-window-resizing]")[1]).toContain(target);
		}
		// Normal preview opening/closing retains the existing transitions.
		expect(css.match(/\.inno-desktop-workbench > \.workspace-panel--merged\s*\{([^}]*)\}/)?.[1]).toContain("transition: width");
		expect(css.match(/^\.app-layout > \.inno-window-chrome--chat-grid\s*\{([^}]*)\}/m)?.[1]).toContain("transition: grid-template-columns");
	});

	it("lands the full-view panel edge and toolbar travelers on the sidebar timeline", async () => {
		const css = await readAppCss();
		const layoutCurve = "220ms cubic-bezier(0.4, 0, 0.2, 1)";
		const widthCurve = "var(--inno-workspace-width-duration, 220ms) cubic-bezier(0.4, 0, 0.2, 1)";
		const rulesFor = (selector: string) => [...css.matchAll(new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "gm"))].map((match) => match[1]).join("\n");
		// Desktop full view: the merged preview's width, chat content clip, and
		// toolbar CSS Grid column share the sidebar grid's 220ms curve.
		expect(rulesFor(".app-layout--desktop.app-layout--chat > .inno-desktop-chat-shell")).toContain(`transition: grid-template-columns ${layoutCurve}`);
		expect(rulesFor(".app-layout > .inno-window-chrome--chat-grid")).toContain(`transition: grid-template-columns ${layoutCurve}`);
		expect(rulesFor(".inno-desktop-workbench > .workspace-panel--merged")).toContain(`transition: width ${widthCurve}`);
		expect(rulesFor(".inno-desktop-chat-content")).toContain(`transition:\n\t\twidth ${widthCurve}`);
		// Traveling tabs/terminal ride column 3 directly; btw keeps a right tween
		// on the same curve so it glides between split and full without jumping.
		expect(rulesFor(".inno-window-chrome.has-conversation-tabs .inno-window-chrome-preview-tabs")).not.toMatch(/\btransition\s*:/);
		expect(rulesFor(".inno-window-chrome-preview-tabs")).not.toMatch(/transition:\s*(?:left|right)/);
		expect(rulesFor(".inno-window-chrome-preview-terminal")).not.toMatch(/transition:\s*(?:left|right)/);
		expect(rulesFor(".app-layout--desktop.app-layout--chat .inno-conversation-header-actions")).toContain(`transition: right ${layoutCurve}`);
	});

	it("skips only splitter width interpolation for PPT when no panel width animation is active", async () => {
		const css = await readAppCss();
		const widthOverride = [...css.matchAll(/([^{}]*\[data-pptx-instant-width\][^{}]*)\{([^}]*)\}/g)]
			.find(([, , declarations]) => declarations.includes("--inno-workspace-width-duration"));
		expect(widthOverride?.[1]).toContain(":is(.app-layout--workspace-half, .app-layout--workspace-quarter)[data-pptx-instant-width]");
		expect(widthOverride?.[2].trim()).toBe("--inno-workspace-width-duration: 0s;");
	});

	it("keeps splitter pointer events in the parent document when crossing the PPT editor", async () => {
		const css = await readAppCss();
		const duringDrag = css.match(/^\.workspace-resizing \.workspace-panel \[data-pptx-viewport\] iframe\s*\{([^}]*)\}/m)?.[1] ?? "";
		expect(duringDrag).toContain("pointer-events: none");
	});

	it("fades the chat smoothly beneath the sliding fullscreen preview instead of snapping clip-path", async () => {
		const css = await readAppCss();
		const baseChat = css.match(/^\.inno-desktop-chat-content\s*\{([^}]*)\}/m)?.[1] ?? "";
		const fullChat = css.match(/^\.app-layout--workspace-full \.inno-desktop-chat-content\s*\{([^}]*)\}/m)?.[1] ?? "";
		const activeChat = css.match(/^\.app-layout--workspace-full \.inno-desktop-workbench\.is-conversation-active > \.inno-desktop-chat-content\s*\{([^}]*)\}/m)?.[1] ?? "";

		expect(baseChat).toContain("opacity: 1");
		expect(baseChat).toContain("opacity var(--inno-dur-modal) ease-out");
		expect(baseChat).not.toMatch(/\bclip-path\s+\d/);
		expect(fullChat).toContain("opacity: 0");
		expect(fullChat).toContain("visibility: hidden");
		expect(fullChat).toContain("transition-delay: 0s, 0s, var(--inno-dur-modal)");
		expect(fullChat).not.toContain("clip-path:");
		expect(activeChat).toContain("opacity: 1");
		expect(activeChat).toContain("visibility: visible");
		// The conversation composer is z-10. At opacity 1, the chat must still
		// own its stacking context so the z-2 preview covers every chat child.
		expect(baseChat).toContain("isolation: isolate");
		const liveEditor = css.match(/\.inno-desktop-chat-content:has\(\+ \.workspace-panel:is\(\[data-animate-width="pptx"\], \[data-animate-width="word"\]\)\)\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(liveEditor).toContain("opacity: 1");
		expect(liveEditor).toContain("visibility: visible");
	});

	it("keeps the document visible until its owner has slid closed", async () => {
		const css = await readAppCss();
		const content = css.match(/\.workspace-panel > \.inno-ui-tab-panel\s*\{([^}]*)\}/)?.[1] ?? "";
		const closed = css.match(/\.workspace-panel\[data-state="closed"\] > \.inno-ui-tab-panel\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(content).toContain("visibility: visible");
		expect(content).toContain("transition: visibility 0s");
		expect(closed).toContain("visibility: hidden");
		expect(closed).toContain("transition-delay: var(--inno-dur-modal)");
	});

	it("isolates document styles from sidebar geometry without hiding Word pages", async () => {
		const css = await readAppCss();
		expect(css).toContain('@source not inline("container lg:flex");');
		expect(css).not.toMatch(/\.inno-word-docx \.docx-pages\s*\{[^}]*content-visibility:\s*hidden/);
		expect(css).toMatch(/\.inno-desktop-workbench, \.inno-sidebar-view\s*\{[^}]*--sidebar-content-w: initial;[^}]*--sidebar-w: initial;/);
	});
});

describe("workspace configuration dialog narrow layout", () => {
	it("keeps three equal steps visible and stacks prompts and the folder action on narrow screens", async () => {
		const css = await readAppCss();
		const dialogTsx = await readFile("apps/inno-agent/web/src/react/home/WorkspaceConfigurationDialog.tsx", "utf8");
		const panelsTsx = await readFile("apps/inno-agent/web/src/react/home/WorkspaceDialogPanels.tsx", "utf8");
		const setupTsx = await readFile("apps/inno-agent/web/src/react/home/WorkspaceSetup.tsx", "utf8");
		expect(css).toMatch(/\.inno-ui-tabs--steps\s*\{[^}]*grid-auto-columns:\s*minmax\(0, 1fr\)/);
		expect(dialogTsx).toMatch(/inno-ws-starter-list[^"]*max-\[641px\]:grid-cols-\[minmax\(0,1fr\)\]/);
		expect(setupTsx).toMatch(/inno-ws-location[^"]*max-\[641px\]:\[&>\.inno-ui-button\]:col-span-full/);
		expect(dialogTsx).toMatch(/inno-ws-describe-meta[^"]*flex-wrap/);
		expect(panelsTsx).toMatch(/inno-ws-ai-inline-row[^"]*\[&>\.inno-ui-button\]:flex-none/);
		expect(css).toMatch(/\.inno-ui-tabs--steps \.inno-ui-tabs__trigger:hover:not\(\[aria-selected="true"\]\):not\(:disabled\) \.inno-ws-step-art/);
	});
});

describe("window resize paint and clip-path guards", () => {
	it("suppresses expensive masks and card shadows during window resize and avoids default chat clip-path", async () => {
		const css = await readAppCss();
		expect(css).toMatch(/:is\(\[data-window-resizing\],\s*\[data-window-layout-resizing\]\)\s+\.inno-scroll-bottom-fade\s*\{[^}]*mask-image:\s*none/);
		expect(css).toMatch(/\.inno-scroll-edge-fade:focus-visible,\s*\.inno-scroll-edge-fade:has\(:focus-visible\),\s*:is\(\[data-window-resizing\],\s*\[data-window-layout-resizing\]\)\s+\.inno-scroll-edge-fade\s*\{[^}]*mask-image:\s*none/);
		expect(css).toMatch(/\.inno-scroll-edge-fade\[data-scroll-fade-top="true"\]\s*\{[^}]*--inno-scroll-fade-top:\s*var\(--inno-scroll-fade-top-size,\s*var\(--inno-scroll-fade-size\)\)/);
		expect(css).toMatch(/\.inno-scroll-edge-fade\[data-scroll-fade-bottom="true"\]\s*\{[^}]*--inno-scroll-fade-bottom:\s*var\(--inno-scroll-fade-bottom-size,\s*var\(--inno-scroll-fade-size\)\)/);
		expect(css).toMatch(/\.inno-scroll-edge-fade:is\(\[data-scroll-fade-top="true"\],\s*\[data-scroll-fade-bottom="true"\]\)\s*\{[^}]*mask-image:\s*linear-gradient\(/);
		expect(css).toMatch(/:is\(\[data-window-resizing\],\s*\[data-window-layout-resizing\]\)\s+\.inno-scroll-corner-fade\s*\{[^}]*mask-image:\s*none/);
		expect(css).toMatch(/:is\(\[data-window-resizing\],\s*\[data-window-layout-resizing\]\)\s+\.inno-home-card\s*\{[^}]*box-shadow:\s*none;[^}]*transition:\s*none/);
		expect(css).toMatch(/\.app-layout--desktop\.app-layout--workspace-collapsed\s+\.inno-desktop-chat-content[\s\S]*?clip-path:\s*none/);
		expect(css).toMatch(/\.inno-desktop-sidebar-panel\.is-pinned\s*\{[^}]*clip-path:\s*none/);
		expect(css).toMatch(/\.inno-desktop-sidebar-panel:not\(\.is-visible\):not\(\.is-exiting\):not\(\.is-collapsing\):not\(\.is-expanding\)\s+\.inno-sidebar-view\s*\{[^}]*content-visibility:\s*hidden/);
	});
});

describe("scrollbar corner feathering", () => {
	it("feathers the chat scrollbar corner with a tiny overlay instead of a full-viewport mask on .chat-scroll", async () => {
		const css = await readAppCss();
		const conversationTsx = await readFile(new URL("./react/chat/ChatConversation.tsx", import.meta.url), "utf8");
		const cornerRule = css.match(/\.inno-scroll-corner-fade\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(cornerRule).toContain("--inno-scroll-corner-fade-width: 10px;");
		expect(cornerRule).toContain("--inno-scroll-corner-fade-size: 16px;");
		expect(cornerRule).toMatch(/mask-image:\s*linear-gradient\(#000,\s*#000\),\s*linear-gradient\(/);
		expect(cornerRule).toContain("calc(100% - var(--inno-scroll-corner-fade-width)) 100%");
		expect(cornerRule).toContain("var(--inno-scroll-corner-fade-width) 100%");
		expect(cornerRule).toContain("mask-position: 0 0, 100% 0;");
		expect(cornerRule).toContain("mask-repeat: no-repeat, no-repeat;");
		expect(conversationTsx).not.toContain("chat-scroll inno-scroll-corner-fade");
		expect(conversationTsx).toContain("after:content-none after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:z-10 after:h-4 after:w-2.5 after:[background:linear-gradient(to_bottom,transparent,var(--inno-chat-bg))]");
		expect(conversationTsx).toContain("[.app-layout--macos:not(.app-layout--macos-fullscreen):not(.app-layout--workspace-half):not(.app-layout--workspace-quarter)_&]:after:content-['']");
		expect(css).toMatch(/\.inno-feature-page-scroll\.inno-scroll-corner-fade,\s*\.inno-settings-dialog\s+\.inno-scroll-corner-fade\s*\{[^}]*--inno-scroll-corner-fade-top:\s*0px;/);
		expect(css).toMatch(/\.inno-settings-dialog\s+\.inno-scroll-corner-fade:has\(\+\s*:not\(:empty\)\)[\s\S]*?mask-image:\s*none;/);
	});
});

describe("global default scrollbar styling", () => {
	it("applies themed thin transparent-track scrollbars in @layer base so utilities and overrides still win", async () => {
		const css = await readAppCss();
		expect(css).toMatch(/@layer base\s*\{[\s\S]*?\*\s*\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:\s*var\(--inno-scrollbar-thumb\)\s+transparent;/);
		expect(css).toMatch(/\*::-webkit-scrollbar\s*\{[^}]*width:\s*8px;[^}]*height:\s*8px;/);
		expect(css).toMatch(/\*::-webkit-scrollbar-track,\s*\*::-webkit-scrollbar-corner\s*\{[^}]*background:\s*transparent;/);
		expect(css).toMatch(/\*::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--inno-scrollbar-thumb\);/);
	});
});

describe("office preview scrollbar alignment", () => {
	it("reserves gutters only on the inner workbench and Office scrollports", async () => {
		const css = await readAppCss();
		expect(css).not.toMatch(/\.inno-feature-page-scroll\s*\{[^}]*scrollbar-gutter:/);
		for (const [file, host] of [
			["FeaturePage", "inno-feature-page-scroll"],
			["office/DocxPreview", "inno-ooxml-host"],
			["office/PptxPreview", "inno-ooxml-host"],
		]) {
			const source = await readFile(new URL(`./react/${file}.tsx`, import.meta.url), "utf8");
			const classes = source.match(new RegExp(`className="(${host}[^"]*)"`))?.[1];
			expect(classes).toContain("overflow-hidden");
			expect(classes).not.toMatch(/inno-stable-scroll|workspace-scroll|inno-centered-scroll/);
		}
	});

	it("uses symmetric both-edges scrollbar guttering and themed scrollbars on preview containers", async () => {
		const css = await readAppCss();
		const scrollRule = css.match(/\.inno-pdf-scroll,\s*\.inno-ooxml-single-stage,\s*\.inno-ooxml-host > div > div\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(scrollRule).toContain("scrollbar-gutter: stable both-edges !important");
		expect(scrollRule).toContain("scrollbar-width: thin");
		expect(scrollRule).toContain("scrollbar-color: var(--inno-scrollbar-thumb) transparent");
		expect(css).toMatch(/\.inno-ooxml-host > div > div::-webkit-scrollbar-track\s*\{[^}]*background:\s*transparent/);
		expect(css).toMatch(/\.inno-ooxml-host > div > div::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--inno-scrollbar-thumb\)/);
	});
});

describe("agent trace timeline row alignment and height stability", () => {
	it("aligns the last timeline as a unit and keeps composer height changes local to the scroller", async () => {
		const css = await readAppCss();
		const last = css.match(/\.chat-scroll\[data-bottom-pinned\] \[data-conversation-content\] > :last-child \.inno-trace-timeline\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(last).toContain("height: calc-size(auto, round(up, size, 1px))");
		expect(last).toContain("align-content: end");
		expect(css).not.toMatch(/\.chat-scroll \[data-conversation-content\] > :last-child \.inno-trace-timeline\s*\{[^}]*align-content:\s*end/);
		expect(css).toMatch(/@property --inno-conversation-composer-height\s*\{[^}]*inherits:\s*false/);
	});

	it("flex-centers streaming summaries, preserves tail scroll width, and locks integer single-line row heights", async () => {
		const css = await readAppCss();
		const rollRule = css.match(/\.inno-trace-roll,\s*\.inno-trace-roll-static\s*\{([^}]*)\}/)?.[1] ?? "";
		const streamingLineRule = css.match(/\.inno-trace-streaming-line\s*\{([^}]*)\}/)?.[1] ?? "";
		const streamingRollRule = css.match(/\.inno-trace-streaming-line > :is\(\.inno-trace-roll,\s*\.inno-trace-roll-static\)\s*\{([^}]*)\}/)?.[1] ?? "";
		const rowToggleRule = css.match(/\.inno-trace-row-toggle\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(rollRule).not.toContain("vertical-align: middle");
		expect(rollRule).toContain("height: var(--inno-trace-row-line-height, 22px)");
		expect(streamingLineRule).toContain("display: flex");
		expect(streamingLineRule).toContain("align-items: center");
		expect(streamingLineRule).toContain("height: var(--inno-trace-row-line-height, 22px)");
		expect(streamingRollRule).toContain("flex: 0 0 auto");
		expect(streamingRollRule).toContain("max-width: none");
		expect(rowToggleRule).toContain("height: calc(var(--inno-trace-row-line-height, 22px) + 6px)");
		expect(rowToggleRule).toContain("line-height: var(--inno-trace-row-line-height, 22px)");
		expect(css).toMatch(/:root\[data-ui-scale="compact"\]\s+\.inno-trace-timeline\s*\{[^}]*--inno-trace-row-line-height:\s*20px/);
		expect(css).toMatch(/\.inno-trace-thinking\s*\{[^}]*font-size:\s*var\(--inno-font-size-body-sm\)[^}]*line-height:\s*var\(--inno-trace-row-line-height,\s*22px\)[^}]*color:\s*var\(--inno-text-faint\)/);
		expect(css).toMatch(/\.inno-trace-run-members\s+\.inno-trace-row\[data-trace-kind="thinking"\]\s+\[data-trace-leading-icon="true"\]\s*\{[^}]*display:\s*none/);
	});

	it("keeps trace detail and error pre line-heights on integer pixel tokens so wrapped lines do not snap on collapsible settle", async () => {
		const css = await readAppCss();
		const rowDetailsRule = css.match(/(?<![\w -])\.inno-trace-row-details\s*\{([^}]*)\}/)?.[1] ?? "";
		const errorDetailsRule = css.match(/\.inno-trace-error-details,\s*\.inno-trace-payload\s*\{([^}]*)\}/)?.[1] ?? "";
		const clippedRule = css.match(/\.inno-trace-readable\.is-clipped\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(rowDetailsRule).toContain("line-height: var(--inno-line-height-body-xs)");
		expect(errorDetailsRule).toContain("line-height: var(--inno-line-height-body-xs)");
		expect(clippedRule).toContain("max-height: calc(var(--inno-line-height-body-xs) * 8)");
	});

	it("moves the trailing body gap inside a following collapsible so closing never snaps the action bar on the final frame", async () => {
		const css = await readAppCss();
		expect(css).toMatch(/\.inno-trace-flow > \.inno-trace-body:not\(:has\(~ :not\(\.inno-trace-collapsible\)\)\)[\s\S]*?margin-bottom:\s*0/);
		expect(css).toMatch(/\.inno-trace-flow > \.inno-trace-body:not\(:has\(~ :not\(\.inno-trace-collapsible\)\)\) \+ \.inno-trace-collapsible > \.inno-trace-collapsible-inner::before\s*\{[^}]*height:\s*12px/);
	});

	it("eases trace collapsible tracks with gentle cubic-bezier(0.42, 0, 0.58, 1) and locks trace body line-height to integer px", async () => {
		const css = await readAppCss();
		const collapsedRule = css.match(/(?<![\w -])\.inno-trace-collapsible\s*\{([^}]*)\}/)?.[1] ?? "";
		const openRule = css.match(/\.inno-trace-collapsible\[data-state="open"\]\s*\{([^}]*)\}/)?.[1] ?? "";
		const bodyRule = css.match(/(?<![\w -])\.inno-trace-body\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(collapsedRule).toContain("grid-template-rows var(--inno-dur-modal) cubic-bezier(0.42, 0, 0.58, 1)");
		expect(collapsedRule).not.toContain("var(--inno-ease-in-out)");
		expect(collapsedRule).not.toContain("grid-template-rows var(--inno-dur-modal) var(--inno-ease-out)");
		expect(openRule).toContain("grid-template-rows var(--inno-dur-modal) cubic-bezier(0.42, 0, 0.58, 1)");
		expect(openRule).not.toContain("var(--inno-ease-in-out)");
		expect(openRule).not.toContain("grid-template-rows var(--inno-dur-modal) var(--inno-ease-out)");
		expect(bodyRule).toContain("line-height: 25px;");
		expect(bodyRule).not.toContain("letter-spacing:");
		expect(css).toMatch(/:root\[data-ui-scale="compact"\]\s+\.inno-trace-body\s*\{[^}]*line-height:\s*23px;/);
	});
});

describe("hidden desktop sidebar drag-region guard", () => {
	it("never registers -webkit-app-region: drag on .inno-sidebar-header or hidden sidebar panels", async () => {
		const css = await readAppCss();
		const sidebarHeaderRule = css.match(/\.app-layout--desktop\s+\.inno-sidebar-header\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(sidebarHeaderRule).not.toContain("-webkit-app-region: drag");
		expect(css).toMatch(/\.inno-desktop-sidebar-panel:not\(\.is-visible\)\s*\{[^}]*-webkit-app-region:\s*no-drag/);
	});

	it("keeps empty toolbar space above the expanded sidebar draggable while buttons opt out", async () => {
		const css = await readAppCss();
		const baseBarRule = css.match(/(?<![\w -])\.inno-window-chrome-bar\s*\{([^}]*)\}/)?.[1] ?? "";
		const chatGridBarRule = css.match(/\.inno-window-chrome--chat-grid\s*>\s*\.inno-window-chrome-bar\s*\{([^}]*)\}/)?.[1] ?? "";
		const buttonRule = css.match(/(?<![\w -])\.inno-window-chrome-button\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(baseBarRule).not.toMatch(/-webkit-app-region:\s*no-drag/);
		expect(chatGridBarRule).toContain("pointer-events: auto;");
		expect(chatGridBarRule).toContain("-webkit-app-region: drag;");
		expect(buttonRule).toContain("pointer-events: auto;");
		expect(buttonRule).toContain("-webkit-app-region: no-drag;");
	});
});

describe("markdown and modal animation layout-stability guards", () => {
	it("avoids scale() on modal, popover, and task-card entry keyframes so text never snaps at animation end", async () => {
		const css = await readAppCss();
		const modalKeyframes = css.match(/@keyframes\s+inno-modal-panel-in\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(modalKeyframes).toContain("translateY(6px)");
		expect(modalKeyframes).toContain("translateY(0)");
		expect(modalKeyframes).not.toContain("scale(");

		const popoverEnter = css.match(/@keyframes\s+inno-popover-enter\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const popoverExit = css.match(/@keyframes\s+inno-popover-exit\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const taskDeckRise = css.match(/@keyframes\s+innoTaskDeckRise\s*\{([^}]*\{[^}]*\}[^}]*\{[^}]*\})\s*\}/)?.[1] ?? "";
		expect(popoverEnter).toContain("translate(");
		expect(popoverEnter).not.toContain("scale(");
		expect(popoverExit).not.toContain("scale(");
		expect(taskDeckRise).toContain("translateY(7px)");
		expect(taskDeckRise).not.toContain("scale(");
	});

	it("disables Streamdown's 200px content-visibility placeholder for all code blocks and preserves RTL block spacing", async () => {
		const css = await readAppCss();
		expect(css).toMatch(/\.inno-markdown\s+\[data-streamdown="mermaid-block"\]\s*\{[^}]*overflow:\s*hidden;/);
		expect(css).toMatch(/\.inno-markdown-content-block,\s*\.inno-markdown\s+\[data-streamdown="code-block"\]\s*\{[^}]*overflow:\s*hidden;/);
		expect(css).toMatch(/\.inno-markdown\s+\[data-streamdown="code-block"\]\s*\{[^}]*content-visibility:\s*visible\s*!important;[^}]*contain-intrinsic-size:\s*none\s*!important/);
		expect(css).toMatch(/:where\(\.inno-markdown\s*>\s*div\[dir\]:not\(\[data-streamdown="code-block"\]\):not\(:nth-last-child\(1 of \*\)\)\s*>\s*:last-child\)\s*\{[^}]*margin-block-end:\s*1rem/);
		expect(css).toMatch(/\.inno-markdown\s*>\s*div\[dir\]:not\(\[data-streamdown="code-block"\]\):nth-child\(1 of \*\)\s*>\s*:first-child\s*\{[^}]*margin-top:\s*0/);
		expect(css).toMatch(/\.inno-markdown\s*>\s*div\[dir\]:not\(\[data-streamdown="code-block"\]\):nth-last-child\(1 of \*\)\s*>\s*:last-child\s*\{[^}]*margin-bottom:\s*0/);
		expect(css).toMatch(/@layer\s+components\s*\{[\s\S]*?\.inno-markdown-content-block,\s*\.inno-markdown\s+\[data-streamdown="mermaid-block"\]\s*\{[^}]*margin-block:\s*1rem;/);
		expect(css).not.toMatch(/\.inno-markdown\s+\[data-streamdown="code-block"\]\s*\{[^}]*margin-block:/);
		expect(css).not.toMatch(/\.inno-markdown\s+\[data-streamdown="mermaid-block"\]\s*\{[^}]*overflow:\s*hidden;[^}]*margin-block:|margin-block:[^}]*overflow:\s*hidden;/);
		const codeRendererTsx = await readFile(new URL("./react/markdown/EnhancedCodeRenderer.tsx", import.meta.url), "utf8");
		expect(codeRendererTsx).toContain('className={cn("@container/card my-4"');
		expect(codeRendererTsx).toContain('<CodeBlockContainer dir="ltr" language={language || "text"} isIncomplete={isIncomplete} className="my-0">');
		expect(css).toMatch(/\.inno-markdown\s+\[data-streamdown="code-block-actions"\]\s*\{[^}]*-webkit-backdrop-filter:\s*none;[^}]*backdrop-filter:\s*none;/);
		expect(css).toMatch(/\.inno-markdown,\s*\.inno-markdown-fullscreen\s*\{[^}]*--inno-content-control-size:/);
		const svgFrameTsx = await readFile(new URL("./react/markdown/SvgPreviewFrame.tsx", import.meta.url), "utf8");
		const svgFrameCode = svgFrameTsx.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
		expect(svgFrameCode).not.toContain("backdrop-blur");
		expect(svgFrameCode).toContain("will-change-[opacity,transform]");
	});

	it("never hides global Radix Dialog classes with legacy native :not([open]) selectors", async () => {
		const css = await readAppCss();
		expect(css).not.toMatch(/\.inno-home-dialog:not\(\[open\]\)/);
		expect(css).not.toMatch(/\.inno-ws-switch-dialog:not\(\[open\]\)/);
		expect(css).not.toMatch(/\.inno-prompt-dialog:not\(\[open\]\)/);
		expect(css).not.toMatch(/\.inno-confirm-dialog:not\(\[open\]\)/);
	});
});

describe("menu option data-disabled compatibility", () => {
	it("does not dim enabled cmdk options carrying data-disabled=\"false\" and keeps rules in @layer utilities", async () => {
		const css = await readAppCss();
		const menuTsx = await readFile(new URL("./react/ui/Menu.tsx", import.meta.url), "utf8");
		// base.css @layer base cursor rule excludes cmdk's data-disabled="false".
		expect(css).toContain(':not([aria-disabled="true"]):not([data-disabled=""]):not([data-disabled="true"])');
		// Keep utility-conflicting interactive overrides out of @layer components:
		// Tailwind @layer utilities (bg-transparent / cursor-pointer / bg-inno-surface-raised /
		// text-inno-text-subtle) unconditionally beat @layer components.
		expect(css).toMatch(/@layer\s+components\b/);
		const componentBlocks: string[] = [];
		const layerRe = /@layer\s+components\s*\{/g;
		let match: RegExpExecArray | null;
		while ((match = layerRe.exec(css)) !== null) {
			let depth = 1;
			let i = layerRe.lastIndex;
			const start = i;
			while (i < css.length && depth > 0) {
				if (css[i] === "{") depth += 1;
				else if (css[i] === "}") depth -= 1;
				i += 1;
			}
			componentBlocks.push(css.slice(start, i - 1));
		}
		const componentsCss = componentBlocks.join("\n");
		expect(componentsCss).not.toMatch(/\.inno-menu-option\b/);
		expect(componentsCss).not.toMatch(/\[data-disabled\b/);
		expect(componentsCss).not.toMatch(/\.inno-notice\.inno-popover-surface\b/);
		expect(componentsCss).not.toMatch(/\.inno-sidebar-activity\s*\{/);
		expect(componentsCss).not.toMatch(/\.inno-composer-subrow\b/);
		expect(css).not.toMatch(/\.inno-menu-option\[data-disabled\](?![\s\S]{0,0}:not)/);
		// Menu.tsx owns cmdk/Radix disabled and hover styling inside @layer utilities.
		expect(menuTsx).toContain("[&[data-disabled]:not([data-disabled=false])]:cursor-not-allowed");
		expect(menuTsx).toContain("[&[data-disabled]:not([data-disabled=false])]:opacity-[0.56]");
		expect(menuTsx).toContain(
			"[&:hover:not(:disabled):not([data-disabled='']):not([data-disabled='true']):not([aria-disabled='true'])]:bg-inno-surface-muted",
		);
	});
});

describe("Tailwind v4 cascade-layer guard for migrated UI primitives", () => {
	it("never lets unlayered legacy rules override SearchableSelect hover/selected backgrounds or horizontal ResizeHandle gradients", async () => {
		const css = await readAppCss();
		// Unlayered rules on SearchableSelect options/actions beat @layer utilities in SearchableSelect.tsx
		// and blank out cmdk hover + arrow-key highlights (`data-selected="true"`).
		expect(css).not.toMatch(/\.inno-ui-searchable-select-(?:option|action)[^{]*\{[^}]*\bbackground(?:-color)?\s*:/);
		// Unscoped `.inno-ui-resize-handle::after` beats ResizeHandle.tsx's horizontal left-to-right gradient.
		expect(css).not.toMatch(/\.inno-ui-resize-handle::after\b/);
		expect(css).toContain('.inno-ui-resize-handle[data-orientation="vertical"]::after');
		// Keep rail SegmentedControl focus rings inset inside the overflow-hidden 36px pill.
		expect(css).toMatch(/\.inno-ui-segmented-control--rail\s+\.inno-ui-segmented-control__option:focus-visible\s*\{[^}]*outline-offset:\s*-2px;/);
	});

	it("preserves disabled cursors, input hover borders, and keyboard focus rings across legacy overrides", async () => {
		const css = await readAppCss();
		// Redundant unlayered `cursor: pointer` beats Tailwind `disabled:cursor-not-allowed` on Button/MenuOption.
		for (const selector of [
			/\.inno-message-action\s*\{([^}]*)\}/,
			/\.inno-btw-docked-more\s*\{([^}]*)\}/,
			/\.inno-workspace-header\s+\.inno-workspace-header-button\s*\{([^}]*)\}/,
			/\.inno-smart-panel-pick\s*\{([^}]*)\}/,
		]) {
			const body = css.match(selector)?.[1] ?? "";
			expect(body).not.toMatch(/\bcursor:\s*pointer\b/);
		}
		// Hover feedback on legacy-styled controls; sidebar-more, smart-input, and
		// workspace controls migrated to Tailwind so unlayered CSS must not shadow them.
		const workspaceGroupListTsx = await readFile(new URL("./react/sidebar/WorkspaceGroupList.tsx", import.meta.url), "utf8");
		const smartInputSettingsTsx = await readFile(new URL("./react/settings/SmartInputSettings.tsx", import.meta.url), "utf8");
		const buttonTsx = await readFile(new URL("./react/ui/Button.tsx", import.meta.url), "utf8");
		const questionCardTsx = await readFile(new URL("./react/chat/QuestionCard.tsx", import.meta.url), "utf8");
		expect(css).not.toMatch(/\.inno-workspace-search-input\s*\{/);
		expect(css).not.toMatch(/\.inno-smart-panel-pick\s*\{/);
		expect(css).not.toMatch(/\.inno-btw-docked-more\s*\{/);
		expect(css).not.toMatch(/\.inno-workspace-header\s+\.inno-workspace-header-button\s*\{/);
		expect(css).not.toMatch(/\.inno-smart-set-(?:keyword|ext)-input\s*\{/);
		expect(smartInputSettingsTsx).toContain("inno-smart-set-keyword-input");
		expect(smartInputSettingsTsx).toContain("inno-smart-set-ext-input");
		expect(css).not.toMatch(/button\.inno-sidebar-more\s*\{[^}]*\bcolor\s*:/);
		expect(workspaceGroupListTsx).toMatch(/inno-sidebar-more[^"]*text-inno-text-subtle[^"]*enabled:hover:text-inno-text/);
		expect(css).toContain(".inno-settings-dialog .inno-settings-card .inno-ui-input:not(.inno-ui-input--bare):hover:not(:disabled)");
		// Resting `box-shadow: none` must not swallow keyboard `:focus-visible` rings.
		expect(css).not.toMatch(/\.inno-danger-button\.inno-ui-icon-button\s*\{/);
		expect(css).not.toMatch(/\.inno-composer\s+\.inno-composer-action\s*\{/);
		expect(css).not.toMatch(/\.inno-question-collapse-icon\b/);
		expect(buttonTsx).toContain('variant === "danger" && "bg-transparent shadow-none enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger"');
		expect(questionCardTsx).toMatch(/inno-question-collapse-icon[^"]*shadow-none/);
		expect(css).toContain(
			':root:not([data-inno-input-modality="pointer"]) .inno-settings-dialog .inno-settings-card :is(.inno-ui-select-trigger, .inno-secondary-button):focus-visible',
		);
	});
});

describe("typography scale, weights, mono fallback, and contrast tokens", () => {
	it("defines integer-px comfortable and compact scales with an 11px CJK floor", async () => {
		const css = await readAppCss();
		// Match block up to closing brace at column 0 because the comment inside :root mentions `html { font-size }`.
		const rootScale = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const compactScale = css.match(/:root\[data-ui-scale="compact"\]\s*\{([^}]*)\}/)?.[1] ?? "";

		for (const decl of [
			"--inno-font-size-2xs: 10px;",
			"--inno-font-size-micro: 11px;",
			"--inno-font-size-body-xs: 12px;",
			"--inno-font-size-caption: 13px;",
			"--inno-font-size-body-sm: 14px;",
			"--inno-font-size-body-md: 16px;",
			"--inno-font-size-body-lg: 18px;",
			"--inno-line-height-body-xs: 16px;",
			"--inno-line-height-body-sm: 20px;",
			"--inno-line-height-body-md: 24px;",
			"--inno-line-height-body-lg: 26px;",
			"--text-xl: 20px;",
			"--text-xl--line-height: 28px;",
			"--text-2xl: 24px;",
			"--text-2xl--line-height: 32px;",
		]) {
			expect(rootScale).toContain(decl);
		}

		for (const decl of [
			"--inno-ui-font-size: 13px;",
			"--inno-font-size-2xs: 10px;",
			"--inno-font-size-micro: 11px;",
			"--inno-font-size-body-xs: 11px;",
			"--inno-font-size-caption: 12px;",
			"--inno-font-size-body-sm: 13px;",
			"--inno-font-size-body-md: 15px;",
			"--inno-font-size-body-lg: 16px;",
			"--inno-line-height-body-xs: 16px;",
			"--inno-line-height-body-sm: 19px;",
			"--inno-line-height-body-md: 22px;",
			"--inno-line-height-body-lg: 22px;",
			"--text-xl: 18px;",
			"--text-xl--line-height: 24px;",
			"--text-2xl: 22px;",
			"--text-2xl--line-height: 28px;",
		]) {
			expect(compactScale).toContain(decl);
		}

		expect(rootScale).toContain("--font-weight-normal: var(--inno-font-weight-regular);");
		expect(rootScale).toContain("--font-weight-medium: var(--inno-font-weight-medium);");
		expect(rootScale).toContain("--font-weight-semibold: var(--inno-font-weight-semibold);");
		expect(rootScale).toContain("--font-weight-bold: var(--inno-font-weight-bold);");
		expect(rootScale).toMatch(/--font-mono:[^;]*PingFang SC[^;]*Microsoft YaHei UI[^;]*Microsoft YaHei[^;]*Noto Sans CJK SC[^;]*monospace;/);
		expect(rootScale).toContain("--default-mono-font-family: var(--font-mono);");
	});

	it("harmonizes markdown line-height across comfortable and compact scales on integer pixels", async () => {
		const css = await readAppCss();
		expect(css).toMatch(/\.inno-markdown\s*\{[^}]*line-height:\s*25px;/);
		expect(css).not.toMatch(/\.inno-markdown\s*\{[^}]*letter-spacing:/);
		expect(css).toMatch(/:root\[data-ui-scale="compact"\]\s+\.inno-markdown\s*\{[^}]*line-height:\s*23px;/);
	});

	it("keeps accessible contrast values for subtle dark text and light warning/danger tokens", async () => {
		const css = await readAppCss();
		const themesCss = await readFile(new URL("./themes.css", import.meta.url), "utf8");
		// readAppCss() only inlines ./styles/*.css, so read ./themes.css directly.
		const lightTheme = themesCss.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/)?.[1] ?? "";
		const darkTheme = themesCss.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(lightTheme).toContain("--inno-warning: #9a5200;");
		expect(lightTheme).toContain("--inno-danger: #be1f1c;");
		expect(lightTheme).toContain("--inno-sidebar-title-rest: #34373a;");
		expect(lightTheme).toContain("--inno-sidebar-title-active: #000000;");
		expect(darkTheme).toContain("--inno-text-subtle: #ababab;");
		expect(darkTheme).toContain("--inno-sidebar-title-rest: #b8b8b8;");
		expect(darkTheme).toContain("--inno-sidebar-title-active: #ffffff;");
		expect(css).toContain("--inno-warning: #9a5200;");
		expect(css).toContain("--inno-danger: #be1f1c;");
		expect(css).toContain("--inno-sidebar-title-rest: #34373a;");
		expect(css).toContain("--inno-sidebar-title-active: #000000;");
	});

	it("hydrates data-ui-scale before first paint in index.html", async () => {
		const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
		expect(html).toContain('localStorage.getItem("inno-ui-scale")');
		expect(html).toContain('document.documentElement.dataset.uiScale = uiScale === "compact" ? "compact" : "comfortable";');
	});
});

describe("desktop sidebar divider", () => {
	it("places the single moving 1px divider on the main pane edge, keeps hover-to-pin morph transitions, and unifies titlebar + rail chrome", async () => {
		const css = await readAppCss();
		const themesCss = await readFile(new URL("./themes.css", import.meta.url), "utf8");
		const pinnedSidebarRule = css.match(/\.app-layout--desktop\.app-layout--notebook\.app-layout--sidebar-expanded\s+\.inno-desktop-sidebar-panel\.is-pinned,\s*\.app-layout--desktop\.app-layout--chat\.app-layout--sidebar-expanded\s+\.inno-desktop-sidebar-panel\.is-pinned\s*\{([^}]*)\}/)?.[1] ?? "";
		const pinnedVisibleRule = css.match(/\.app-layout--desktop\.app-layout--notebook\.app-layout--sidebar-expanded\s+\.inno-desktop-sidebar-panel\.is-pinned\.is-visible,\s*\.app-layout--desktop\.app-layout--chat\.app-layout--sidebar-expanded\s+\.inno-desktop-sidebar-panel\.is-pinned\.is-visible\s*\{([^}]*)\}/)?.[1] ?? "";
		const collapsingSidebarRule = css.match(/\.app-layout--desktop\.app-layout--notebook\s+\.inno-desktop-sidebar-panel\.is-pinned\.is-collapsing,\s*\.app-layout--desktop\.app-layout--chat\s+\.inno-desktop-sidebar-panel\.is-pinned\.is-collapsing\s*\{([^}]*)\}/)?.[1] ?? "";
		const mainDividerRule = css.match(/\.app-layout--desktop\.app-layout--chat\s+\.inno-desktop-workbench,\s*\.app-layout--desktop\.app-layout--notebook\s+\.inno-desktop-notebook-content\s*\{([^}]*)\}/)?.[1] ?? "";
		const sidebarItemsTsx = await readFile(new URL("./react/sidebar/SidebarItems.tsx", import.meta.url), "utf8");
		expect(pinnedSidebarRule).toContain("border: 1px solid transparent;");
		expect(pinnedSidebarRule).toContain("border-radius: 0;");
		expect(pinnedSidebarRule).toContain("box-shadow: none;");
		expect(pinnedSidebarRule).not.toMatch(/\b(?:top|bottom|left|border-radius)\s+var\(--inno-dur-modal\)/);
		// Keep transition-delay: 0s unlayered after .is-pinned so visibility flips
		// immediately instead of stalling hidden for 220ms on expand / page switch.
		expect(pinnedVisibleRule).toContain("transition-delay: 0s;");
		expect(collapsingSidebarRule).toContain("z-index: 3;");
		expect(collapsingSidebarRule).toContain("clip-path: inset(0 100% 0 0);");
		expect(sidebarItemsTsx).toContain("borderRadius: isPreview ? 12 : 0");
		expect(sidebarItemsTsx).toContain("<motion.section");
		expect(sidebarItemsTsx).toContain("layout={enableMorphFlip}");
		expect(sidebarItemsTsx).toContain("layoutDependency={isPreview}");
		expect(sidebarItemsTsx).toContain("ease: [0.22, 1, 0.36, 1]");
		expect(mainDividerRule).toContain("border-left: 1px solid var(--inno-border);");
		expect(css).toMatch(/\.inno-desktop-chat-shell\.is-collapsed:not\(\.is-sidebar-grid-transitioning\)\s+\.inno-desktop-workbench[\s\S]*?border-left-color:\s*transparent/);
		expect(css).toMatch(/\.inno-desktop-sidebar-rail\s*\{[^}]*border-right:\s*1px solid var\(--inno-border\)/);
		expect(css).toMatch(/\.app-layout\s*>\s*\.inno-window-chrome--chat-grid\s*\{[^}]*inset:\s*0 0 auto 0;[^}]*border-bottom:\s*1px solid var\(--inno-border\)/);
		expect(css).toMatch(/\.inno-window-chrome-page-header\s*\{[^}]*inset:\s*0 0 auto 0;[^}]*border-bottom:\s*1px solid var\(--inno-border\)/);
		expect(themesCss).toContain("--inno-sidebar-rail-bg: var(--inno-window-chrome-bg);");
	});

	it("anchors .inno-desktop-sidebar below the toolbar with height: auto across all desktop pages so the bottom rail account icon is never clipped", async () => {
		const css = await readAppCss();
		const unifiedRailRule = css.match(/\.app-layout--desktop\s*>\s*\.inno-desktop-sidebar\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(unifiedRailRule).toContain("position: absolute;");
		expect(unifiedRailRule).toContain("top: var(--inno-window-chrome-height);");
		expect(unifiedRailRule).toContain("bottom: 0;");
		expect(unifiedRailRule).toContain("height: auto;");
		expect(unifiedRailRule).toContain("width: var(--sidebar-rail-w);");
		expect(css).not.toMatch(/\.app-layout--desktop:not\(\.app-layout--chat\):not\(\.app-layout--notebook\)\s*>\s*\.inno-desktop-sidebar\s*\{/);
	});
});

describe("trace title sweep shimmer", () => {
	it("drives left-to-right text shimmer purely with GPU-composited translateX pairs and reduced-motion fallbacks", async () => {
		const css = await readAppCss();
		const primitivesTsx = await readFile(new URL("./react/chat/TraceTimelinePrimitives.tsx", import.meta.url), "utf8");
		const sweepKeyframes = css.match(/@keyframes\s+inno-trace-shimmer\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const counterKeyframes = css.match(/@keyframes\s+inno-trace-shimmer-counter\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		const reducedMotion = [...css.matchAll(/:root\[data-effective-motion="reduce"\]\s*\{([\s\S]*?)\n\}/g)]
			.map((match) => match[1])
			.join("\n");

		expect(sweepKeyframes).toContain("translateX(-100%)");
		expect(sweepKeyframes).toContain("translateX(100%)");
		expect(sweepKeyframes).not.toContain("background-position");
		expect(sweepKeyframes).not.toContain("opacity");
		expect(counterKeyframes).toContain("translateX(100%)");
		expect(counterKeyframes).toContain("translateX(-100%)");
		expect(reducedMotion).toContain(".inno-trace-title-shimmer-mask");
		expect(reducedMotion).toContain(".inno-trace-title-shimmer-text");
		expect(reducedMotion).toMatch(/\.inno-trace-title-shimmer\s*\{[^}]*opacity:\s*0/);
		expect(primitivesTsx).toContain("[mask-image:linear-gradient(105deg,");
		expect(primitivesTsx).toContain("will-change-transform");
		expect(primitivesTsx).toContain("[animation:inno-trace-shimmer_2.2s_linear_infinite]");
		expect(primitivesTsx).toContain("[animation:inno-trace-shimmer-counter_2.2s_linear_infinite]");
	});
});

describe("welcome vertical positioning", () => {
	it("uses continuous cqh sizing without narrow-width/745px top-padding jumps or a 160px ceiling", async () => {
		const css = await readAppCss();
		const layoutRule = css.match(/\.inno-chat-welcome-layout--brief\s*\{([^}]*)\}/)?.[1] ?? "";
		const compactTransformRule = css.match(/\.inno-welcome--compact \.inno-chat-welcome-stage--brief\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(layoutRule).toContain("padding: max(24px, calc(30cqh - 140px)) 0 0;");
		expect(compactTransformRule).toContain("transform: translateY(max(0px, calc(20cqh - 40px)));");
		expect(css).not.toMatch(/@media\s*\(max-height:\s*745px\)\s*\{\s*\.inno-chat-welcome-layout--brief/);
		expect(css).not.toMatch(/@media\s*\(max-width:\s*730px\)\s*\{\s*\.inno-chat-welcome-layout--brief/);
	});

	it("uses reversible parallax hover transitions without stroke-erasing redraws or sheen sweeps", async () => {
		const homeCss = await readFile(new URL("./styles/home.css", import.meta.url), "utf8");
		expect(homeCss).not.toContain("innoWelcomeStrokeRedraw");
		expect(homeCss).not.toContain("innoWelcomeTriangleBreath");
		expect(homeCss).not.toContain("innoWelcomeTwinkle");
		expect(homeCss).not.toContain("inno-welcome-mark-sheen");
		expect(homeCss).not.toContain("inno-welcome-accent-sheen");
		expect(homeCss).toContain(".inno-welcome-mark:hover .inno-welcome-mark-facet");
		expect(homeCss).toContain(".inno-welcome-mark:hover .inno-welcome-mark-star");
		expect(homeCss).toContain(".inno-welcome-mark:hover + span .inno-welcome-accent-line");
		expect(homeCss).toContain(".inno-welcome-accent:hover .inno-welcome-accent-line");
	});
});

describe("desktop narrow-window workspace width", () => {
	it("keeps --workspace-w aligned with JS panel fitting instead of overriding it with vw breakpoints", async () => {
		const css = await readAppCss();
		// Opening a default 420px workspace from the 480px desktop floor expands to 900px (<= 960px).
		// Any vw @media override splits --workspace-w from DesktopWorkbench's --inno-chat-reserved-width.
		const narrowHalfOverrides = [...css.matchAll(/@media\s*\(max-width:\s*(?:820|960)px\)\s*\{([\s\S]*?)\n\}/g)]
			.map((match) => match[1])
			.join("\n");
		expect(narrowHalfOverrides).not.toMatch(/\.app-layout--workspace-half\s*\{[^}]*--workspace-w:/);
	});

	it("keeps right window-expansion geometry pixel-aligned with the post-expansion full-bleed split pane", async () => {
		const css = await readAppCss();
		const tabPanelRule = css.match(/\.app-layout--desktop\.app-layout--chat\[data-window-expanding="right"\]\s+\.workspace-panel--merged\s*>\s*\.inno-ui-tab-panel\s*\{([^}]*)\}/)?.[1] ?? "";
		const chromeExpandRule = css.match(/\.app-layout--desktop\.app-layout--chat\[data-window-expanding="right"\]\s*>\s*\.inno-window-chrome\.inno-window-chrome--chat-grid\s*\{([^}]*)\}/)?.[1] ?? "";

		// Subtract the 1px left border of .workspace-panel--merged so the tab panel
		// keeps the exact same inner content width before, during, and after expansion.
		expect(tabPanelRule).toContain("min-width: max(0px, calc(var(--workspace-w) - 1px));");
		// One Grid column tracks the expanding split edge across divider, tabs, terminal, and ask.
		expect(chromeExpandRule).toContain("--inno-chrome-right-col: calc(100% - var(--inno-expanding-split-left));");
		expect(chromeExpandRule).toContain("transition: none;");
	});
});

describe("composer narrow-width icon collapse", () => {
	it("collapses workspace and model triggers to 32px icon buttons alongside permission at <=460px", async () => {
		const css = await readAppCss();
		const block = css.match(/@container\s*\(max-width:\s*460px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
		expect(block).toContain(".inno-composer-subrow .inno-workspace-switcher-trigger");
		expect(block).toContain(".inno-composer-subrow .inno-composer-model-trigger");
		expect(block).toContain(".inno-composer--conversation .inno-composer-model-trigger");
		expect(block).toContain(".inno-composer-subrow .inno-workspace-switcher-label");
		expect(block).toContain(".inno-composer-subrow .inno-workspace-switcher-chevron");
		expect(block).toContain(".inno-composer-subrow .inno-composer-model-label");
		expect(block).toContain(".inno-composer-subrow .inno-composer-model-thinking");
		expect(block).toContain(".inno-composer-subrow .inno-composer-model-chevron");
		expect(block).toContain(".inno-composer--conversation .inno-composer-model-label");
		expect(block).toContain(".inno-composer--conversation .inno-composer-model-thinking");
		expect(block).toContain(".inno-composer--conversation .inno-composer-model-chevron");
	});
});

describe("smart-input placeholder selection visibility", () => {
	it("scopes transparent textarea::selection away from empty placeholder-shown inputs", async () => {
		const css = await readAppCss();
		expect(css).not.toContain(".inno-smart-wrap.is-active textarea.inno-composer-textarea::selection");
		const rule = css.match(/\.inno-smart-wrap\.is-active textarea\.inno-composer-textarea:not\(:placeholder-shown\)::selection\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(rule).toContain("background: transparent !important;");
		expect(rule).toContain("color: transparent !important;");
	});
});

describe("conversation minimap inset alignment", () => {
	it("keeps the same 16px inset for messages and composer regardless of minimap visibility", async () => {
		const baseCss = await readFile(new URL("./styles/base.css", import.meta.url), "utf8");
		const conversationTsx = await readFile(new URL("./react/chat/ChatConversation.tsx", import.meta.url), "utf8");
		const minimapTsx = await readFile(new URL("./react/ConversationMinimap.tsx", import.meta.url), "utf8");

		expect(baseCss).not.toContain("@property --inno-conversation-inset");
		expect(conversationTsx.match(/\[--inno-conversation-inset:[^\]]+\]/g)).toEqual(["[--inno-conversation-inset:16px]"]);
		expect(conversationTsx).not.toContain("data-minimap-visible");
		expect(conversationTsx).toMatch(/chat-scroll [^"]*px-\[var\(--inno-conversation-inset\)\]/);
		expect(conversationTsx).toMatch(/inno-conversation-composer-layer [^"]*px-\[var\(--inno-conversation-inset\)\]/);
		expect(conversationTsx).toMatch(/inno-conversation-composer-content [^"]*mx-auto w-full max-w-6xl/);
		expect(minimapTsx).toMatch(/conversation-minimap [^"]*absolute [^"]*left-0 [^"]*w-\[var\(--inno-conversation-inset\)\]/);
		expect(minimapTsx).toContain("@min-[800px]/conversation-stage:visible");
		expect(minimapTsx).not.toContain("@min-[42rem]/conversation-stage");
	});
});
