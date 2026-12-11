import { describe, expect, it, vi } from "vitest";
import { checkLatestVersion, compareVersions } from "./version-check.js";

describe("compareVersions", () => {
	it("orders semver strings with optional v prefix and prereleases", () => {
		expect(compareVersions("0.8.1", "0.8.0")).toBeGreaterThan(0);
		expect(compareVersions("v0.8.0", "0.8.0")).toBe(0);
		expect(compareVersions("0.7.9", "0.8.0")).toBeLessThan(0);
		expect(compareVersions("1.0.0", "1.0.0-beta.1")).toBeGreaterThan(0);
	});
});

describe("checkLatestVersion", () => {
	it("skips outbound requests when developer skipUpdateCheck is enabled", async () => {
		const fetchImpl = vi.fn();
		const res = await checkLatestVersion({
			skipUpdateCheck: true,
			currentVersion: "0.8.0",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(res.status).toBe("skipped");
		expect(res.skipped).toBe(true);
		expect(res.hasUpdate).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("reports an available update when GitHub release tag is newer", async () => {
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				tag_name: "v0.9.0",
				html_url: "https://github.com/hhyqhh/inno-agent/releases/tag/v0.9.0",
				name: "v0.9.0",
				body: "Bug fixes",
			}),
		}));
		const res = await checkLatestVersion({
			currentVersion: "0.8.0",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(res.status).toBe("available");
		expect(res.hasUpdate).toBe(true);
		expect(res.latestVersion).toBe("0.9.0");
		expect(res.releaseUrl).toBe("https://github.com/hhyqhh/inno-agent/releases/tag/v0.9.0");
	});

	it("treats 404 (no published releases yet) as not-available", async () => {
		const fetchImpl = vi.fn(async () => ({ ok: false, status: 404 }));
		const res = await checkLatestVersion({
			currentVersion: "0.8.0",
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});
		expect(res.status).toBe("not-available");
		expect(res.hasUpdate).toBe(false);
	});
});
