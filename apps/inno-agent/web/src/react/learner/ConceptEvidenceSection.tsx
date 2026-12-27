import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getConceptEvidence, getConceptPrerequisites } from "../../api/learner.js";
import type {
	ConceptEvidenceTimelineEntry,
	DerivedKnowledgeStateView,
	KnowledgeState,
	PrerequisiteEdgeView,
} from "../../types/learner.js";
import { evidenceResultTone, formatDate, toneBadgeClass } from "./profile-utils.js";

export function ConceptEvidenceSection({
	item,
	derived,
}: {
	item: KnowledgeState;
	derived?: DerivedKnowledgeStateView;
}) {
	const { t } = useTranslation();
	const [evidence, setEvidence] = useState<ConceptEvidenceTimelineEntry[] | null>(null);
	const [prereqs, setPrereqs] = useState<PrerequisiteEdgeView[]>([]);
	const [prereqAction, setPrereqAction] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);

	const retrievability = derived?.retrievability ?? item.retrievability;
	const stabilityDays = derived?.stability_days ?? item.stability_days;
	const estimateConfidence = derived?.estimate_confidence ?? item.estimate_confidence ?? item.confidence;
	const retrievalCount = derived?.retrieval_count ?? item.retrieval_count ?? 0;
	const lapseCount = derived?.lapse_count ?? item.lapse_count ?? 0;

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		Promise.allSettled([
			getConceptEvidence(item.concept_id, 12),
			getConceptPrerequisites(item.concept_id),
		]).then(([evdRes, preRes]) => {
			if (cancelled) return;
			if (evdRes.status === "fulfilled" && Array.isArray(evdRes.value?.items)) {
				setEvidence(evdRes.value.items);
			} else {
				setEvidence([]);
			}
			if (preRes.status === "fulfilled" && Array.isArray(preRes.value?.edges)) {
				setPrereqs(preRes.value.edges);
				setPrereqAction(preRes.value.decision?.action ?? null);
			} else {
				setPrereqs([]);
				setPrereqAction(null);
			}
			setLoading(false);
		});
		return () => {
			cancelled = true;
		};
	}, [item.concept_id, item.mastery, item.evidence_ids.length]);

	return (
		<div className="space-y-4 border-t border-[var(--inno-border)]/80 pt-4">
			{/* Dynamic memory signals separated from long-term mastery */}
			<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
				<div className="rounded-lg bg-[var(--inno-surface-muted)]/60 px-3 py-2">
					<div className="text-[11px] text-[var(--inno-text-subtle)]">
						{t("profile.knowledge.recallReadiness")}
					</div>
					<div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--inno-text)]">
						{typeof retrievability === "number"
							? `${Math.round(retrievability * 100)}%`
							: t("profile.knowledge.recallNotTested")}
					</div>
				</div>
				<div className="rounded-lg bg-[var(--inno-surface-muted)]/60 px-3 py-2">
					<div className="text-[11px] text-[var(--inno-text-subtle)]">
						{t("profile.knowledge.stabilityDays")}
					</div>
					<div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--inno-text)]">
						{typeof stabilityDays === "number" ? `${stabilityDays.toFixed(1)}d` : "—"}
					</div>
				</div>
				<div className="rounded-lg bg-[var(--inno-surface-muted)]/60 px-3 py-2">
					<div className="text-[11px] text-[var(--inno-text-subtle)]">
						{t("profile.knowledge.estimateConfidence")}
					</div>
					<div className="mt-0.5 text-sm font-semibold tabular-nums text-[var(--inno-text)]">
						{Math.round(estimateConfidence * 100)}%
						{retrievalCount > 0 || lapseCount > 0 ? (
							<span className="ml-1.5 text-[11px] font-normal text-[var(--inno-text-subtle)]">
								{retrievalCount}↑/{lapseCount}↓
							</span>
						) : null}
					</div>
				</div>
			</div>

			{prereqs.length > 0 ? (
				<div className="space-y-2">
					<div className="flex items-center justify-between gap-2">
						<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
							{t("profile.knowledge.prerequisitesTitle")}
						</span>
						{prereqAction ? (
							<span className="rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--inno-text-muted)]">
								{prereqAction}
							</span>
						) : null}
					</div>
					<div className="flex flex-wrap gap-1.5">
						{prereqs.map((edge) => (
							<span
								key={`${edge.prerequisite_concept_id}-${edge.scope ?? "all"}`}
								className="rounded-md border border-[var(--inno-border)] bg-[var(--inno-surface)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)]"
								title={edge.rationale}
							>
								{edge.prerequisite_concept_id}
							</span>
						))}
					</div>
				</div>
			) : null}

			{/* Evidence Timeline: why the state engine assigned the current state label */}
			<div className="space-y-2" data-learner-section="evidence-timeline">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
						{t("profile.knowledge.evidenceTitle")}
					</span>
					{evidence && evidence.length > 0 ? (
						<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
							{t("profile.knowledge.evidenceCount", { count: evidence.length })}
						</span>
					) : null}
				</div>
				{loading && evidence === null ? (
					<p className="text-xs text-[var(--inno-text-subtle)]">{t("profile.knowledge.evidenceLoading")}</p>
				) : !evidence || evidence.length === 0 ? (
					<p className="text-xs text-[var(--inno-text-subtle)]">{t("profile.knowledge.evidenceEmpty")}</p>
				) : (
					<ul className="space-y-1.5">
						{evidence.map((entry) => (
							<li
								key={entry.evidence_id}
								className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--inno-surface-muted)]/45 px-3 py-2 text-xs"
							>
								<div className="flex min-w-0 flex-wrap items-center gap-1.5">
									<span className="font-medium text-[var(--inno-text)]">
										{t(`profile.knowledge.evidenceKinds.${entry.kind}`, { defaultValue: entry.kind })}
									</span>
									<span
										className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${toneBadgeClass(evidenceResultTone(entry.result))}`}
									>
										{t(`profile.knowledge.evidenceResults.${entry.result}`, { defaultValue: entry.result })}
									</span>
									{entry.hint_level > 0 ? (
										<span className="text-[11px] text-[var(--inno-text-subtle)]">
											{t("profile.knowledge.hintLevel", { level: entry.hint_level })}
										</span>
									) : null}
								</div>
								<div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--inno-text-subtle)]">
									<span className="tabular-nums">w={entry.weight.toFixed(2)}</span>
									<time dateTime={entry.occurred_at}>{formatDate(entry.occurred_at)}</time>
								</div>
							</li>
						))}
					</ul>
				)}
			</div>
		</div>
	);
}
