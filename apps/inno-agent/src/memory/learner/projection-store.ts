import { applyLearningEventToProfile, inferDomain, titleFromConceptId } from "./auto-profile.js";
import { systemLearnerClock, type LearnerClock } from "./clock.js";
import { collectLearningEvidence, createLearningEvidenceEvent, type NewLearningEvidence } from "./evidence.js";
import { loadEventsAsync, loadProfileAsync, recordEventWithSnapshotAsync, updateProfileLockedAsync } from "./profile-store.js";
import {
	applyEvidenceToLinkedMisconception,
	projectLearnerKnowledge,
	upsertDerivedKnowledgeState,
} from "./state-engine.js";
import {
	createDefaultProfile,
	type DerivedKnowledgeState,
	type KnowledgeState,
	type LearnerProfile,
	type LearnerStateProjectionMeta,
	type LearningEvidence,
	type LearningEvent,
} from "./types.js";

export const LEARNER_MODEL_VERSION = "2.1.0";

export interface RecordEvidenceOptions {
	clock?: LearnerClock;
	conceptName?: string;
	domain?: string;
}

export interface RecordEvidenceResult {
	recorded: boolean;
	duplicate: boolean;
	event: LearningEvent;
	evidence?: LearningEvidence;
	state?: DerivedKnowledgeState;
	profile: LearnerProfile;
}

export interface ManualMasteryOverrideInput {
	learnerId?: string;
	conceptId: string;
	conceptName?: string;
	domain?: string;
	mastery: number;
	diagnosis?: string;
	nextActions?: string[];
	reason?: string;
	source?: "ui" | "tool";
	dedupeKey?: string;
}

export interface RebuildProjectionResult {
	profile: LearnerProfile;
	states: DerivedKnowledgeState[];
	rebuilt_concepts: number;
	event_count: number;
	projection: LearnerStateProjectionMeta;
}

function clamp01(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.max(0, Math.min(1, value));
}

function stampProjectionMeta(
	profile: LearnerProfile,
	events: LearningEvent[],
	asOf: Date,
): LearnerStateProjectionMeta {
	const meta: LearnerStateProjectionMeta = {
		schema_version: 2,
		model_version: LEARNER_MODEL_VERSION,
		projected_at: asOf.toISOString(),
		last_event_id: events.at(-1)?.event_id,
		last_event_count: events.length,
	};
	profile.projection = meta;
	return meta;
}

/** Older profiles could advance the global cursor past an uncommitted concept. */
function missingEvidenceEvents(profile: LearnerProfile, events: LearningEvent[]): LearningEvent[] {
	const applied = new Map(profile.knowledge_states.map((item) => [item.concept_id, new Set(item.evidence_ids)]));
	return events.filter(({ evidence }) => evidence && !applied.get(evidence.concept_id)?.has(evidence.evidence_id));
}

/**
 * Append a structured v2 learning evidence event (with dedupe_key guard) and
 * deterministically fold the resulting state-engine projection into `profile.json`.
 */
export async function recordEvidenceAndProjectAsync(
	dataDir: string,
	learnerId: string,
	input: NewLearningEvidence,
	options: RecordEvidenceOptions = {},
): Promise<RecordEvidenceResult> {
	let recorded = false;
	let event!: LearningEvent;
	let projectedState: DerivedKnowledgeState | undefined;
	const updatedProfile = await updateProfileLockedAsync(dataDir, async (profile) => {
		// Lock order is profile → events, shared with full rebuilds. A crash after
		// the append leaves immutable evidence for the next write or retry.
		const asOf = (options.clock ?? systemLearnerClock).now();
		const candidate = createLearningEvidenceEvent(learnerId, {
			...input,
			metadata: {
				...input.metadata,
				...(options.conceptName ? { concept_name: options.conceptName } : {}),
				...(options.domain ? { domain: options.domain } : {}),
			},
		}, asOf);
		const snapshot = await recordEventWithSnapshotAsync(dataDir, candidate);
		({ recorded, event } = snapshot);
		const { events } = snapshot;
		const pending = missingEvidenceEvents(profile, events);
		const byConcept = new Map<string, LearningEvidence>();
		for (const item of pending) {
			const evidence = item.evidence!;
			if (Date.parse(evidence.occurred_at) > asOf.getTime()) continue;
			applyLearningEventToProfile(profile, item);
			applyEvidenceToLinkedMisconception(profile, evidence);
			byConcept.set(evidence.concept_id, evidence);
		}
		// Project touched concepts from the same clean prior as rebuild. Seeding
		// from auto-profile shells would inflate confidence and apply delayed
		// evidence out of timestamp order. Unrelated manual edits stay intact.
		const states = projectLearnerKnowledge({
			...profile,
			knowledge_states: profile.knowledge_states.filter((state) => !byConcept.has(state.concept_id)),
		}, events, asOf);
		projectedState = states.find((item) => item.concept_id === (event.evidence?.concept_id ?? input.concept_id));
		if (!recorded && byConcept.size === 0) return null;
		for (const state of states) {
			const evidence = byConcept.get(state.concept_id);
			if (!evidence) continue;
			const prior = profile.knowledge_states.find((item) => item.concept_id === state.concept_id);
			const metadata = evidence.metadata;
			state.concept_name = typeof metadata?.concept_name === "string" ? metadata.concept_name : prior?.concept_name ?? state.concept_name;
			state.domain = typeof metadata?.domain === "string" ? metadata.domain : prior?.domain ?? state.domain;
			const manual = evidence.kind === "manual_override";
			const diagnosis = manual && typeof metadata?.diagnosis === "string" ? metadata.diagnosis : prior?.diagnosis;
			const nextActions = manual && Array.isArray(metadata?.next_actions)
				? metadata.next_actions.filter((item): item is string => typeof item === "string")
				: prior?.next_actions;
			upsertDerivedKnowledgeState(profile, state, { conceptName: state.concept_name, domain: state.domain });
			if (manual && prior) {
				if (diagnosis !== undefined) prior.diagnosis = diagnosis;
				if (nextActions !== undefined) prior.next_actions = [...nextActions];
			}
		}
		stampProjectionMeta(profile, events, asOf);
		return profile;
	});

	return {
		recorded,
		duplicate: !recorded,
		event,
		evidence: event.evidence,
		state: projectedState,
		profile: updatedProfile,
	};
}

/**
 * Record an explicit learner mastery adjustment as an auditable `manual_override`
 * learning event instead of silently overwriting `profile.json`.
 */
export async function recordManualMasteryOverrideAsync(
	dataDir: string,
	input: ManualMasteryOverrideInput,
	options: { clock?: LearnerClock } = {},
): Promise<RecordEvidenceResult> {
	const current = await loadProfileAsync(dataDir);
	const existing = current.knowledge_states.find((item) => item.concept_id === input.conceptId);
	const mastery = clamp01(input.mastery);
	const result = mastery >= 0.8 ? "correct" : mastery >= 0.2 ? "partial" : "incorrect";
	const conceptName = input.conceptName ?? existing?.concept_name ?? titleFromConceptId(input.conceptId);
	const domain = input.domain ?? existing?.domain ?? inferDomain(input.conceptId);

	return recordEvidenceAndProjectAsync(
		dataDir,
		input.learnerId ?? (current.learner_id || "default"),
		{
			concept_id: input.conceptId,
			kind: "manual_override",
			result,
			score: mastery,
			hint_level: 0,
			evaluator: "self",
			evaluator_confidence: 1,
			dedupe_key: input.dedupeKey,
			metadata: {
				target_mastery: mastery,
				previous_mastery: existing?.mastery,
				concept_name: conceptName,
				domain,
				...(input.diagnosis !== undefined ? { diagnosis: input.diagnosis } : {}),
				...(input.nextActions !== undefined ? { next_actions: input.nextActions } : {}),
				reason: input.reason ?? "manual_override",
				source: input.source ?? "ui",
			},
		},
		{
			clock: options.clock,
			conceptName,
			domain,
		},
	);
}

/**
 * Deterministically replay `events.jsonl` from a clean derived state slate.
 * Preserves declared goals, preferences, summaries, and `manual_override` history
 * while clearing legacy heuristic inflation and avoiding double-counting.
 */
export async function rebuildLearnerProfileFromEventsAsync(
	dataDir: string,
	options: { clock?: LearnerClock; resetNonDerivedFromEvents?: boolean } = {},
): Promise<RebuildProjectionResult> {
	const asOf = (options.clock ?? systemLearnerClock).now();
	let rebuiltStates: DerivedKnowledgeState[] = [];

	const updatedProfile = await updateProfileLockedAsync(dataDir, async (current) => {
		const rawEvents = await loadEventsAsync(dataDir);
		const events = [...rawEvents].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

		const conceptMeta = new Map<string, {
			conceptName: string;
			domain: string;
			manualDiagnosis?: string;
			manualNextActions?: string[];
		}>();
		const legacyOnlyBase = new Map<string, KnowledgeState>();

		for (const item of current.knowledge_states) {
			conceptMeta.set(item.concept_id, {
				conceptName: item.concept_name,
				domain: item.domain,
			});
			legacyOnlyBase.set(item.concept_id, { ...item });
		}

		const evidence = collectLearningEvidence(events);
		const eventBackedConcepts = new Set<string>();
		for (const item of evidence) {
			if (item.metadata?.legacy !== true) {
				eventBackedConcepts.add(item.concept_id);
			}
			const existingMeta = conceptMeta.get(item.concept_id) ?? {
				conceptName: titleFromConceptId(item.concept_id),
				domain: inferDomain(item.concept_id),
			};
			if (typeof item.metadata?.concept_name === "string" && item.metadata.concept_name.trim()) {
				existingMeta.conceptName = item.metadata.concept_name.trim();
			}
			if (typeof item.metadata?.domain === "string" && item.metadata.domain.trim()) {
				existingMeta.domain = item.metadata.domain.trim();
			}
			if (item.kind === "manual_override") {
				if (typeof item.metadata?.diagnosis === "string") {
					existingMeta.manualDiagnosis = item.metadata.diagnosis;
				}
				if (Array.isArray(item.metadata?.next_actions)) {
					existingMeta.manualNextActions = item.metadata.next_actions.filter(
						(entry): entry is string => typeof entry === "string",
					);
				}
			}
			conceptMeta.set(item.concept_id, existingMeta);
		}

		const rebuilt = createDefaultProfile(current.learner_id);
		rebuilt.version = current.version;

		const hasDeclaredProfile = !options.resetNonDerivedFromEvents && (
			current.version > 0
			|| current.goals.length > 0
			|| (current.directions?.length ?? 0) > 0
			|| Boolean(current.hero_theme_id)
			|| current.profile_summary.trim().length > 0
			|| current.preferences.explanation_style.length > 0
			|| current.preferences.practice_style.length > 0
			|| current.preferences.feedback_tone.length > 0
			|| current.preferences.avoid.length > 0
			|| current.misconceptions.length > 0
		);

		if (hasDeclaredProfile) {
			if (current.hero_theme_id) {
				rebuilt.hero_theme_id = current.hero_theme_id;
			}
			if (current.directions && current.directions.length > 0) {
				rebuilt.directions = current.directions.map((d) => ({
					...d,
					domain_keys: d.domain_keys ? [...d.domain_keys] : undefined,
					preferences: d.preferences
						? {
							...(d.preferences.explanation_style ? { explanation_style: [...d.preferences.explanation_style] } : {}),
							...(d.preferences.practice_style ? { practice_style: [...d.preferences.practice_style] } : {}),
							...(d.preferences.feedback_tone ? { feedback_tone: [...d.preferences.feedback_tone] } : {}),
							...(d.preferences.avoid ? { avoid: [...d.preferences.avoid] } : {}),
						}
						: d.preferences,
				}));
			}
			rebuilt.goals = current.goals.map((g) => ({ ...g, success_criteria: [...g.success_criteria] }));
			rebuilt.preferences = {
				explanation_style: [...current.preferences.explanation_style],
				practice_style: [...current.preferences.practice_style],
				feedback_tone: [...current.preferences.feedback_tone],
				avoid: [...current.preferences.avoid],
			};
			rebuilt.profile_summary = current.profile_summary;
			rebuilt.misconceptions = current.misconceptions.map((m) => ({
				...m,
				evidence_ids: [...m.evidence_ids],
			}));
		} else {
			for (const event of events) {
				applyLearningEventToProfile(rebuilt, event, { updateSummary: true });
			}
			// Do not seed knowledge_states from applyLearningEventToProfile — replay evidence purely below.
			rebuilt.knowledge_states = [];
		}

		for (const item of evidence) {
			if (item.metadata?.legacy === true) continue;
			const existingMisc = rebuilt.misconceptions.find((m) => m.misconception_id === item.misconception_id);
			if (
				existingMisc
				&& (existingMisc.status === "resolved" || existingMisc.status === "stale")
				&& Date.parse(item.occurred_at) <= Date.parse(existingMisc.last_seen_at)
			) {
				continue;
			}
			applyEvidenceToLinkedMisconception(rebuilt, item);
		}

		// Legacy-only concepts with zero v2 evidence keep their capped prior rather than vanishing;
		// event-backed concepts always start from a clean slate to guarantee idempotent rebuilds.
		const seedProfile: LearnerProfile = {
			...rebuilt,
			knowledge_states: [],
		};
		for (const [conceptId, prior] of legacyOnlyBase.entries()) {
			if (eventBackedConcepts.has(conceptId)) continue;
			seedProfile.knowledge_states.push({
				...prior,
				confidence: Math.min(prior.confidence, 0.35),
				estimate_confidence: Math.min(prior.estimate_confidence ?? prior.confidence ?? 0.35, 0.35),
				stability_days: prior.stability_days ?? Math.max(0.25, prior.stability * 7),
				evidence_ids: [],
			});
		}
		for (const conceptId of eventBackedConcepts) {
			const meta = conceptMeta.get(conceptId);
			seedProfile.knowledge_states.push({
				concept_id: conceptId,
				concept_name: meta?.conceptName ?? titleFromConceptId(conceptId),
				domain: meta?.domain ?? inferDomain(conceptId),
				mastery: 0.05,
				confidence: 0.1,
				stability: 0.1,
				evidence_ids: [],
				diagnosis: "",
				next_actions: [],
			});
		}

		rebuiltStates = projectLearnerKnowledge(seedProfile, events, asOf);
		for (const state of rebuiltStates) {
			const meta = conceptMeta.get(state.concept_id);
			upsertDerivedKnowledgeState(rebuilt, state, {
				conceptName: meta?.conceptName ?? titleFromConceptId(state.concept_id),
				domain: meta?.domain ?? inferDomain(state.concept_id),
			});
			const target = rebuilt.knowledge_states.find((item) => item.concept_id === state.concept_id);
			if (target && meta?.manualDiagnosis !== undefined) {
				target.diagnosis = meta.manualDiagnosis;
			}
			if (target && meta?.manualNextActions !== undefined) {
				target.next_actions = [...meta.manualNextActions];
			}
		}

		stampProjectionMeta(rebuilt, rawEvents, asOf);
		return rebuilt;
	});

	return {
		profile: updatedProfile,
		states: rebuiltStates,
		rebuilt_concepts: updatedProfile.knowledge_states.length,
		event_count: updatedProfile.projection?.last_event_count ?? 0,
		projection: updatedProfile.projection!,
	};
}

export function isProjectionStale(profile: LearnerProfile, events: LearningEvent[]): boolean {
	if (!profile.projection) return events.length > 0;
	if (profile.projection.schema_version !== 2) return true;
	if (profile.projection.model_version !== LEARNER_MODEL_VERSION) return true;
	if (profile.projection.last_event_count !== events.length) return true;
	if (profile.projection.last_event_id !== events.at(-1)?.event_id) return true;
	return missingEvidenceEvents(profile, events).length > 0;
}
