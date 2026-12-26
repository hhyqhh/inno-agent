import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, ChevronDown, Plus, X } from "lucide-react";
import { generateLearnerSummary } from "../../api/learner.js";
import { useLearnerStore } from "../../stores/learner-store.js";
import type { KnowledgeState, LearnerPreferences, Misconception, MisconceptionStatus } from "../../types/learner.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	Input,
	Spinner,
	Textarea,
	Tooltip,
} from "../ui/index.js";
import { startMisconceptionRepairInChat } from "./learner-chat-actions.js";
import {
	formatDomainLabel,
	formatPreferenceLabel,
	PREFERENCE_PRESETS,
	toneBadgeClass,
} from "./profile-utils.js";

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
	const [generating, setGenerating] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!editing) setDraft(bio);
	}, [bio, editing]);

	async function saveText(text: string) {
		// 保存简介时保留原有的「最近记录：」行，避免丢失自动沉淀的历史记录
		const merged = [text.trim(), ...rawRecordLines].filter(Boolean).join("\n");
		await useLearnerStore.getState().patchSummary(merged);
	}

	async function save() {
		setError(null);
		await saveText(draft);
		setEditing(false);
	}

	async function handleGenerate() {
		if (generating || isSaving) return;
		setGenerating(true);
		setError(null);
		try {
			const generated = await generateLearnerSummary();
			if (generated) {
				setDraft(generated);
				if (!editing) {
					await saveText(generated);
				}
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setGenerating(false);
		}
	}

	return (
		<section
			data-learner-section="summary"
			className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
		>
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-sm font-semibold text-[var(--inno-text)]">
					{t("profile.sections.summary")}
				</h2>
				{!editing && bio ? (
					<div className="flex items-center gap-1">
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							disabled={generating || isSaving}
							onClick={() => void handleGenerate()}
						>
							{generating ? <Spinner size={12} /> : null}
							<span>{generating ? t("profile.summary.generating") : t("profile.summary.regenerate")}</span>
						</Button>
						<Button variant="ghost" size="xs" shape="pill" onClick={() => setEditing(true)}>
							{t("common.edit")}
						</Button>
					</div>
				) : null}
			</div>

			{!editing ? (
				bio ? (
					<p className="whitespace-pre-wrap text-sm leading-6 text-[var(--inno-text-muted)]">
						{bio}
					</p>
				) : (
					<div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--inno-surface-muted)]/55 px-4 py-3.5">
						<p className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{t("profile.summary.emptyCompact")}
						</p>
						<div className="flex shrink-0 items-center gap-1.5">
							<Button
								variant="secondary"
								size="xs"
								shape="pill"
								disabled={generating || isSaving}
								onClick={() => void handleGenerate()}
							>
								{generating ? <Spinner size={12} /> : null}
								<span>{generating ? t("profile.summary.generating") : t("profile.summary.generateAction")}</span>
							</Button>
							<Button variant="ghost" size="xs" shape="pill" onClick={() => setEditing(true)}>
								{t("profile.summary.manualEdit")}
							</Button>
						</div>
					</div>
				)
			) : (
				<div className="space-y-2.5">
					<Textarea
						rows={4}
						placeholder={t("profile.summary.placeholder") ?? ""}
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
					/>
					<div className="flex items-center justify-between gap-2">
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							disabled={generating || isSaving}
							onClick={() => void handleGenerate()}
						>
							{generating ? <Spinner size={12} /> : null}
							<span>{generating ? t("profile.summary.generating") : t("profile.summary.generateAction")}</span>
						</Button>
						<div className="flex items-center gap-2">
							<Button
								variant="secondary"
								size="xs"
								shape="pill"
								onClick={() => {
									setDraft(bio);
									setError(null);
									setEditing(false);
								}}
							>
								{t("common.cancel")}
							</Button>
							<Button variant="primary" size="xs" shape="pill" disabled={isSaving} onClick={() => void save()}>
								{isSaving ? t("common.saving") : t("common.save")}
							</Button>
						</div>
					</div>
				</div>
			)}

			{error ? (
				<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
					{error}
				</div>
			) : null}
		</section>
	);
}

type MisconceptionFilter = "open" | "all";

/**
 * Flat, non-accordion misconception tracker: every item shows its description,
 * concept context, inline status pills, and a single "Fix now" CTA — zero
 * nested grey boxes and zero duplicate buttons.
 */
export function MisconceptionsCard({
	items,
	knowledge = [],
}: {
	items: Misconception[];
	knowledge?: KnowledgeState[];
	expandedId?: string | null;
	onToggleExpand?: (id: string) => void;
}) {
	const { t, i18n } = useTranslation();
	const [filter, setFilter] = useState<MisconceptionFilter>("open");
	const [launchingId, setLaunchingId] = useState<string | null>(null);

	const conceptNameById = useMemo(() => {
		const map = new Map<string, string>();
		for (const k of knowledge) {
			map.set(k.concept_id, k.concept_name);
		}
		return map;
	}, [knowledge]);

	const openCount = items.filter((m) => m.status === "active" || m.status === "repairing").length;
	const visibleItems = useMemo(() => {
		if (filter === "all") return items;
		return items.filter((m) => m.status === "active" || m.status === "repairing");
	}, [items, filter]);

	async function updateStatus(id: string, status: MisconceptionStatus) {
		await useLearnerStore.getState().patchMisconception(id, { status });
	}

	async function handleRepair(m: Misconception, conceptLabel?: string) {
		if (launchingId) return;
		setLaunchingId(m.misconception_id);
		try {
			await startMisconceptionRepairInChat(m, conceptLabel);
		} finally {
			setLaunchingId(null);
		}
	}

	return (
		<section
			data-learner-section="misconceptions"
			className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-baseline gap-2">
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.misconceptions")}
					</h2>
					<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
						{openCount > 0
							? t("profile.misconceptions.openCount", { count: openCount })
							: t("profile.misconceptions.allResolved")}
					</span>
				</div>
				{items.length > 0 ? (
					<div role="group" aria-label={t("profile.sections.misconceptions")} className="flex items-center gap-1">
						{(
							[
								{ value: "open", label: t("profile.misconceptions.filterOpen") },
								{ value: "all", label: t("profile.misconceptions.filterAll") },
							] as const
						).map((opt) => {
							const active = filter === opt.value;
							return (
								<Button
									key={opt.value}
									variant={active ? "secondary" : "ghost"}
									size="xs"
									shape="pill"
									aria-pressed={active}
									onClick={() => setFilter(opt.value)}
									className={
										active
											? "text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									}
								>
									{opt.label}
								</Button>
							);
						})}
					</div>
				) : null}
			</div>

			{items.length === 0 ? (
				<p className="py-5 text-center text-xs text-[var(--inno-text-subtle)]">
					{t("profile.misconceptions.empty")}
				</p>
			) : visibleItems.length === 0 ? (
				<p className="py-5 text-center text-xs text-[var(--inno-text-subtle)]">
					{t("profile.misconceptions.allResolved")}
				</p>
			) : (
				<div className="divide-y divide-[var(--inno-border)]/80">
					{visibleItems.map((m) => {
						const busy = launchingId === m.misconception_id;
						const conceptLabel =
							conceptNameById.get(m.concept_id) || formatDomainLabel(m.concept_id, i18n.language);
						const isOpen = m.status === "active" || m.status === "repairing";
						const statusMeta =
							m.status === "active"
								? { dot: "bg-[var(--inno-danger)]", tone: "danger" as const }
								: m.status === "repairing"
									? { dot: "bg-[var(--inno-warning)]", tone: "warning" as const }
									: m.status === "resolved"
										? { dot: "bg-[var(--inno-success)]", tone: "success" as const }
										: { dot: "bg-[var(--inno-text-subtle)]", tone: "neutral" as const };
						return (
							<div
								key={m.misconception_id}
								data-misconception-id={m.misconception_id}
								className="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1"
							>
								<div className="min-w-0 flex-1 space-y-1.5">
									<div className="text-sm font-medium leading-snug text-[var(--inno-text)]">
										{m.description}
									</div>
									<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--inno-text-subtle)]">
										<DropdownMenu>
											<DropdownMenuTrigger asChild>
												<button
													type="button"
													aria-label={t("profile.misconceptions.status")}
													className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-xs font-medium transition-opacity hover:opacity-85 ${toneBadgeClass(statusMeta.tone)}`}
												>
													<span className={`h-1.5 w-1.5 rounded-full ${statusMeta.dot}`} aria-hidden="true" />
													<span>{t(`profile.misconceptions.statusOptions.${m.status}`)}</span>
													<ChevronDown size={11} className="opacity-70" aria-hidden="true" />
												</button>
											</DropdownMenuTrigger>
											<DropdownMenuContent align="start">
												<DropdownMenuRadioGroup
													value={m.status}
													onValueChange={(next) => void updateStatus(m.misconception_id, next as MisconceptionStatus)}
												>
													{(
														[
															{ value: "active", dot: "bg-[var(--inno-danger)]" },
															{ value: "repairing", dot: "bg-[var(--inno-warning)]" },
															{ value: "resolved", dot: "bg-[var(--inno-success)]" },
														] as const
													).map((opt) => (
														<DropdownMenuOptionItem
															key={opt.value}
															value={opt.value}
															icon={<span className={`h-2 w-2 rounded-full ${opt.dot}`} aria-hidden="true" />}
															label={t(`profile.misconceptions.statusOptions.${opt.value}`)}
														/>
													))}
												</DropdownMenuRadioGroup>
											</DropdownMenuContent>
										</DropdownMenu>
										{conceptLabel ? <span>{conceptLabel}</span> : null}
										{m.repair_strategy ? (
											<>
												{conceptLabel ? <span>·</span> : null}
												<span className="text-[var(--inno-text-muted)]">{m.repair_strategy}</span>
											</>
										) : null}
									</div>
								</div>

								{isOpen ? (
									<Button
										variant="secondary"
										size="xs"
										shape="pill"
										disabled={Boolean(launchingId)}
										onClick={() => void handleRepair(m, conceptLabel)}
										className="shrink-0"
									>
										{busy ? <Spinner size={12} /> : null}
										<span>{t("profile.actions.startRepair")}</span>
										{!busy ? <ArrowUpRight size={12} aria-hidden="true" /> : null}
									</Button>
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
	const { t, i18n } = useTranslation();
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
		await useLearnerStore.getState().patchPreferences(draft);
		setDirty(false);
	}

	const fields: { key: keyof LearnerPreferences; label: string }[] = [
		{ key: "explanation_style", label: t("profile.preferences.explanationStyle") },
		{ key: "practice_style", label: t("profile.preferences.practiceStyle") },
		{ key: "feedback_tone", label: t("profile.preferences.feedbackTone") },
		{ key: "avoid", label: t("profile.preferences.avoid") },
	];

	return (
		<section
			data-learner-section="preferences"
			className="space-y-4 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
		>
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-sm font-semibold text-[var(--inno-text)]">
					{t("profile.sections.preferences")}
				</h2>
				{dirty ? (
					<Button variant="primary" size="xs" shape="pill" disabled={isSaving} onClick={() => void save()}>
						{isSaving ? t("common.saving") : t("common.save")}
					</Button>
				) : null}
			</div>

			<div className="grid grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-2">
				{fields.map(({ key, label }) => (
					<PrefTagGroup
						key={key}
						label={label}
						values={draft[key]}
						presets={PREFERENCE_PRESETS[key]}
						language={i18n.language}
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
	presets,
	language,
	placeholder,
	onChange,
}: {
	label: string;
	values: string[];
	presets: readonly string[];
	language: string;
	placeholder: string;
	onChange: (next: string[]) => void;
}) {
	const [input, setInput] = useState("");
	const [showPresets, setShowPresets] = useState(false);

	const availablePresets = useMemo(
		() => presets.filter((p) => !values.includes(p)),
		[presets, values],
	);

	function commit(raw?: string) {
		const v = (raw ?? input).trim();
		if (!v || values.includes(v)) {
			if (!raw) setInput("");
			return;
		}
		onChange([...values, v]);
		if (!raw) setInput("");
	}

	return (
		<div className="space-y-2">
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium text-[var(--inno-text-muted)]">{label}</span>
				{availablePresets.length > 0 ? (
					<button
						type="button"
						onClick={() => setShowPresets((prev) => !prev)}
						className="text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
					>
						{showPresets ? "收起" : "常见选项"}
					</button>
				) : null}
			</div>

			<div className="flex flex-wrap items-center gap-1.5">
				{values.map((v) => {
					const display = formatPreferenceLabel(v, language);
					return (
						<Tooltip
							key={v}
							label={display}
							description={display !== v ? v : undefined}
						>
							<span className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-2.5 text-xs text-[var(--inno-text)]">
								<span>{display}</span>
								<button
									type="button"
									aria-label={`移除 ${display}`}
									onClick={() => onChange(values.filter((item) => item !== v))}
									className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-border)] hover:text-[var(--inno-text)]"
								>
									<X size={11} aria-hidden="true" />
								</button>
							</span>
						</Tooltip>
					);
				})}
				<div className="w-24">
					<Input
						size="sm"
						placeholder={placeholder}
						value={input}
						onChange={(e) => setInput(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								commit();
							}
						}}
						onBlur={() => commit()}
					/>
				</div>
			</div>

			{showPresets && availablePresets.length > 0 ? (
				<div className="flex flex-wrap items-center gap-1.5 pt-0.5">
					{availablePresets.map((preset) => {
						const display = formatPreferenceLabel(preset, language);
						return (
							<button
								key={preset}
								type="button"
								onClick={() => commit(preset)}
								className="inline-flex h-6 items-center gap-1 rounded-full border border-dashed border-[var(--inno-border-strong)] px-2 text-xs text-[var(--inno-text-subtle)] transition-colors hover:border-[var(--inno-accent)] hover:bg-[var(--inno-accent-soft)] hover:text-[var(--inno-accent)]"
							>
								<Plus size={11} aria-hidden="true" />
								<span>{display}</span>
							</button>
						);
					})}
				</div>
			) : null}
		</div>
	);
}
