import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, SlidersHorizontal, User } from "lucide-react";
import { learnerStore } from "../../stores/learner-store.js";
import type { LearnerPreferences, Misconception, MisconceptionStatus } from "../../types/learner.js";
import { Button, Input, SegmentedControl, Textarea } from "../ui/index.js";
import { toneBadgeClass } from "./profile-utils.js";

export function BioCard({
	bio,
	rawRecordLines,
	isSaving,
}: {
	bio: string;
	rawRecordLines: string[];
	isSaving: boolean;
}) {
	const { t } = useTranslation();
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState(bio);

	useEffect(() => {
		if (!editing) setDraft(bio);
	}, [bio, editing]);

	async function save() {
		// 保存简介时保留原有的「最近记录：」行，避免丢失自动沉淀的历史记录
		const merged = [draft.trim(), ...rawRecordLines].filter(Boolean).join("\n");
		await learnerStore.patchSummary(merged);
		setEditing(false);
	}

	return (
		<section className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing" data-panel-drag-activator>
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]">
						<User size={15} aria-hidden="true" />
					</span>
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.summary")}
					</h2>
				</div>
				{!editing ? (
					<div data-no-panel-drag>
						<Button variant="ghost" size="xs" onClick={() => setEditing(true)}>
							{t("common.edit")}
						</Button>
					</div>
				) : null}
			</div>

			{!editing ? (
				bio ? (
					<p className="whitespace-pre-wrap text-xs leading-6 text-[var(--inno-text-muted)]">
						{bio}
					</p>
				) : (
					<button
						type="button"
						onClick={() => setEditing(true)}
						className="w-full rounded-lg border border-dashed border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/50 px-3.5 py-4 text-left text-xs leading-5 text-[var(--inno-text-subtle)] transition-colors hover:border-[var(--inno-border-strong)] hover:text-[var(--inno-text-muted)]"
					>
						{t("profile.summary.empty")}
					</button>
				)
			) : (
				<div className="space-y-2.5">
					<Textarea
						rows={4}
						placeholder={t("profile.summary.placeholder") ?? ""}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
					/>
					<div className="flex justify-end gap-2">
						<Button
							variant="secondary"
							size="xs"
							onClick={() => {
								setDraft(bio);
								setEditing(false);
							}}
						>
							{t("common.cancel")}
						</Button>
						<Button variant="primary" size="xs" disabled={isSaving} onClick={() => void save()}>
							{isSaving ? t("common.saving") : t("common.save")}
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}

export function MisconceptionsCard({
	items,
	expandedId,
	onToggleExpand,
}: {
	items: Misconception[];
	expandedId?: string | null;
	onToggleExpand?: (id: string) => void;
}) {
	const { t } = useTranslation();
	const [localOpenId, setLocalOpenId] = useState<string | null>(null);
	const openId = expandedId !== undefined ? expandedId : localOpenId;
	const toggleOpen = (id: string) => {
		if (onToggleExpand) onToggleExpand(id);
		else setLocalOpenId((prev) => (prev === id ? null : id));
	};
	const openCount = items.filter((m) => m.status === "active" || m.status === "repairing").length;

	async function updateStatus(id: string, status: MisconceptionStatus) {
		await learnerStore.patchMisconception(id, { status });
	}

	return (
		<section className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing" data-panel-drag-activator>
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--inno-danger)_12%,transparent)] text-[var(--inno-danger)]">
						<AlertTriangle size={15} aria-hidden="true" />
					</span>
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.misconceptions")}
					</h2>
				</div>
				<span className="text-xs text-[var(--inno-text-subtle)]">
					{openCount > 0
						? t("profile.misconceptions.openCount", { count: openCount })
						: t("profile.misconceptions.allResolved")}
				</span>
			</div>

			{items.length === 0 ? (
				<p className="py-4 text-center text-xs text-[var(--inno-text-subtle)]">
					{t("profile.misconceptions.empty")}
				</p>
			) : (
				<div className="space-y-2.5">
					{items.map((m) => {
						const expanded = openId === m.misconception_id;
						const tone =
							m.status === "active"
								? "danger"
								: m.status === "repairing"
									? "warning"
									: m.status === "resolved"
										? "success"
										: "neutral";
						return (
							<div
								key={m.misconception_id}
								data-misconception-id={m.misconception_id}
								className="space-y-1.5 rounded-lg border border-[var(--inno-border)] p-3.5"
							>
								<button
									type="button"
									onClick={() => toggleOpen(m.misconception_id)}
									aria-expanded={expanded}
									className="flex w-full items-start justify-between gap-2.5 text-left"
								>
									<span className="text-xs font-medium leading-relaxed text-[var(--inno-text)]">
										{m.description}
									</span>
									<span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass(tone)}`}>
										{t(`profile.misconceptions.statusOptions.${m.status}`)}
									</span>
								</button>
								<div className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
									{m.concept_id}
									{m.repair_strategy ? ` · ${m.repair_strategy}` : ""}
								</div>
								{expanded ? (
									<div className="pt-2">
										<SegmentedControl
											ariaLabel={t("profile.misconceptions.status")}
											value={m.status}
											onValueChange={(st) => void updateStatus(m.misconception_id, st)}
											items={[
												{ value: "active", label: t("profile.misconceptions.statusOptions.active") },
												{ value: "repairing", label: t("profile.misconceptions.statusOptions.repairing") },
												{ value: "resolved", label: t("profile.misconceptions.statusOptions.resolved") },
											]}
										/>
									</div>
								) : null}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

export function PreferencesCard({
	preferences,
	isSaving,
}: {
	preferences: LearnerPreferences;
	isSaving: boolean;
}) {
	const { t } = useTranslation();
	const [draft, setDraft] = useState<LearnerPreferences>(preferences);
	const [dirty, setDirty] = useState(false);

	useEffect(() => {
		if (!dirty) setDraft(preferences);
	}, [preferences, dirty]);

	function update(key: keyof LearnerPreferences, values: string[]) {
		setDraft({ ...draft, [key]: values });
		setDirty(true);
	}

	async function save() {
		await learnerStore.patchPreferences(draft);
		setDirty(false);
	}

	const fields: { key: keyof LearnerPreferences; label: string }[] = [
		{ key: "explanation_style", label: t("profile.preferences.explanationStyle") },
		{ key: "practice_style", label: t("profile.preferences.practiceStyle") },
		{ key: "feedback_tone", label: t("profile.preferences.feedbackTone") },
		{ key: "avoid", label: t("profile.preferences.avoid") },
	];

	return (
		<section className="space-y-4 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing" data-panel-drag-activator>
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]">
						<SlidersHorizontal size={15} aria-hidden="true" />
					</span>
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.preferences")}
					</h2>
				</div>
				{dirty ? (
					<div data-no-panel-drag>
						<Button variant="primary" size="xs" disabled={isSaving} onClick={() => void save()}>
							{isSaving ? t("common.saving") : t("common.save")}
						</Button>
					</div>
				) : null}
			</div>

			<div className="space-y-3.5">
				{fields.map(({ key, label }) => (
					<PrefTagGroup
						key={key}
						label={label}
						values={draft[key]}
						placeholder={t("profile.preferences.addPlaceholder") ?? ""}
						onChange={(next) => update(key, next)}
					/>
				))}
			</div>
		</section>
	);
}

function PrefTagGroup({
	label,
	values,
	placeholder,
	onChange,
}: {
	label: string;
	values: string[];
	placeholder: string;
	onChange: (next: string[]) => void;
}) {
	const [input, setInput] = useState("");

	function commit() {
		const v = input.trim();
		if (!v || values.includes(v)) {
			setInput("");
			return;
		}
		onChange([...values, v]);
		setInput("");
	}

	return (
		<div className="space-y-2">
			<div className="text-xs font-medium text-[var(--inno-text-muted)]">{label}</div>
			<div className="flex flex-wrap items-center gap-1.5">
				{values.map((v) => (
					<span
						key={v}
						className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2.5 text-xs text-[var(--inno-text)]"
					>
						<span>{v}</span>
						<button
							type="button"
							aria-label={`移除 ${v}`}
							onClick={() => onChange(values.filter((x) => x !== v))}
							className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--inno-text-subtle)] hover:bg-[color-mix(in_srgb,var(--inno-text)_10%,transparent)] hover:text-[var(--inno-text)]"
						>
							×
						</button>
					</span>
				))}
				<div className="inline-flex h-7 items-center rounded-full border border-dashed border-[var(--inno-border-strong)] px-2.5 transition-colors focus-within:border-solid focus-within:border-[var(--inno-text-muted)] focus-within:bg-[var(--inno-background)]">
					<span className="mr-1 select-none text-xs text-[var(--inno-text-subtle)]">+</span>
					<Input
						variant="bare"
						size="sm"
						className="w-12 text-xs transition-all focus:w-24"
						placeholder={placeholder}
						value={input}
						onChange={(e) => setInput(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								commit();
							}
						}}
						onBlur={commit}
					/>
				</div>
			</div>
		</div>
	);
}
