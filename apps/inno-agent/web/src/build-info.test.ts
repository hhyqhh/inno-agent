import { describe, expect, it } from "vitest";
import { formatIsoDate, getBuildInfo } from "./build-info.js";

describe("build-info", () => {
	it("normalizes valid commit metadata and builds the GitHub commit URL", () => {
		const info = getBuildInfo({
			VITE_INNO_COMMIT_SHA: "BEA0192634567890ABCDEF1234567890ABCDEF12",
			VITE_INNO_COMMIT_TIME: "2026-12-30T03:20:00Z",
			VITE_INNO_BUILD_DIRTY: "1",
		});
		expect(info).toEqual({
			commitSha: "bea0192634567890abcdef1234567890abcdef12",
			shortSha: "bea01926",
			commitTime: "2026-12-30T03:20:00Z",
			dirty: true,
			commitUrl: "https://github.com/hhyqhh/inno-agent/commit/bea0192634567890abcdef1234567890abcdef12",
		});
	});

	it("returns nulls and blocks malformed commit SHAs from creating links", () => {
		expect(getBuildInfo(undefined)).toEqual({
			commitSha: null,
			shortSha: null,
			commitTime: null,
			dirty: false,
			commitUrl: null,
		});
		const info = getBuildInfo({
			VITE_INNO_COMMIT_SHA: "javascript:alert(1)",
			VITE_INNO_COMMIT_SHORT_SHA: "../bad",
			VITE_INNO_COMMIT_TIME: "not-a-date",
		});
		expect(info).toEqual({
			commitSha: null,
			shortSha: null,
			commitTime: null,
			dirty: false,
			commitUrl: null,
		});
	});

	it("formats valid ISO dates and rejects invalid timestamps", () => {
		expect(formatIsoDate("2026-12-28T10:15:00Z")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(formatIsoDate("2026-12-28T10:15:00Z", true)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
		expect(formatIsoDate("invalid")).toBeNull();
		expect(formatIsoDate(null)).toBeNull();
	});
});
