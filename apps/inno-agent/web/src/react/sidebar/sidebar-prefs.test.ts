import { describe, expect, it } from "vitest";
import { channelClass, formatFullTime, formatTime } from "./sidebar-prefs.js";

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

	it("preserves web pill background and non-web badges", () => {
		expect(channelClass("web")).toContain("bg-[var(--inno-surface-muted)]");
		expect(channelClass("feishu")).toContain("bg-[var(--inno-success-bg)]");
		expect(channelClass("cli")).toContain("bg-[var(--inno-accent-soft)]");
	});
});
