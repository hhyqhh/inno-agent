import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, MoreHorizontal, Pause, Pencil, Play, Plus, Trash2, X } from "lucide-react";
import { suggestGoalCriteria } from "../../api/learner.js";
import { useLearnerStore } from "../../stores/learner-store.js";
import type { GoalType, LearningGoal } from "../../types/learner.js";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Input,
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

function priorityToTier(priority: number): PriorityTier {
	if (priority >= 0.75) return "high";
	if (priority >= 0.45) return "medium";
	return "low";
}

export function GoalsCard({
	goals,
	onCreateNew,
}: {
	goals: LearningGoal[];
	onCreateNew?: () => void;
}) {
	const { t } = useTranslation();
	const [filter, setFilter] = useState<GoalFilter>("active");
	const [editingGoal, setEditingGoal] = useState<LearningGoal | null>(null);

	const visible = useMemo(
		() =>
			goals
				.filter((g) => (filter === "all" ? true : g.status === "active"))
				.sort((a, b) => b.priority - a.priority),
		[goals, filter],
	);

	async function toggleDone(goal: LearningGoal) {
		await useLearnerStore.getState().patchGoal(goal.goal_id, {
			status: goal.status === "completed" ? "active" : "completed",
		});
	}

	async function togglePaused(goal: LearningGoal) {
		await useLearnerStore.getState().patchGoal(goal.goal_id, {
			status: goal.status === "paused" ? "active" : "paused",
		});
	}

	async function removeGoal(goalId: string) {
		await useLearnerStore.getState().deleteGoal(goalId);
	}

	return (
		<>
			<section
				data-learner-section="goals"
				className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
			>
				<div className="flex items-center justify-between gap-2">
					<div className="flex min-w-0 items-baseline gap-2">
						<h2 className="text-sm font-semibold text-[var(--inno-text)]">
							{t("profile.sections.goals")}
						</h2>
						<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
							{visible.length}
						</span>
					</div>
					<div role="group" aria-label={t("profile.sections.goals")} className="flex items-center gap-1">
						{(
							[
								{ value: "active", label: t("profile.goals.filterActive") },
								{ value: "all", label: t("profile.goals.filterAll") },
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
				</div>

				{goals.length === 0 ? (
					<div className="flex flex-col items-center gap-2.5 py-6 text-center">
						<p className="text-xs text-[var(--inno-text-subtle)]">
							{t("profile.goals.empty")}
						</p>
						{onCreateNew ? (
							<Button variant="secondary" size="xs" shape="pill" onClick={onCreateNew}>
								<Plus size={13} />
								<span>{t("profile.goals.addNew")}</span>
							</Button>
						) : null}
					</div>
				) : visible.length === 0 ? (
					<p className="py-6 text-center text-xs text-[var(--inno-text-subtle)]">
						{t("profile.goals.emptyActive")}
					</p>
				) : (
					<div className="divide-y divide-[var(--inno-border)]">
						{visible.map((goal) => {
							const done = goal.status === "completed";
							const paused = goal.status === "paused";
							return (
								<div
									key={goal.goal_id}
									className="group flex items-center gap-3 py-3 first:pt-1 last:pb-1"
								>
									<button
										type="button"
										aria-label={done ? t("profile.goals.markActive") : t("profile.goals.markComplete")}
										onClick={() => void toggleDone(goal)}
										className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-colors ${
											done
												? "border-[var(--inno-success)] bg-[var(--inno-success)] text-[var(--inno-primary-fg)]"
												: "border-[var(--inno-border-strong)] hover:border-[var(--inno-text)]"
										}`}
									>
										{done ? <Check size={12} strokeWidth={3} /> : null}
									</button>

									<div className="min-w-0 flex-1 space-y-1">
										<div className="flex flex-wrap items-center gap-1.5">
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
											{paused ? (
												<span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-medium ${toneBadgeClass("neutral")}`}>
													{t("profile.goals.statusOptions.paused")}
												</span>
											) : null}
										</div>
										<div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
											<span>{t(`profile.goals.typeOptions.${goal.type}`)}</span>
											{goal.success_criteria.length > 0 ? (
												<>
													<span>·</span>
													<span className="line-clamp-2">{goal.success_criteria[0]}</span>
												</>
											) : null}
										</div>
									</div>

									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<IconButton
												size="xs"
												aria-label={t("profile.goals.moreActions")}
												title={t("profile.goals.moreActions")}
												className="shrink-0 opacity-70 transition-opacity hover:opacity-100 group-hover:opacity-100"
											>
												<MoreHorizontal size={15} />
											</IconButton>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end">
											<DropdownMenuActionItem
												icon={<Pencil size={14} aria-hidden="true" />}
												label={t("common.edit")}
												onSelect={() => setEditingGoal(goal)}
											/>
											{!done ? (
												<DropdownMenuActionItem
													icon={paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
													label={paused ? t("profile.goals.resume") : t("profile.goals.pause")}
													onSelect={() => void togglePaused(goal)}
												/>
											) : null}
											<DropdownMenuSeparator />
											<DropdownMenuActionItem
												variant="danger"
												icon={<Trash2 size={14} aria-hidden="true" />}
												label={t("common.delete")}
												onSelect={() => void removeGoal(goal.goal_id)}
											/>
										</DropdownMenuContent>
									</DropdownMenu>
								</div>
							);
						})}
					</div>
				)}
			</section>

			{editingGoal ? (
				<NewGoalDialog
					initialGoal={editingGoal}
					onClose={() => setEditingGoal(null)}
					onSubmit={async (input) => {
						await useLearnerStore.getState().patchGoal(editingGoal.goal_id, input);
					}}
				/>
			) : null}
		</>
	);
}

export function NewGoalDialog({
	initialGoal,
	onClose,
	onSubmit,
}: {
	initialGoal?: LearningGoal;
	onClose: () => void;
	onSubmit: (input: {
		title: string;
		type: GoalType;
		priority: number;
		success_criteria: string[];
	}) => Promise<void>;
}) {
	const { t } = useTranslation();
	const isEditing = Boolean(initialGoal);
	const [dialogContainer, setDialogContainer] = useState<HTMLDivElement | null>(null);
	const [title, setTitle] = useState(initialGoal?.title ?? "");
	const [type, setType] = useState<GoalType>(initialGoal?.type ?? "skill");
	const [priorityTier, setPriorityTier] = useState<PriorityTier>(
		initialGoal ? priorityToTier(initialGoal.priority) : "high",
	);
	const [criteriaText, setCriteriaText] = useState(initialGoal?.success_criteria.join("\n") ?? "");
	const [generating, setGenerating] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!initialGoal) return;
		setTitle(initialGoal.title);
		setType(initialGoal.type);
		setPriorityTier(priorityToTier(initialGoal.priority));
		setCriteriaText(initialGoal.success_criteria.join("\n"));
	}, [initialGoal]);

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
			label={isEditing ? t("profile.goals.editTitle") : t("profile.goals.newTitle")}
			onClose={onClose}
			className="m-auto flex max-h-[min(88vh,100%)] w-[min(480px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div ref={setDialogContainer} className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2 pt-5">
					<div>
						<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
							{isEditing ? t("profile.goals.editTitle") : t("profile.goals.newTitle")}
						</h3>
						<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
							{t("profile.goals.newSubtitle")}
						</p>
					</div>
					<IconButton aria-label={t("common.close")} title={t("common.close")} size="xs" shape="pill" onClick={onClose}>
						<X size={16} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-3">
					<div className="space-y-1.5">
						<label htmlFor="learner-goal-title" className="block text-sm font-medium text-[var(--inno-text)]">
							{t("profile.goals.nameLabel")}
						</label>
						<Input
							id="learner-goal-title"
							data-autofocus
							className="h-10 rounded-xl px-3.5 text-sm"
							placeholder={t("profile.goals.namePlaceholder") ?? ""}
							value={title}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>

					<div className="grid grid-cols-2 gap-3">
						<div className="space-y-1.5">
							<span className="block text-sm font-medium text-[var(--inno-text)]">
								{t("profile.goals.type")}
							</span>
							<Select value={type} onValueChange={(v) => setType(v as GoalType)}>
								<SelectTrigger className="min-h-10 w-full rounded-xl px-3.5 text-sm">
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
							<span className="block text-sm font-medium text-[var(--inno-text)]">
								{t("profile.goals.priority")}
							</span>
							<Select value={priorityTier} onValueChange={(v) => setPriorityTier(v as PriorityTier)}>
								<SelectTrigger className="min-h-10 w-full rounded-xl px-3.5 text-sm">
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
							<label htmlFor="learner-goal-criteria" className="block text-sm font-medium text-[var(--inno-text)]">
								{t("profile.goals.successCriteria")}{" "}
								<span className="text-xs font-normal text-[var(--inno-text-subtle)]">
									{t("profile.goals.successCriteriaHint")}
								</span>
							</label>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								disabled={generating || saving}
								onClick={() => void handleGenerateCriteria()}
							>
								{generating ? <Spinner size={12} /> : null}
								<span>{generating ? t("profile.goals.generating", "生成中…") : t("profile.goals.aiAssist", "AI 辅助生成")}</span>
							</Button>
						</div>
						<Textarea
							id="learner-goal-criteria"
							rows={3}
							className="rounded-xl px-3.5 py-2.5 text-sm"
							placeholder={t("profile.goals.successCriteriaPlaceholder") ?? ""}
							value={criteriaText}
							onChange={(e) => setCriteriaText(e.target.value)}
						/>
					</div>

					{error ? (
						<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2 text-xs text-[var(--inno-danger)]">
							{error}
						</div>
					) : null}
				</div>

				<div className="flex shrink-0 items-center justify-end gap-2.5 px-6 pb-5 pt-3">
					<Button variant="secondary" size="sm" shape="pill" className="px-5" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" className="px-5" disabled={saving} onClick={() => void handleSave()}>
						{saving ? t("common.saving") : t("common.save")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
