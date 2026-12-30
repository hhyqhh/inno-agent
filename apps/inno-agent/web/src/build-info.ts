const DEFAULT_GITHUB_REPO = "hhyqhh/inno-agent";
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface BuildInfo {
	commitSha: string | null;
	shortSha: string | null;
	commitTime: string | null;
	dirty: boolean;
	commitUrl: string | null;
}

/** Read build metadata injected by Vite; returns empty fields cleanly under Vitest or non-git builds. */
export function getBuildInfo(env: Partial<ImportMetaEnv> | undefined = import.meta.env): BuildInfo {
	const rawSha = typeof env?.VITE_INNO_COMMIT_SHA === "string" ? env.VITE_INNO_COMMIT_SHA.trim() : "";
	const commitSha = COMMIT_SHA_RE.test(rawSha) ? rawSha.toLowerCase() : null;
	const rawShort = typeof env?.VITE_INNO_COMMIT_SHORT_SHA === "string" ? env.VITE_INNO_COMMIT_SHORT_SHA.trim() : "";
	const shortSha = COMMIT_SHA_RE.test(rawShort)
		? rawShort.toLowerCase().slice(0, 8)
		: commitSha
			? commitSha.slice(0, 8)
			: null;
	const rawTime = typeof env?.VITE_INNO_COMMIT_TIME === "string" ? env.VITE_INNO_COMMIT_TIME.trim() : "";
	const commitTime = rawTime && Number.isFinite(Date.parse(rawTime)) ? rawTime : null;
	const dirty = env?.VITE_INNO_BUILD_DIRTY === "1";

	return {
		commitSha,
		shortSha,
		commitTime,
		dirty,
		commitUrl: commitSha ? `https://github.com/${DEFAULT_GITHUB_REPO}/commit/${commitSha}` : null,
	};
}

/** Format an ISO timestamp as stable local `YYYY-MM-DD` (or `YYYY-MM-DD HH:mm` when `withTime` is true). */
export function formatIsoDate(iso: string | null | undefined, withTime = false): string | null {
	if (typeof iso !== "string" || !iso.trim()) return null;
	const date = new Date(iso);
	if (!Number.isFinite(date.getTime())) return null;
	const parts = new Intl.DateTimeFormat("en-CA", {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const } : {}),
	}).formatToParts(date);
	const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
	const day = `${pick("year")}-${pick("month")}-${pick("day")}`;
	return withTime ? `${day} ${pick("hour")}:${pick("minute")}` : day;
}
