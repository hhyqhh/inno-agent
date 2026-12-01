import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Sparkles, Target, X } from "lucide-react";
import { suggestGoalCriteria } from "../../api/learner.js";
import { learnerStore } from "../../stores/learner-store.js";
import type { GoalType, LearningGoal } from "../../types/learner.js";
import {
	Button,
	Dialog,
	IconButton,
	Input,
	SegmentedControl,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Spinner,
	Textarea,
} from "../ui/index.js";
import {
	GOAL_TYPES,
	PRIORITY_VALUES,
	type PriorityTier,
	toneBadgeClass,
} from "./profile-utils.js";

type GoalFilter = "active" | "all";

export function GoalsCard({ goals }: { goals: LearningGoal[] }) {
	const { t } = useTranslation();
	const [filter, setFilter] = useState<GoalFilter>("active");

	const visible = useMemo(
		() =>
			goals
				.filter((g) => (filter === "all" ? true : g.status === "active"))
				.sort((a, b) => b.priority - a.priority),
		[goals, filter],
	);

	async function toggleDone(goal: LearningGoal) {
		await learnerStore.patchGoal(goal.goal_id, {
			status: goal.status === "completed" ? "active" : "completed",
		});
	}

	async function removeGoal(goalId: string) {
		await learnerStore.deleteGoal(goalId);
	}

	return (
		<section className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5">
			<div className="flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing" data-panel-drag-activator>
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--inno-success)_14%,transparent)] text-[var(--inno-success)]">
						<Target size={15} aria-hidden="true" />
					</span>
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">
						{t("profile.sections.goals")}
					</h2>
				</div>
				<div className="flex items-center gap-2" data-no-panel-drag>
					<SegmentedControl
						ariaLabel={t("profile.sections.goals")}
						value={filter}
						onValueChange={setFilter}
						items={[
							{ value: "active", label: t("profile.goals.filterActive") },
							{ value: "all", label: t("profile.goals.filterAll") },
						]}
					/>
				</div>
			</div>

			{goals.length === 0 ? (
				<p className="py-6 text-center text-sm text-[var(--inno-text-subtle)]">
					{t("profile.goals.empty")}
				</p>
			) : visible.length === 0 ? (
				<p className="py-6 text-center text-sm text-[var(--inno-text-subtle)]">
					{t("profile.goals.emptyActive")}
				</p>
			) : (
				<div className="divide-y divide-[var(--inno-border)]">
					{visible.map((goal) => {
						const done = goal.status === "completed";
						return (
							<div key={goal.goal_id} className="flex items-start gap-3 py-3 first:pt-1 last:pb-1">
								<button
									type="button"
									aria-label={done ? t("profile.goals.markActive") : t("profile.goals.markComplete")}
									onClick={() => void toggleDone(goal)}
									className={`mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors ${
										done
											? "border-[var(--inno-success)] bg-[var(--inno-success)] text-white"
											: "border-[var(--inno-border-strong)] hover:border-[var(--inno-text)]"
									}`}
								>
									{done ? <Check size={12} strokeWidth={3} /> : null}
								</button>

								<div className="min-w-0 flex-1 space-y-1">
									<div className="flex items-center gap-2">
										<span
											className={`text-sm font-medium ${
												done ? "line-through text-[var(--inno-text-subtle)]" : "text-[var(--inno-text)]"
											}`}
										>
											{goal.title}
										</span>
										{goal.priority >= 0.8 && !done ? (
											<span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass("accent")}`}>
												{t("profile.goals.priorityBadge")}
											</span>
										) : null}
									</div>
									<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--inno-text-subtle)]">
										<span>{t(`profile.goals.typeOptions.${goal.type}`)}</span>
										{goal.success_criteria.length > 0 ? (
											<>
												<span>·</span>
												<span className="truncate">{goal.success_criteria[0]}</span>
											</>
										) : null}
									</div>
								</div>

								<Button
									variant="ghost"
									size="xs"
									className="shrink-0 text-[var(--inno-text-subtle)] hover:text-[var(--inno-danger)]"
									onClick={() => void removeGoal(goal.goal_id)}
								>
									{t("common.delete")}
								</Button>
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

export function NewGoalDialog({
	onClose,
	onSubmit,
}: {
	onClose: () => void;
	onSubmit: (input: {
		title: string;
		type: GoalType;
		priority: number;
		success_criteria: string[];
	}) => Promise<void>;
}) {
	const { t } = useTranslation();
	const [dialogContainer, setDialogContainer] = useState<HTMLDivElement | null>(null);
	const [title, setTitle] = useState("");
	const [type, setType] = useState<GoalType>("skill");
	const [priorityTier, setPriorityTier] = useState<PriorityTier>("high");
	const [criteriaText, setCriteriaText] = useState("");
	const [generating, setGenerating] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function handleGenerateCriteria() {
		const trimmed = title.trim();
		if (!trimmed) {
			setError("请先填写「想学什么」，再让 AI 生成达成标准");
			return;
		}
		setGenerating(true);
		setError(null);
		try {
			const list = await suggestGoalCriteria(trimmed, type);
			if (list.length > 0) {
				setCriteriaText(list.join("\n"));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setGenerating(false);
		}
	}

	async function handleSave() {
		setSaving(true);
		setError(null);
		try {
			await onSubmit({
				title: title.trim() || t("profile.goals.newGoalDefault"),
				type,
				priority: PRIORITY_VALUES[priorityTier],
				success_criteria: criteriaText
					.split("\n")
					.map((s) => s.trim())
					.filter(Boolean),
			});
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<Dialog
			label={t("profile.goals.newTitle")}
			onClose={onClose}
			className="m-auto max-h-[88vh] w-full max-w-[460px] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-0 text-[var(--inno-text)] shadow-xl backdrop:bg-black/40"
		>
			<div ref={setDialogContainer} className="flex max-h-[88vh] flex-col">
				<div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--inno-border)] px-6 py-4">
					<div>
						<h3 className="text-base font-semibold text-[var(--inno-text)]">
							{t("profile.goals.newTitle")}
						</h3>
						<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
							{t("profile.goals.newSubtitle")}
						</p>
					</div>
					<IconButton aria-label={t("common.cancel")} size="xs" onClick={onClose}>
						<X size={16} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
				<div className="space-y-1.5">
					<label htmlFor="learner-goal-title" className="block text-xs font-medium text-[var(--inno-text)]">
						{t("profile.goals.nameLabel")}
					</label>
					<Input
						id="learner-goal-title"
						data-autofocus
						placeholder={t("profile.goals.namePlaceholder") ?? ""}
						value={title}
						onChange={(e) => setTitle(e.target.value)}
					/>
				</div>

				<div className="grid grid-cols-2 gap-3">
					<div className="space-y-1.5">
						<span className="block text-xs font-medium text-[var(--inno-text)]">
							{t("profile.goals.type")}
						</span>
						<Select value={type} onValueChange={(v) => setType(v as GoalType)}>
							<SelectTrigger className="min-h-9 w-full text-sm">
								<SelectValue />
							</SelectTrigger>
							<SelectContent container={dialogContainer}>
								{GOAL_TYPES.map((tp) => (
									<SelectOption key={tp} value={tp} label={t(`profile.goals.typeOptions.${tp}`)} />
								))}
							</SelectContent>
						</Select>
					</div>

					<div className="space-y-1.5">
						<span className="block text-xs font-medium text-[var(--inno-text)]">
							{t("profile.goals.priority")}
						</span>
						<Select value={priorityTier} onValueChange={(v) => setPriorityTier(v as PriorityTier)}>
							<SelectTrigger className="min-h-9 w-full text-sm">
								<SelectValue />
							</SelectTrigger>
							<SelectContent container={dialogContainer}>
								<SelectOption value="high" label={t("profile.goals.priorityLevels.high")} />
								<SelectOption value="medium" label={t("profile.goals.priorityLevels.medium")} />
								<SelectOption value="low" label={t("profile.goals.priorityLevels.low")} />
							</SelectContent>
						</Select>
					</div>
				</div>

				<div className="space-y-1.5">
					<div className="flex items-center justify-between gap-2">
						<label htmlFor="learner-goal-criteria" className="block text-xs font-medium text-[var(--inno-text)]">
							{t("profile.goals.successCriteria")}{" "}
							<span className="font-normal text-[var(--inno-text-subtle)]">
								{t("profile.goals.successCriteriaHint")}
							</span>
						</label>
						<Button
							variant="ghost"
							size="xs"
							disabled={generating || saving}
							onClick={() => void handleGenerateCriteria()}
						>
							{generating ? <Spinner size={12} /> : <Sparkles size={12} />}
							{generating ? "生成中…" : "AI 辅助生成"}
						</Button>
					</div>
					<Textarea
						id="learner-goal-criteria"
						rows={3}
						placeholder={t("profile.goals.successCriteriaPlaceholder") ?? ""}
						value={criteriaText}
						onChange={(e) => setCriteriaText(e.target.value)}
					/>
				</div>
					{error ? (
						<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{error}
						</div>
					) : null}
				</div>

				<div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--inno-border)] px-6 py-3.5">
					<Button variant="secondary" size="sm" disabled={saving} onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" size="sm" disabled={saving} onClick={() => void handleSave()}>
						{saving ? t("common.saving") : t("profile.goals.addNew")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
