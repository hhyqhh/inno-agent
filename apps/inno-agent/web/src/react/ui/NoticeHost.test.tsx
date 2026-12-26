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

		act(() => {
			morphNotice("scheduled:occ-1", {
				tone: "neutral",
				title: "已跳过本次学习计划时段",
				duration: 2000,
			});
		});
		expect(screen.queryByText("定时任务「每日精读」已就绪")).toBeNull();
		expect(screen.getByText("已跳过本次学习计划时段")).toBeTruthy();

		const card = screen.getByRole("status");
		expect(card.classList.contains("is-morphing")).toBe(true);
		expect(card.style.height).toBe("");
		expect(card.style.transition).toBe("");
		const progressBar = card.querySelector<HTMLElement>(".inno-notice-progress-bar");
		expect(progressBar?.style.animationDuration).toBe("2000ms");

		act(() => {
			vi.advanceTimersByTime(250);
		});
		expect(card.classList.contains("is-morphing")).toBe(false);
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
});
