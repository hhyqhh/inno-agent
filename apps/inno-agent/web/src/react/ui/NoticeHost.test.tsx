// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { clearNotices, dismissNotice, morphNotice, NoticeHost, pushNotice, upsertNotice } from "./NoticeHost.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallbackOrParams?: string | Record<string, unknown>, params?: Record<string, unknown>) => {
			const template = typeof fallbackOrParams === "string" ? fallbackOrParams : key;
			const vars = typeof fallbackOrParams === "object" ? fallbackOrParams : params;
			if (!vars) return template;
			return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ""));
		},
	}),
}));

afterEach(() => {
	clearNotices();
	cleanup();
	vi.useRealTimers();
});

describe("NoticeHost", () => {
	it("deduplicates notices with the same id and increments count badge", () => {
		render(<NoticeHost />);
		act(() => {
			pushNotice({ id: "narrow", tone: "warning", title: "窗口宽度不足" });
			pushNotice({ id: "narrow", tone: "warning", title: "窗口宽度不足" });
		});

		expect(screen.getAllByText("窗口宽度不足")).toHaveLength(1);
		expect(screen.getByText("×2")).toBeTruthy();
	});

	it("morphs a banner in-place into a compact receipt toast", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		act(() => {
			upsertNotice("scheduled:occ-1", {
				kind: "banner",
				tone: "accent",
				title: "定时任务「每日精读」已就绪",
				description: "15 秒后自动开始",
				duration: 15_000,
			});
		});
		expect(screen.getByText("定时任务「每日精读」已就绪")).toBeTruthy();
		expect(screen.getByText("15 秒后自动开始")).toBeTruthy();
		const slot = screen.getByText("15 秒后自动开始").closest("[data-notice-uid]");
		const uid = slot?.getAttribute("data-notice-uid");
		expect(uid).toBeTruthy();

		act(() => {
			morphNotice("scheduled:occ-1", {
				tone: "neutral",
				title: "已跳过本次学习计划时段",
				duration: 2000,
			});
		});
		expect(screen.queryByText("定时任务「每日精读」已就绪")).toBeNull();
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();

		const receipt = screen.getByText("已跳过本次学习计划时段").closest("[data-notice-uid]");
		expect(receipt).toBe(slot);
		expect(receipt?.getAttribute("data-notice-uid")).toBe(uid);
		expect(document.querySelectorAll("[data-notice-uid]")).toHaveLength(1);
		expect(receipt?.querySelector(".is-toast")).toBeTruthy();
		expect(receipt?.querySelector(".inno-notice-progress-bar, [role=timer]")).toBeNull();
	});

	it("uses a single deadline ring across updates, including a partially elapsed reminder", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		const onExpire = vi.fn();
		const reminder = {
			kind: "banner" as const, title: "每日精读", meta: "未处理将再次提醒",
			duration: 10000, deadlineMs: Date.now() + 6000, onExpire,
		};
		act(() => { upsertNotice("pending", { ...reminder, description: "6 秒后收起" }); });
		const timer = screen.getByRole("timer");
		const arc = timer.querySelector<SVGCircleElement>("circle:last-child");
		expect(arc?.style.animationDuration).toBe("10000ms");
		expect(arc?.style.animationDelay).toBe("-4000ms");
		fireEvent.mouseEnter(timer);
		act(() => {
			vi.advanceTimersByTime(1000);
			upsertNotice("pending", { ...reminder, description: "5 秒后收起" });
		});
		expect(screen.getByText("5 秒后收起")).toBe(timer);
		expect(timer.querySelector("circle:last-child")).toBe(arc);
		expect(arc?.style.animationDelay).toBe("-4000ms");
		expect(screen.getByText("未处理将再次提醒")).toBeTruthy();
		act(() => { vi.advanceTimersByTime(5100); });
		expect(onExpire).toHaveBeenCalledTimes(1);
	});

	it("preserves per-toast hover timing and action semantics without a second Radix timeout", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		const onClick = vi.fn();
		act(() => {
			pushNotice({ title: "同步失败", description: "检查网络", duration: 1000,
				action: { label: "重试", dismissOnClick: false, onClick } });
			pushNotice({ title: "其他提示", duration: 1000 });
		});
		const card = screen.getByText("检查网络").closest(".inno-notice")!;
		fireEvent.mouseEnter(card);
		act(() => { vi.advanceTimersByTime(6500); });
		expect(screen.queryByText("其他提示")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(onClick).toHaveBeenCalledTimes(1);
		act(() => { vi.advanceTimersByTime(500); });
		expect(screen.getByText("同步失败")).toBeTruthy();
		fireEvent.mouseLeave(card);
		act(() => { vi.advanceTimersByTime(1500); });
		expect(screen.queryByText("同步失败")).toBeNull();
	});

	it("keeps banner actions outside the Radix tab sequence and targets the active toast scope with F8", () => {
		render(<NoticeHost />);
		act(() => {
			pushNotice({ title: "聊天", scope: "chat" });
			pushNotice({ title: "文档", scope: "workspace" });
			pushNotice({ title: "任务", scope: "workspace", kind: "banner", action: { label: "执行" } });
		});
		const viewport = screen.getByText("文档").closest(".inno-notice-stack");
		expect(viewport).toBeTruthy();
		expect(screen.getByRole("button", { name: "执行" }).closest(".inno-notice-stack")).toBeNull();
		fireEvent.keyDown(document, { key: "F8", code: "F8" });
		expect(document.activeElement).toBe(viewport);
	});

	it("dispatches each explicit close only once across Radix and the global Escape handler", () => {
		vi.useFakeTimers();
		const onDismiss = vi.fn();
		render(<NoticeHost />);
		act(() => {
			pushNotice({ title: "常驻", duration: 0, onDismiss, dismissOnEscape: false });
			pushNotice({ title: "临时", duration: 0, onDismiss });
		});
		fireEvent.keyDown(screen.getByText("临时"), { key: "Escape" });
		expect(onDismiss).toHaveBeenCalledTimes(1);
		act(() => { vi.advanceTimersByTime(500); });
		expect(screen.queryByText("临时")).toBeNull();
		fireEvent.keyDown(screen.getByText("常驻"), { key: "Escape" });
		expect(onDismiss).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "关闭" }));
		expect(onDismiss).toHaveBeenCalledTimes(2);
		act(() => { vi.advanceTimersByTime(500); });
		expect(screen.queryByText("常驻")).toBeNull();
	});

	it("auto-dismisses a morphed receipt toast after its duration without hover pause", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		act(() => {
			upsertNotice("scheduled:occ-2", {
				kind: "banner",
				tone: "accent",
				title: "定时任务「每日精读」已就绪",
				duration: 15_000,
			});
		});
		act(() => {
			morphNotice("scheduled:occ-2", {
				tone: "neutral",
				title: "已跳过本次学习计划时段",
				duration: 2000,
			});
		});
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();

		act(() => {
			vi.advanceTimersByTime(1900);
		});
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();

		act(() => {
			vi.advanceTimersByTime(600);
		});
		expect(screen.queryByText("已跳过本次学习计划时段")).toBeNull();
	});

	it("reclaims a leaving banner in-place instead of pushing a second toast below it", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		act(() => {
			upsertNotice("scheduled:occ-race", {
				kind: "banner",
				tone: "accent",
				title: "定时任务「每日精读」已就绪",
				duration: 15_000,
			});
		});

		// Simulate a poll dismissing the banner right before morphNotice runs.
		act(() => {
			dismissNotice("scheduled:occ-race");
			morphNotice("scheduled:occ-race", {
				tone: "neutral",
				title: "已跳过本次学习计划时段",
				duration: 2000,
			});
		});

		expect(screen.getAllByRole("status")).toHaveLength(1);
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();

		// The cancelled exit timer (430ms) must not remove the morphed toast prematurely.
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();
	});

	it("shows at most 3 notices and folds overflow into an expandable pill", () => {
		render(<NoticeHost />);
		act(() => {
			pushNotice({ title: "Notice 1" });
			pushNotice({ title: "Notice 2" });
			pushNotice({ title: "Notice 3" });
			pushNotice({ title: "Notice 4" });
		});

		expect(screen.getByText(/还有 1 条通知/)).toBeTruthy();
		fireEvent.click(screen.getByText(/还有 1 条通知/));
		expect(screen.getByText("Notice 1")).toBeTruthy();
		expect(screen.getByText("Notice 4")).toBeTruthy();
	});

	it("dismisses a notice smoothly on Escape and removes it after exit animation", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		act(() => {
			pushNotice({ title: "Dismiss me", duration: 10_000 });
		});
		expect(screen.getByText("Dismiss me")).toBeTruthy();

		fireEvent.keyDown(window, { key: "Escape" });
		act(() => {
			vi.advanceTimersByTime(450);
		});
		expect(screen.queryByText("Dismiss me")).toBeNull();
	});

	it("dismisses programmatically via dismissNotice", () => {
		vi.useFakeTimers();
		render(<NoticeHost />);
		let uid = 0;
		act(() => {
			uid = pushNotice({ title: "Programmatic", duration: 0 });
		});
		act(() => {
			dismissNotice(uid);
			vi.advanceTimersByTime(450);
		});
		expect(screen.queryByText("Programmatic")).toBeNull();
	});

	it("anchors notices centered over their triggering region and below workspace toolbars", () => {
		const chatPane = document.createElement("main");
		chatPane.className = "inno-desktop-chat-content";
		chatPane.getBoundingClientRect = () => ({
			left: 240,
			top: 40,
			right: 760,
			bottom: 840,
			width: 520,
			height: 800,
			x: 240,
			y: 40,
			toJSON: () => ({}),
		});
		const workspacePane = document.createElement("aside");
		workspacePane.id = "workspace-preview";
		workspacePane.setAttribute("data-state", "open");
		workspacePane.getBoundingClientRect = () => ({
			left: 760,
			top: 40,
			right: 1360,
			bottom: 840,
			width: 600,
			height: 800,
			x: 760,
			y: 40,
			toJSON: () => ({}),
		});
		const toolbar = document.createElement("div");
		toolbar.className = "inno-workspace-content-toolbar";
		toolbar.getBoundingClientRect = () => ({
			left: 760,
			top: 40,
			right: 1360,
			bottom: 80,
			width: 600,
			height: 40,
			x: 760,
			y: 40,
			toJSON: () => ({}),
		});
		workspacePane.appendChild(toolbar);
		document.body.append(chatPane, workspacePane);

		try {
			render(<NoticeHost />);
			act(() => {
				pushNotice({ scope: "chat", title: "主聊天提醒" });
				pushNotice({ scope: "workspace", title: "已存为工作区笔记" });
			});

			const chatHost = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="chat"]');
			const workspaceHost = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="workspace"]');
			expect(chatHost).toBeTruthy();
			expect(workspaceHost).toBeTruthy();
			// chat width=520 => maxWidth=496, left=240+(520-496)/2=252, right=auto
			expect(chatHost?.style.left).toBe("252px");
			expect(chatHost?.style.right).toBe("auto");
			expect(chatHost?.style.width).toBe("496px");
			expect(chatHost?.style.top).toBe("50px");
			// workspace width=600 => maxWidth=560, left=760+(600-560)/2=780, top=toolbar.bottom(80)+10=90
			expect(workspaceHost?.style.left).toBe("780px");
			expect(workspaceHost?.style.right).toBe("auto");
			expect(workspaceHost?.style.width).toBe("560px");
			expect(workspaceHost?.style.top).toBe("90px");
		} finally {
			chatPane.remove();
			workspacePane.remove();
		}
	});

	it("anchors window-scoped notices over the chat pane (excluding the left sidebar) and falls back to full viewport when settings modal is open", () => {
		const chatPane = document.createElement("main");
		chatPane.className = "inno-desktop-chat-content";
		chatPane.getBoundingClientRect = () => ({
			left: 300,
			top: 40,
			right: 900,
			bottom: 840,
			width: 600,
			height: 800,
			x: 300,
			y: 40,
			toJSON: () => ({}),
		});
		document.body.append(chatPane);

		try {
			const { unmount } = render(<NoticeHost />);
			act(() => {
				pushNotice({ scope: "window", title: "全局更新提示" });
			});

			const windowHost = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="window"]');
			expect(windowHost).toBeTruthy();
			// chat width=600 => maxWidth=560, left=300+(600-560)/2=320, top=40+10=50
			expect(windowHost?.style.left).toBe("320px");
			expect(windowHost?.style.right).toBe("auto");
			expect(windowHost?.style.width).toBe("560px");
			expect(windowHost?.style.top).toBe("50px");

			unmount();
			clearNotices();

			const settingsDialog = document.createElement("div");
			settingsDialog.className = "inno-settings-dialog";
			settingsDialog.getBoundingClientRect = () => ({
				left: 150,
				top: 60,
				right: 1130,
				bottom: 740,
				width: 980,
				height: 680,
				x: 150,
				y: 60,
				toJSON: () => ({}),
			});
			document.body.append(settingsDialog);

			try {
				render(<NoticeHost />);
				act(() => {
					pushNotice({ scope: "window", title: "设置内全局提示" });
				});

				const modalWindowHost = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="window"]');
				expect(modalWindowHost).toBeTruthy();
				// No inline left/top when settings modal is open -> falls back to viewport-centered CSS
				expect(modalWindowHost?.style.left).toBe("");
				expect(modalWindowHost?.style.top).toBe("");
			} finally {
				settingsDialog.remove();
			}
		} finally {
			chatPane.remove();
		}
	});

	it("re-centers an open auto-scoped notice when navigating from chat to a feature page or opening settings", async () => {
		const chatPane = document.createElement("main");
		chatPane.className = "inno-desktop-chat-content";
		chatPane.getBoundingClientRect = () => ({
			left: 300,
			top: 40,
			right: 1100,
			bottom: 840,
			width: 800,
			height: 800,
			x: 300,
			y: 40,
			toJSON: () => ({}),
		});
		document.body.append(chatPane);

		const jobsPanel = document.createElement("div");
		jobsPanel.className = "inno-feature-page-panel";
		jobsPanel.getBoundingClientRect = () => ({
			left: 48,
			top: 44,
			right: 1248,
			bottom: 840,
			width: 1200,
			height: 796,
			x: 48,
			y: 44,
			toJSON: () => ({}),
		});

		const settingsDialog = document.createElement("div");
		settingsDialog.className = "inno-settings-dialog";
		settingsDialog.getBoundingClientRect = () => ({
			left: 150,
			top: 60,
			right: 1130,
			bottom: 740,
			width: 980,
			height: 680,
			x: 150,
			y: 60,
			toJSON: () => ({}),
		});

		const flush = async () => {
			await act(async () => {
				await Promise.resolve();
				await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
			});
		};

		try {
			render(<NoticeHost />);
			act(() => {
				upsertNotice("scheduled:occ-route", {
					kind: "banner",
					tone: "accent",
					title: "定时任务已就绪",
					description: "10 秒后自动开始",
					duration: 15_000,
				});
			});

			const host = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="auto"]');
			expect(host?.style.left).toBe("420px");
			expect(host?.style.top).toBe("50px");

			chatPane.remove();
			document.body.append(jobsPanel);
			await flush();

			// jobsPanel width=1200 => maxWidth=560, left=48+(1200-560)/2=368, top=44+10=54
			expect(host?.style.left).toBe("368px");
			expect(host?.style.top).toBe("54px");
			expect(host?.style.width).toBe("560px");

			document.body.append(settingsDialog);
			await flush();

			expect(host?.style.left).toBe("");
			expect(host?.style.top).toBe("");

			settingsDialog.remove();
			await flush();

			expect(host?.style.left).toBe("368px");
			expect(host?.style.top).toBe("54px");
		} finally {
			chatPane.remove();
			jobsPanel.remove();
			settingsDialog.remove();
		}
	});

	it("recovers anchoring when a previously hidden ancestor becomes visible again", async () => {
		const wrapper = document.createElement("div");
		wrapper.setAttribute("aria-hidden", "true");
		const jobsPanel = document.createElement("div");
		jobsPanel.className = "inno-feature-page-panel";
		// Start collapsed so resolveScopeAnchorElement returns null (observedEl === null).
		Object.defineProperty(jobsPanel, "getBoundingClientRect", {
			configurable: true,
			value: () => ({
				left: 48,
				top: 44,
				right: 1248,
				bottom: 840,
				width: 0,
				height: 0,
				x: 48,
				y: 44,
				toJSON: () => ({}),
			}),
		});
		wrapper.append(jobsPanel);
		document.body.append(wrapper);

		const flush = async () => {
			await act(async () => {
				await Promise.resolve();
				await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
			});
		};

		try {
			render(<NoticeHost />);
			act(() => {
				pushNotice({ scope: "window", title: "恢复锚定测试" });
			});
			const host = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="window"]');
			expect(host?.style.left).toBe("");

			// Ancestor becomes visible and panel gets layout dimensions.
			Object.defineProperty(jobsPanel, "getBoundingClientRect", {
				configurable: true,
				value: () => ({
					left: 48,
					top: 44,
					right: 1248,
					bottom: 840,
					width: 1200,
					height: 796,
					x: 48,
					y: 44,
					toJSON: () => ({}),
				}),
			});
			wrapper.removeAttribute("aria-hidden");
			await flush();

			expect(host?.style.left).toBe("368px");
			expect(host?.style.top).toBe("54px");
		} finally {
			wrapper.remove();
		}
	});

	it("keeps a persistent dismissible banner visible until the user explicitly closes it", () => {
		vi.useFakeTimers();
		const onDismiss = vi.fn();
		render(<NoticeHost />);

		act(() => {
			upsertNotice("in-app-reminder:rem_1", {
				kind: "banner",
				tone: "accent",
				title: "晚间未打卡提醒",
				description: "今日学习打卡尚未完成，记得抽空完成学习计划。",
				meta: "打卡提醒 · 12月26日 21:30",
				duration: 0,
				pauseOnHover: false,
				dismissible: true,
				dismissOnEscape: false,
				onDismiss,
			});
		});

		expect(screen.queryByRole("timer")).toBeNull();
		expect(screen.getByText("晚间未打卡提醒")).toBeTruthy();
		expect(screen.getByText("今日学习打卡尚未完成，记得抽空完成学习计划。")).toBeTruthy();

		// Must not auto-dismiss over time or on Escape.
		act(() => {
			vi.advanceTimersByTime(60 * 60_000);
		});
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.getByText("晚间未打卡提醒")).toBeTruthy();
		expect(onDismiss).not.toHaveBeenCalled();

		// Clicking the explicit close button invokes onDismiss and removes the banner.
		fireEvent.click(screen.getByRole("button", { name: "关闭" }));
		expect(onDismiss).toHaveBeenCalledTimes(1);
		act(() => {
			vi.advanceTimersByTime(500);
		});
		expect(screen.queryByText("晚间未打卡提醒")).toBeNull();
	});

	it("places banner meta and compact xs actions in one shared footer row", () => {
		render(<NoticeHost />);
		act(() => {
			upsertNotice("scheduled:occ-footer", {
				kind: "banner",
				tone: "accent",
				title: "每日学习复习",
				description: "45 秒后收起",
				meta: "如未处理，15 分钟后再次提醒",
				deadlineMs: Date.now() + 45_000,
				duration: 60_000,
				action: { label: "立即执行", variant: "primary" },
				secondaryAction: { label: "跳过", variant: "ghost" },
			});
		});

		const meta = screen.getByText("如未处理，15 分钟后再次提醒");
		const footer = meta.closest(".inno-notice-footer");
		const runBtn = screen.getByRole("button", { name: "立即执行" });
		const skipBtn = screen.getByRole("button", { name: "跳过" });
		expect(footer).toBeTruthy();
		expect(runBtn.closest(".inno-notice-footer")).toBe(footer);
		expect(skipBtn.closest(".inno-notice-footer")).toBe(footer);
		expect(runBtn.className).toContain("inno-ui-button--xs");
		expect(skipBtn.className).toContain("inno-ui-button--xs");
	});

	it("tracks anchor geometry live while dragging the sidebar splitter", () => {
		const originalResizeObserver = globalThis.ResizeObserver;
		const observerState: { callback: ResizeObserverCallback | null } = { callback: null };
		const observedElements = new Set<Element>();
		class FakeResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				observerState.callback = cb;
			}
			observe(target: Element) {
				observedElements.add(target);
			}
			unobserve(target: Element) {
				observedElements.delete(target);
			}
			disconnect() {
				observedElements.clear();
			}
		}
		globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

		let paneRect = { left: 260, top: 40, width: 940, height: 800 };
		const chatPane = document.createElement("main");
		chatPane.className = "inno-desktop-chat-content";
		chatPane.getBoundingClientRect = () => ({
			...paneRect,
			right: paneRect.left + paneRect.width,
			bottom: paneRect.top + paneRect.height,
			x: paneRect.left,
			y: paneRect.top,
			toJSON: () => ({}),
		});
		document.body.append(chatPane);

		try {
			render(<NoticeHost />);
			act(() => {
				upsertNotice("scheduled:occ-drag", {
					kind: "banner",
					tone: "accent",
					title: "每日学习复习",
					description: "45 秒后收起",
					meta: "如未处理，15 分钟后再次提醒",
					deadlineMs: Date.now() + 45_000,
					duration: 60_000,
				});
			});

			const host = document.querySelector<HTMLElement>('.inno-notice-host[data-notice-scope="auto"]');
			// Initial: left=260 + (940-560)/2 = 450
			expect(host?.style.left).toBe("450px");
			expect(observedElements.has(chatPane)).toBe(true);

			// Simulate active left-sidebar drag (isLiveLayoutResizing() === true).
			document.body.classList.add("inno-ui-resizing-columns");
			paneRect = { left: 400, top: 40, width: 800, height: 800 };
			observerState.callback?.([] as ResizeObserverEntry[], {} as ResizeObserver);

			// Must follow immediately without waiting for drag end or 150ms debounce:
			// left=400 + (800-560)/2 = 520
			expect(host?.style.left).toBe("520px");
			expect(host?.style.width).toBe("560px");

			// Dragging further narrows below 560+24 => width and left both track live.
			paneRect = { left: 720, top: 40, width: 480, height: 800 };
			observerState.callback?.([] as ResizeObserverEntry[], {} as ResizeObserver);
			// maxWidth=480-24=456, left=720+(480-456)/2=732
			expect(host?.style.width).toBe("456px");
			expect(host?.style.left).toBe("732px");
		} finally {
			document.body.classList.remove("inno-ui-resizing-columns");
			chatPane.remove();
			globalThis.ResizeObserver = originalResizeObserver;
		}
	});

	it("merges auto banners and chat/window toasts targeting the same pane into one host without overlapping", () => {
		const chatPane = document.createElement("main");
		chatPane.className = "inno-desktop-chat-content";
		chatPane.getBoundingClientRect = () => ({
			left: 260,
			top: 40,
			right: 1200,
			bottom: 840,
			width: 940,
			height: 800,
			x: 260,
			y: 40,
			toJSON: () => ({}),
		});
		document.body.append(chatPane);

		try {
			render(<NoticeHost />);
			act(() => {
				upsertNotice("scheduled:occ-merge", {
					kind: "banner",
					tone: "accent",
					title: "每日学习复习",
					description: "40 秒后收起",
					meta: "如未处理，15 分钟后再次提醒",
					deadlineMs: Date.now() + 40_000,
					duration: 60_000,
				});
				pushNotice({ scope: "chat", tone: "success", title: "已复制到剪贴板" });
				pushNotice({ scope: "window", tone: "neutral", title: "发送后将重新生成后续对话" });
			});

			const hosts = document.querySelectorAll<HTMLElement>(".inno-notice-host");
			expect(hosts).toHaveLength(1);
			expect(hosts[0].contains(screen.getByText("每日学习复习"))).toBe(true);
			expect(hosts[0].contains(screen.getByText("已复制到剪贴板"))).toBe(true);
			expect(hosts[0].contains(screen.getByText("发送后将重新生成后续对话"))).toBe(true);
		} finally {
			chatPane.remove();
		}
	});

	it("skips re-emitting identical upsertNotice payloads while still applying real updates", () => {
		render(<NoticeHost />);
		const deadlineMs = Date.now() + 30_000;
		const payload = {
			kind: "banner" as const,
			tone: "accent" as const,
			title: "每日精读",
			description: "30 秒后收起",
			meta: "如未处理，15 分钟后再次提醒",
			deadlineMs,
			duration: 60_000,
			action: { label: "立即执行", variant: "primary" as const, disabled: false, dismissOnClick: false, onClick: () => {} },
		};
		let uid1 = 0;
		let uid2 = 0;
		act(() => {
			uid1 = upsertNotice("scheduled:same", payload);
		});
		const titleNode = screen.getByText("每日精读");
		act(() => {
			uid2 = upsertNotice("scheduled:same", { ...payload, action: { ...payload.action, onClick: () => {} } });
		});
		expect(uid2).toBe(uid1);
		expect(screen.getByText("每日精读")).toBe(titleNode);

		act(() => {
			upsertNotice("scheduled:same", { ...payload, description: "29 秒后收起" });
		});
		expect(screen.getByText("29 秒后收起")).toBeTruthy();
	});
});
