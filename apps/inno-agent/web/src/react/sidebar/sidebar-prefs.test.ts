import { describe, expect, it } from "vitest";
import {
	channelLabel,
	readSidebarRowMode,
	formatFullTime,
	formatTime,
	readCollapsedGroups,
	readCollapsedSections,
	SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY,
	SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY,
	writeCollapsedGroups,
	writeCollapsedSections,
} from "./sidebar-prefs.js";

describe("sidebar-prefs", () => {
	const nowDate = new Date(2026, 11, 1, 12, 0, 0);
	const now = nowDate.getTime();
	const earlyToday = new Date(2026, 11, 1, 0, 30, 0).getTime();

	it("formats today as HH:mm and earlier timestamps as relative time in Chinese", () => {
		const todayMorning = new Date(2026, 11, 1, 9, 15, 0);
		expect(formatTime(todayMorning.toISOString(), undefined, now)).toBe(
			todayMorning.toLocaleString("zh-CN", { hour: "2-digit", minute: "2-digit" }),
		);
		expect(formatTime(new Date(2026, 10, 30, 23, 59, 30).toISOString(), undefined, new Date(2026, 11, 1, 0, 0, 10).getTime())).toBe("刚刚");
		expect(formatTime(new Date(2026, 10, 30, 23, 55, 0).toISOString(), undefined, earlyToday)).toBe("35分钟前");
		expect(formatTime(new Date(2026, 10, 30, 21, 0, 0).toISOString(), undefined, earlyToday)).toBe("3小时前");
		expect(formatTime(new Date(2026, 10, 29, 12, 0, 0).toISOString(), undefined, now)).toBe("2天前");
		expect(formatTime(new Date(2026, 9, 1, 12, 0, 0).toISOString(), undefined, now)).toBe("61天前");
	});

	it("uses i18n translator for earlier dates and falls back on invalid timestamps", () => {
		const enMap: Record<string, string> = {
			"sidebar.timeJustNow": "Just now",
			"sidebar.timeMinutesAgo": "{{count}}m",
			"sidebar.timeHoursAgo": "{{count}}h",
			"sidebar.timeDaysAgo": "{{count}}d",
		};
		const t = (key: string, opts?: Record<string, unknown>) =>
			(enMap[key] ?? key).replace("{{count}}", String(opts?.count ?? ""));

		expect(formatTime(new Date(2026, 10, 30, 23, 59, 40).toISOString(), t, new Date(2026, 11, 1, 0, 0, 10).getTime())).toBe("Just now");
		expect(formatTime(new Date(2026, 10, 30, 23, 55, 0).toISOString(), t, earlyToday)).toBe("35m");
		expect(formatTime(new Date(2026, 10, 30, 18, 30, 0).toISOString(), t, earlyToday)).toBe("6h");
		expect(formatTime(new Date(2026, 10, 28, 10, 0, 0).toISOString(), t, now)).toBe("3d");
		expect(formatTime("not-a-date", t, now)).toBe("not-a-date");
	});

	it("formats full timestamp for tooltip and falls back on invalid input", () => {
		const full = formatFullTime("2026-11-29T15:11:00.000Z", "zh-CN");
		expect(full).toContain("2026");
		expect(formatFullTime("invalid-iso", "zh-CN")).toBe("invalid-iso");
	});

	it("keeps readable channel names for screen readers and previews", () => {
		expect(channelLabel("scheduler", (key) => key)).toBe("sidebar.channelScheduler");
		expect(channelLabel("feishu", (key) => key)).toBe("Feishu");
		expect(channelLabel("cli", (key) => key)).toBe("CLI");
	});

	it("defaults to two lines when there is no saved row mode", () => {
		expect(readSidebarRowMode()).toBe("double");
	});

	it("persists and restores collapsed workspace groups and sections", () => {
		const store = new Map<string, string>();
		const mockWindow = {
			localStorage: {
				getItem: (key: string) => store.get(key) ?? null,
				setItem: (key: string, value: string) => { store.set(key, value); },
				clear: () => { store.clear(); },
			},
		};
		const prevWindow = (globalThis as { window?: unknown }).window;
		(globalThis as { window?: unknown }).window = mockWindow;
		try {
			expect(readCollapsedGroups()).toBeNull();
			expect(readCollapsedSections()).toEqual({ pinned: false, projects: false, recent: false });

			writeCollapsedGroups(new Set(["archived", "ws-1"]));
			expect(readCollapsedGroups()).toEqual(new Set(["archived", "ws-1"]));

			writeCollapsedSections({ pinned: true, projects: false, recent: true });
			expect(readCollapsedSections()).toEqual({ pinned: true, projects: false, recent: true });

			mockWindow.localStorage.setItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY, "not-json");
			mockWindow.localStorage.setItem(SIDEBAR_COLLAPSED_SECTIONS_STORAGE_KEY, "not-json");
			expect(readCollapsedGroups()).toBeNull();
			expect(readCollapsedSections()).toEqual({ pinned: false, projects: false, recent: false });
		} finally {
			if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
			else (globalThis as { window?: unknown }).window = prevWindow;
		}
	});
});
