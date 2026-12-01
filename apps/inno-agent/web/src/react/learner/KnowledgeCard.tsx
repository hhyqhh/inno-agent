import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BookOpen, Search, X } from "lucide-react";
import { learnerStore } from "../../stores/learner-store.js";
import type { KnowledgeState } from "../../types/learner.js";
import { Button, Input, SegmentedControl, Textarea } from "../ui/index.js";
import {
	closestMasteryTier,
	formatDate,
	isReviewDue,
	MASTERY_LEVELS,
	masteryBarColor,
	type MasteryTier,
} from "./profile-utils.js";

type KnowledgeFilter = "all" | "due" | "weak";

export function KnowledgeCard({
	knowledge,
	selectedDomain,
	onClearDomain,
	expandedId,
	onToggleExpand,
}: {
	knowledge: KnowledgeState[];
	selectedDomain: string | null;
	onClearDomain: () => void;
	expandedId: string | null;
	onToggleExpand: (id: string) => void;
}) {
	const { t } = useTranslation();
	const [filter, setFilter] = useState<KnowledgeFilter>("all");
	const [query, setQuery] = useState("");
	const [showAll, setShowAll] = useState(false);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return knowledge.filter((k) => {
			const domain = k.domain?.trim() || k.concept_id;
			if (selectedDomain && domain !== selectedDomain) return false;
			if (q && !k.concept_name.toLowerCase().includes(q) && !domain.toLowerCase().includes(q)) return false;
			if (filter === "due") return isReviewDue(k.review_due_at);
			if (filter === "weak") return k.mastery < 0.5;
			return true;
		});
	}, [knowledge, selectedDomain, query, filter]);

	const visibleItems = showAll || query.trim() || selectedDomain || Boolean(expandedId) ? filtered : filtered.slice(0, 8);
	const hiddenCount = filtered.length - visibleItems.length;

	return (
		<section className="space-y-4 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex flex-wrap items-center justify-between gap-2.5 cursor-grab active:cursor-grabbing" data-panel-drag-activator>
				<div className="flex items-center gap-2">
					<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]">
						<BookOpen size={15} aria-hidden="true" />
					</span>
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.knowledge")}
					</h2>
					<span className="rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs tabular-nums text-[var(--inno-text-subtle)]">
						{filtered.length}
					</span>
					{selectedDomain ? (
						<button
							type="button"
							data-no-panel-drag
							onClick={onClearDomain}
							className="inline-flex items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2.5 py-0.5 text-xs text-[var(--inno-text)] hover:border-[var(--inno-border-strong)]"
						>
							<span>{selectedDomain}</span>
							<X size={12} className="text-[var(--inno-text-subtle)]" />
						</button>
					) : null}
				</div>
				<div className="flex flex-wrap items-center gap-2" data-no-panel-drag>
					<SegmentedControl
						ariaLabel={t("profile.sections.knowledge")}
						value={filter}
						onValueChange={setFilter}
						items={[
							{ value: "all", label: t("profile.knowledge.filterAll") },
							{ value: "due", label: t("profile.knowledge.filterDue") },
							{ value: "weak", label: t("profile.knowledge.filterWeak") },
						]}
					/>
					<div className="relative w-36">
						<Search
							size={14}
							className="inno-ui-input-leading-adornment text-[var(--inno-text-subtle)]"
						/>
						<Input
							size="sm"
							hasLeadingAdornment
							placeholder={t("profile.knowledge.searchPlaceholder") ?? ""}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
				</div>
			</div>

			{knowledge.length === 0 ? (
				<p className="py-8 text-center text-sm text-[var(--inno-text-subtle)]">
					{t("profile.knowledge.empty")}
				</p>
			) : filtered.length === 0 ? (
				<p className="py-8 text-center text-sm text-[var(--inno-text-subtle)]">
					{t("profile.knowledge.emptyFiltered")}
				</p>
			) : (
				<div className="space-y-2">
					{visibleItems.map((item) => (
						<KnowledgeItemRow
							key={item.concept_id}
							item={item}
							expanded={expandedId === item.concept_id}
							onToggle={() => onToggleExpand(item.concept_id)}
						/>
					))}
					{hiddenCount > 0 ? (
						<div className="pt-1 text-center">
							<Button variant="ghost" size="xs" onClick={() => setShowAll(true)}>
								展开其余 {hiddenCount} 项
							</Button>
						</div>
					) : showAll && filtered.length > 8 ? (
						<div className="pt-1 text-center">
							<Button variant="ghost" size="xs" onClick={() => setShowAll(false)}>
								收起
							</Button>
						</div>
					) : null}
				</div>
			)}
		</section>
	);
}

function KnowledgeItemRow({
	item,
	expanded,
	onToggle,
}: {
	item: KnowledgeState;
	expanded: boolean;
	onToggle: () => void;
}) {
	const { t } = useTranslation();
	const [editingNotes, setEditingNotes] = useState(false);
	const [diagnosis, setDiagnosis] = useState(item.diagnosis);
	const [nextActions, setNextActions] = useState(item.next_actions.join("\n"));
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (!editingNotes) {
			setDiagnosis(item.diagnosis);
			setNextActions(item.next_actions.join("\n"));
		}
	}, [item.diagnosis, item.next_actions, editingNotes]);

	const pct = Math.round(item.mastery * 100);
	const due = isReviewDue(item.review_due_at);
	const curTier = closestMasteryTier(item.mastery);

	async function handleSelectTier(tier: MasteryTier) {
		const target = MASTERY_LEVELS.find((l) => l.id === tier);
		if (!target) return;
		setSaving(true);
		try {
			await learnerStore.patchKnowledge(item.concept_id, { mastery: target.value });
		} finally {
			setSaving(false);
		}
	}

	async function handleSaveNotes() {
		setSaving(true);
		try {
			await learnerStore.patchKnowledge(item.concept_id, {
				diagnosis,
				next_actions: nextActions
					.split("\n")
					.map((s) => s.trim())
					.filter(Boolean),
			});
			setEditingNotes(false);
		} finally {
			setSaving(false);
		}
	}

	return (
		<div data-concept-id={item.concept_id} className="overflow-hidden rounded-lg border border-[var(--inno-border)]">
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={expanded}
				className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--inno-surface-muted)]"
			>
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<span className="min-w-0 truncate text-sm font-medium text-[var(--inno-text)]">
						{item.concept_name}
					</span>
					{item.domain ? (
						<span
							title={item.domain}
							className="max-w-[120px] shrink-0 truncate rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)]"
						>
							{item.domain}
						</span>
					) : null}
				</div>
				<div className="hidden w-28 shrink-0 items-center gap-2 sm:flex">
					<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)]">
						<div
							className="h-full rounded-full transition-all"
							style={{ width: `${pct}%`, background: masteryBarColor(item.mastery) }}
						/>
					</div>
					<span className="w-8 text-right text-xs font-medium tabular-nums text-[var(--inno-text-muted)]">
						{pct}%
					</span>
				</div>
				<span
					className={`w-20 shrink-0 text-right text-xs ${
						due
							? "font-medium text-[color-mix(in_srgb,var(--inno-warning)_86%,var(--inno-text))]"
							: "text-[var(--inno-text-subtle)]"
					}`}
				>
					{item.review_due_at ? (due ? t("profile.knowledge.dueNow") : formatDate(item.review_due_at)) : "-"}
				</span>
			</button>

			{expanded ? (
				<div className="space-y-3 border-t border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3.5 py-3.5 text-xs">
					{!editingNotes ? (
						<>
							{item.diagnosis ? (
								<p className="leading-relaxed text-[var(--inno-text)]">{item.diagnosis}</p>
							) : null}
							{item.next_actions.length > 0 ? (
								<div className="space-y-1 text-[var(--inno-text-muted)]">
									<div className="font-medium text-[var(--inno-text)]">
										{t("profile.knowledge.nextActions")}
									</div>
									{item.next_actions.map((act) => (
										<div key={act}>· {act}</div>
									))}
								</div>
							) : null}
						</>
					) : (
						<div className="space-y-2.5">
							<label className="block space-y-1">
								<span className="font-medium text-[var(--inno-text)]">
									{t("profile.knowledge.diagnosis")}
								</span>
								<Textarea
									rows={2}
									placeholder={t("profile.knowledge.diagnosisPlaceholder") ?? ""}
									value={diagnosis}
									onChange={(e) => setDiagnosis(e.target.value)}
								/>
							</label>
							<label className="block space-y-1">
								<span className="font-medium text-[var(--inno-text)]">
									{t("profile.knowledge.nextActions")}
								</span>
								<Textarea
									rows={2}
									placeholder={t("profile.knowledge.nextActionsPlaceholder") ?? ""}
									value={nextActions}
									onChange={(e) => setNextActions(e.target.value)}
								/>
							</label>
							<div className="flex justify-end gap-2">
								<Button variant="secondary" size="xs" onClick={() => setEditingNotes(false)}>
									{t("common.cancel")}
								</Button>
								<Button
									variant="primary"
									size="xs"
									disabled={saving}
									onClick={() => void handleSaveNotes()}
								>
									{saving ? t("common.saving") : t("common.save")}
								</Button>
							</div>
						</div>
					)}

					<div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--inno-border)] pt-2.5">
						<div className="flex flex-wrap items-center gap-2">
							<span className="whitespace-nowrap text-[var(--inno-text-subtle)]">
								{t("profile.knowledge.selfAssess")}
							</span>
							<SegmentedControl
								ariaLabel={t("profile.knowledge.selfAssess")}
								value={curTier}
								onValueChange={(v) => void handleSelectTier(v)}
								items={MASTERY_LEVELS.map((lv) => ({
									value: lv.id,
									label: t(`profile.knowledge.levels.${lv.id}`),
								}))}
							/>
						</div>
						{!editingNotes ? (
							<Button variant="ghost" size="xs" onClick={() => setEditingNotes(true)}>
								{t("profile.knowledge.editNotes")}
							</Button>
						) : null}
					</div>
				</div>
			) : null}
		</div>
	);
}
