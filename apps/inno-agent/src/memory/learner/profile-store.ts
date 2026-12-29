import { join } from "node:path";
import {
	appendJsonl,
	appendJsonlAsync,
	getFileRevision,
	getFileRevisionAsync,
	readJson,
	readJsonAsync,
	readJsonl,
	readJsonlAsync,
	readJsonlTail,
	readJsonlTailAsync,
	updateJsonLockedAsync,
	withFileLockAsync,
	writeJson,
} from "../../storage/file-store.js";
import { type LearnerProfile, type LearningEvent, createDefaultProfile } from "./types.js";
import { applyLearningEventToProfile } from "./auto-profile.js";

const PROFILE_FILE = "profile.json";
const EVENTS_FILE = "events.jsonl";

/** events.jsonl is rolled to a timestamped archive once it exceeds this size. */
const EVENTS_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Tail window for `loadRecentEvents`. Events are small JSON records, so this
 * holds far more than the handful a context pack needs — while never
 * re-reading the whole (up to EVENTS_MAX_BYTES) log.
 */
const EVENTS_TAIL_BYTES = 256 * 1024;

/**
 * Load the learner profile. Returns a default empty profile if not found.
 */
export function loadProfile(dataDir: string): LearnerProfile {
	return readJson<LearnerProfile>(join(dataDir, PROFILE_FILE), createDefaultProfile());
}

export async function loadProfileAsync(dataDir: string): Promise<LearnerProfile> {
	return readJsonAsync<LearnerProfile>(join(dataDir, PROFILE_FILE), createDefaultProfile());
}

/**
 * Save the learner profile (increments version, updates timestamp).
 */
export function saveProfile(dataDir: string, profile: LearnerProfile): void {
	profile.version += 1;
	profile.updated_at = new Date().toISOString();
	writeJson(join(dataDir, PROFILE_FILE), profile);
}

/**
 * Cross-process locked read-modify-write for `profile.json`.
 * Returning `null` from `mutator` aborts the write cleanly (e.g. missing target).
 */
export async function updateProfileLockedAsync(
	dataDir: string,
	mutator: (current: LearnerProfile) => LearnerProfile | null | Promise<LearnerProfile | null>,
): Promise<LearnerProfile> {
	const filePath = join(dataDir, PROFILE_FILE);
	let changed = false;
	const finalProfile = await updateJsonLockedAsync<LearnerProfile>(
		filePath,
		createDefaultProfile(),
		async (diskProfile) => {
			const next = await mutator(diskProfile);
			if (!next) return diskProfile;
			changed = true;
			next.version += 1;
			next.updated_at = new Date().toISOString();
			return next;
		},
	);
	return changed ? finalProfile : await loadProfileAsync(dataDir);
}

const dedupeKeyCache = new Map<string, { revision: string; keys: Set<string> }>();

function setDedupeCache(eventsPath: string, revision: string, keys: Set<string>): void {
	if (dedupeKeyCache.size >= 16 && !dedupeKeyCache.has(eventsPath)) {
		const oldest = dedupeKeyCache.keys().next().value;
		if (oldest !== undefined) dedupeKeyCache.delete(oldest);
	}
	dedupeKeyCache.set(eventsPath, { revision, keys });
}

/**
 * Record a learning event by appending to events.jsonl. The log is rotated at
 * EVENTS_MAX_BYTES; `loadEvents` (and therefore `rebuildProfileFromEvents`)
 * only replays the current segment — older segments stay on disk as archives.
 */
export function recordEvent(dataDir: string, event: LearningEvent): boolean {
	const eventsPath = join(dataDir, EVENTS_FILE);
	if (event.dedupe_key) {
		const rev = getFileRevision(eventsPath);
		let cached = dedupeKeyCache.get(eventsPath);
		if (!cached || cached.revision !== rev) {
			const keys = new Set<string>();
			for (const item of readJsonl<LearningEvent>(eventsPath)) {
				if (item.dedupe_key) keys.add(item.dedupe_key);
			}
			cached = { revision: rev, keys };
			setDedupeCache(eventsPath, rev, keys);
		}
		if (cached.keys.has(event.dedupe_key)) return false;
		appendJsonl(eventsPath, event, { maxBytes: EVENTS_MAX_BYTES });
		cached.keys.add(event.dedupe_key);
		cached.revision = getFileRevision(eventsPath);
		return true;
	}
	appendJsonl(eventsPath, event, { maxBytes: EVENTS_MAX_BYTES });
	return true;
}

/** Cross-process locked & non-blocking event append with atomic dedupe_key guard. */
export async function recordEventAsync(dataDir: string, event: LearningEvent): Promise<boolean> {
	const eventsPath = join(dataDir, EVENTS_FILE);
	return withFileLockAsync(eventsPath, async () => {
		if (event.dedupe_key) {
			const rev = await getFileRevisionAsync(eventsPath);
			let cached = dedupeKeyCache.get(eventsPath);
			if (!cached || cached.revision !== rev) {
				const keys = new Set<string>();
				for (const item of await readJsonlAsync<LearningEvent>(eventsPath)) {
					if (item.dedupe_key) keys.add(item.dedupe_key);
				}
				cached = { revision: rev, keys };
				setDedupeCache(eventsPath, rev, keys);
			}
			if (cached.keys.has(event.dedupe_key)) return false;
			await appendJsonlAsync(eventsPath, event, { maxBytes: EVENTS_MAX_BYTES });
			cached.keys.add(event.dedupe_key);
			cached.revision = await getFileRevisionAsync(eventsPath);
			return true;
		}
		await appendJsonlAsync(eventsPath, event, { maxBytes: EVENTS_MAX_BYTES });
		return true;
	});
}

/**
 * Record a learning event and immediately fold deterministic signals into the
 * learner profile. This makes L1 useful even when the model only remembers to
 * record an event and skips a separate profile update call.
 */
export function recordEventAndUpdateProfile(dataDir: string, event: LearningEvent): LearnerProfile {
	const recorded = recordEvent(dataDir, event);
	const profile = loadProfile(dataDir);
	if (!recorded) return profile;
	if (applyLearningEventToProfile(profile, event)) {
		saveProfile(dataDir, profile);
	}
	return profile;
}

/** Locked non-blocking variant for async agent tools. */
export async function recordEventAndUpdateProfileAsync(
	dataDir: string,
	event: LearningEvent,
): Promise<LearnerProfile> {
	const recorded = await recordEventAsync(dataDir, event);
	if (!recorded) return loadProfileAsync(dataDir);
	return updateProfileLockedAsync(dataDir, (profile) =>
		applyLearningEventToProfile(profile, event) ? profile : null,
	);
}

/**
 * Check whether the learner profile is effectively empty (new user).
 * Returns true when no goals, knowledge states, summary, or preferences
 * have been recorded — indicating a first-time user who needs onboarding.
 */
export function isProfileEmpty(profile: LearnerProfile): boolean {
	return profile.goals.length === 0
		&& profile.knowledge_states.length === 0
		&& profile.profile_summary === ""
		&& !(profile.directions?.some((d) => d.active))
		&& profile.preferences.explanation_style.length === 0
		&& profile.preferences.practice_style.length === 0;
}

/**
 * Load all recorded learning events. Full replay — used by
 * `rebuildProfileFromEvents`. Per-turn callers should use `loadRecentEvents`.
 */
export function loadEvents(dataDir: string): LearningEvent[] {
	return readJsonl<LearningEvent>(join(dataDir, EVENTS_FILE));
}

export async function loadEventsAsync(dataDir: string): Promise<LearningEvent[]> {
	return readJsonlAsync<LearningEvent>(join(dataDir, EVENTS_FILE));
}

/**
 * Load only the most recent learning events, read from the tail of
 * events.jsonl. The per-turn context pack needs just the last few events, so
 * it must not re-read and re-parse the whole (rotated, up to EVENTS_MAX_BYTES)
 * log on every turn.
 */
export function loadRecentEvents(dataDir: string, count: number, tailBytes: number = EVENTS_TAIL_BYTES): LearningEvent[] {
	return readJsonlTail<LearningEvent>(join(dataDir, EVENTS_FILE), tailBytes).slice(-count);
}

export async function loadRecentEventsAsync(
	dataDir: string,
	count: number,
	tailBytes: number = EVENTS_TAIL_BYTES,
): Promise<LearningEvent[]> {
	return (await readJsonlTailAsync<LearningEvent>(join(dataDir, EVENTS_FILE), tailBytes)).slice(-count);
}
