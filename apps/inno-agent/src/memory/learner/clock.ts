export interface LearnerClock {
	now(): Date;
}

export const systemLearnerClock: LearnerClock = {
	now: () => new Date(),
};

export function createFixedLearnerClock(fixed: Date | string): LearnerClock {
	const ms = typeof fixed === "string" ? Date.parse(fixed) : fixed.getTime();
	if (!Number.isFinite(ms)) {
		throw new Error(`Invalid clock timestamp: ${String(fixed)}`);
	}
	return {
		now: () => new Date(ms),
	};
}

/**
 * Parse an explicit ISO timestamp query/body parameter cleanly.
 * Returns `undefined` when omitted or blank, and `null` when malformed so routes can return HTTP 400.
 */
export function parseAsOfTimestamp(raw?: string | null): Date | null | undefined {
	if (raw === undefined || raw === null) return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	const ms = Date.parse(trimmed);
	if (!Number.isFinite(ms)) return null;
	return new Date(ms);
}
