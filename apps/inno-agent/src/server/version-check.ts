import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "../logger.js";

export const DEFAULT_UPDATE_REPO = "hhyqhh/inno-agent";
export const DEFAULT_RELEASES_PAGE = `https://github.com/${DEFAULT_UPDATE_REPO}/releases`;

export interface VersionCheckResult {
	status: "available" | "not-available" | "skipped" | "error";
	currentVersion: string;
	latestVersion: string | null;
	hasUpdate: boolean;
	releaseUrl: string;
	releaseName?: string | null;
	publishedAt?: string | null;
	releaseNotes?: string | null;
	skipped?: boolean;
	error?: string;
}

let cachedVersionPromise: Promise<string> | null = null;

/** Read app version from apps/inno-agent/package.json once and cache it. */
export function getAppVersion(): Promise<string> {
	if (!cachedVersionPromise) {
		const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
		cachedVersionPromise = readFile(pkgPath, "utf8")
			.then((raw) => {
				const parsed = JSON.parse(raw) as { version?: unknown };
				return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.0.0";
			})
			.catch(() => "0.0.0");
	}
	return cachedVersionPromise;
}

/**
 * Compare two semver-like strings (e.g. "v0.8.1" vs "0.8.0").
 * Returns >0 if `a > b`, <0 if `a < b`, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
	const parse = (raw: string) => {
		const cleaned = raw.trim().replace(/^v/i, "");
		const [main, pre] = cleaned.split("-", 2);
		const parts = main.split(".").map((n) => {
			const num = Number.parseInt(n, 10);
			return Number.isFinite(num) ? num : 0;
		});
		while (parts.length < 3) parts.push(0);
		return { parts, pre: pre ?? null };
	};
	const pa = parse(a);
	const pb = parse(b);
	for (let i = 0; i < Math.max(pa.parts.length, pb.parts.length); i++) {
		const diff = (pa.parts[i] ?? 0) - (pb.parts[i] ?? 0);
		if (diff !== 0) return diff;
	}
	// Release version > prerelease of same numeric tuple.
	if (pa.pre === null && pb.pre !== null) return 1;
	if (pa.pre !== null && pb.pre === null) return -1;
	if (pa.pre !== null && pb.pre !== null) return pa.pre.localeCompare(pb.pre);
	return 0;
}

export interface CheckLatestVersionOptions {
	skipUpdateCheck?: boolean;
	currentVersion?: string;
	fetchImpl?: typeof fetch;
	updateUrl?: string;
	repo?: string;
}

export async function checkLatestVersion(options: CheckLatestVersionOptions = {}): Promise<VersionCheckResult> {
	const currentVersion = options.currentVersion ?? (await getAppVersion());
	const repo = options.repo ?? process.env.INNO_UPDATE_REPO ?? DEFAULT_UPDATE_REPO;
	const releasesFallbackUrl = `https://github.com/${repo}/releases`;

	if (options.skipUpdateCheck) {
		return {
			status: "skipped",
			currentVersion,
			latestVersion: null,
			hasUpdate: false,
			releaseUrl: releasesFallbackUrl,
			skipped: true,
		};
	}

	const endpoint = options.updateUrl
		?? process.env.INNO_UPDATE_URL
		?? `https://api.github.com/repos/${repo}/releases/latest`;
	const fetchFn = options.fetchImpl ?? fetch;

	try {
		const res = await fetchFn(endpoint, {
			headers: {
				Accept: "application/vnd.github+json",
				"User-Agent": `inno-agent/${currentVersion}`,
			},
			signal: AbortSignal.timeout(8_000),
		});

		// GitHub returns 404 when a repo has no published releases yet.
		if (res.status === 404) {
			return {
				status: "not-available",
				currentVersion,
				latestVersion: currentVersion,
				hasUpdate: false,
				releaseUrl: releasesFallbackUrl,
			};
		}

		if (!res.ok) {
			return {
				status: "error",
				currentVersion,
				latestVersion: null,
				hasUpdate: false,
				releaseUrl: releasesFallbackUrl,
				error: `HTTP ${res.status}`,
			};
		}

		const data = (await res.json()) as Record<string, unknown>;
		const rawTag = typeof data.tag_name === "string"
			? data.tag_name
			: typeof data.version === "string"
				? data.version
				: "";
		const latestVersion = rawTag.trim().replace(/^v/i, "") || null;
		const releaseUrl = typeof data.html_url === "string" && data.html_url.trim()
			? data.html_url.trim()
			: typeof data.url === "string" && /^https?:\/\//i.test(data.url)
				? data.url.trim()
				: releasesFallbackUrl;
		const releaseName = typeof data.name === "string" && data.name.trim() ? data.name.trim() : null;
		const publishedAt = typeof data.published_at === "string" ? data.published_at : null;
		const releaseNotes = typeof data.body === "string" && data.body.trim() ? data.body.trim() : null;

		if (!latestVersion) {
			return {
				status: "not-available",
				currentVersion,
				latestVersion: currentVersion,
				hasUpdate: false,
				releaseUrl,
			};
		}

		const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
		return {
			status: hasUpdate ? "available" : "not-available",
			currentVersion,
			latestVersion,
			hasUpdate,
			releaseUrl,
			releaseName,
			publishedAt,
			releaseNotes,
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : "Network error";
		logger.warn({ err }, "Version check failed");
		return {
			status: "error",
			currentVersion,
			latestVersion: null,
			hasUpdate: false,
			releaseUrl: releasesFallbackUrl,
			error: message,
		};
	}
}
