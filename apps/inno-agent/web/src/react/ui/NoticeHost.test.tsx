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
});
