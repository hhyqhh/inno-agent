import { readdirSync, type Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	appendJsonl,
	appendJsonlAsync,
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
// Archives are part of the learning ledger. The general log retention cap would
// permanently remove evidence needed for rebuilds and retry deduplication.
const EVENT_ROTATION = { maxBytes: 10 * 1024 * 1024, maxArchives: -1 };

/**
 * Tail window for `loadRecentEvents`. Events are small JSON records, so this
 * holds far more than the handful a context pack needs — while never
 * re-reading the whole log.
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

function ledgerSegments(entries: Dirent[]): string[] {
	const archives = entries
		.filter((entry) => entry.isFile() && entry.name.startsWith(`${EVENTS_FILE}.`) && entry.name.endsWith(".archive"))
		.map((entry) => entry.name)
		.sort();
	return [...archives, EVENTS_FILE];
}

/** Caller owns the event lock across directory enumeration and the active segment read. */
async function readLedgerAsync(dataDir: string): Promise<LearningEvent[]> {
	const entries = await readdir(dataDir, { withFileTypes: true });
	const events: LearningEvent[] = [];
	for (const name of ledgerSegments(entries)) {
		for (const event of await readJsonlAsync<LearningEvent>(join(dataDir, name))) events.push(event);
	}
	return events;
}

export function recordEvent(dataDir: string, event: LearningEvent): boolean {
	if (event.dedupe_key && loadEvents(dataDir).some((item) => item.dedupe_key === event.dedupe_key)) return false;
	appendJsonl(join(dataDir, EVENTS_FILE), event, EVENT_ROTATION);
	return true;
}

/** Deduplication and the projection snapshot must see exactly the same ledger prefix. */
export async function recordEventWithSnapshotAsync(
	dataDir: string,
	event: LearningEvent,
): Promise<{ recorded: boolean; event: LearningEvent; events: LearningEvent[] }> {
	const eventsPath = join(dataDir, EVENTS_FILE);
	return withFileLockAsync(eventsPath, async () => {
		const events = await readLedgerAsync(dataDir);
		const duplicate = event.dedupe_key && events.find((item) => item.dedupe_key === event.dedupe_key);
		if (duplicate) return { recorded: false, event: duplicate, events };
		await appendJsonlAsync(eventsPath, event, EVENT_ROTATION);
		events.push(event);
		return { recorded: true, event, events };
	});
}

export async function recordEventAsync(dataDir: string, event: LearningEvent): Promise<boolean> {
	if (event.dedupe_key) return (await recordEventWithSnapshotAsync(dataDir, event)).recorded;
	const eventsPath = join(dataDir, EVENTS_FILE);
	await withFileLockAsync(eventsPath, () => appendJsonlAsync(eventsPath, event, EVENT_ROTATION));
	return true;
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
	// On a dedupe_key retry after a crash between event append and profile update,
	// replay the committed event idempotently so profile projection is not skipped forever.
	const committed = event.dedupe_key
		? (await recordEventWithSnapshotAsync(dataDir, event)).event
		: (await recordEventAsync(dataDir, event), event);
	return updateProfileLockedAsync(dataDir, (profile) =>
		applyLearningEventToProfile(profile, committed) ? profile : null,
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
	let entries: Dirent[];
	try {
		entries = readdirSync(dataDir, { withFileTypes: true });
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	return ledgerSegments(entries).flatMap((name) => readJsonl<LearningEvent>(join(dataDir, name)));
}

export async function loadEventsAsync(dataDir: string): Promise<LearningEvent[]> {
	// A rotation between listing archives and reading events.jsonl would skip a segment.
	return withFileLockAsync(join(dataDir, EVENTS_FILE), () => readLedgerAsync(dataDir));
}

/**
 * Load only the most recent learning events, read from the tail of
 * events.jsonl. The per-turn context pack needs just the last few events, so
 * it must not re-read and re-parse the whole ledger on every turn.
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
