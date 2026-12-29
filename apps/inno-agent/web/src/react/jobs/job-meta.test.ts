import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	computeLocalNextRunPreview,
	isScheduledJobOneShot,
	JOB_HERO_ART,
	JOB_TASK_TYPE_ICONS,
	QUICK_PRESETS,
	TASK_TYPE_IDS,
} from "./job-meta.js";

describe("job-meta icons and schedule helpers", () => {
	it("bundles distinct gradient SVG icons for all 8 task types and the hero illustration", () => {
		const iconDir = resolve(process.cwd(), "apps/inno-agent/web/public/job-icons");
		const paths = TASK_TYPE_IDS.map((id) => JOB_TASK_TYPE_ICONS[id]);
		expect(new Set(paths).size).toBe(TASK_TYPE_IDS.length);
		for (const id of TASK_TYPE_IDS) {
			expect(existsSync(resolve(iconDir, `${id}.svg`))).toBe(true);
		}
		expect(JOB_HERO_ART).toContain("hero-calendar.svg");
		expect(existsSync(resolve(iconDir, "hero-calendar.svg"))).toBe(true);
		// Ensure the 4 quick presets never repeat icons.
		expect(new Set(QUICK_PRESETS.map((p) => JOB_TASK_TYPE_ICONS[p.taskType])).size).toBe(QUICK_PRESETS.length);
	});

	it("computes local next-run previews for structured schedules and returns null for custom cron", () => {
		const now = new Date(2026, 11, 29, 10, 0, 0, 0); // Tue Dec 29 2026 10:00
		expect(computeLocalNextRunPreview({ frequency: "daily", hour: 9, minute: 0, weekdays: [], day: 1, date: "", cron: "" }, now)?.getDate()).toBe(30);
		expect(computeLocalNextRunPreview({ frequency: "daily", hour: 18, minute: 30, weekdays: [], day: 1, date: "", cron: "" }, now)?.getDate()).toBe(29);
		expect(computeLocalNextRunPreview({ frequency: "custom", hour: 9, minute: 0, weekdays: [], day: 1, date: "", cron: "*/15 * * * *" }, now)).toBeNull();
		const once = computeLocalNextRunPreview({ frequency: "once", hour: 14, minute: 15, weekdays: [], day: 1, date: "2027-01-05", cron: "" }, now);
		expect(once?.getFullYear()).toBe(2027);
		expect(once?.getMonth()).toBe(0);
		expect(once?.getDate()).toBe(5);
	});

	it("identifies one-shot jobs by runAt or fully pinned date-time cron", () => {
		expect(isScheduledJobOneShot({ cron: "0 9 * * *", runAt: "2027-01-05T01:00:00.000Z" })).toBe(true);
		expect(isScheduledJobOneShot({ cron: "30 14 28 2 *" })).toBe(true);
		expect(isScheduledJobOneShot({ cron: "0 9 * * *" })).toBe(false);
	});
});
