import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotionConfig } from "motion/react";
import {
	Archive, Check, ChevronRight, CircleCheck, CircleDot, CirclePause, Flag, Folder,
	GraduationCap, Lightbulb, type LucideIcon, Plus, Repeat2, Target, Trash2, X, Zap,
} from "lucide-react";
import { GoalCriteriaEditor } from "./GoalCriteriaEditor.js";
import type { GoalStatus, GoalType, LearningGoal } from "../../types/learner.js";
import {
	AssetIcon,
	Button,
	ConfirmCard,
	Dialog,
	filterPillClass,
	IconButton,
	PAGE_BANNER_WASH,
	PromptButton,
	Select,
	SelectContent,
	SelectOption,
	SelectTrigger,
	SelectValue,
	Spinner,
	Textarea,
	useUITransition,
} from "../ui/index.js";
import {
	GOAL_TYPES,
	PRIORITY_VALUES,
	type PriorityTier,
} from "./profile-utils.js";

export type GoalStatusFilter = "all" | GoalStatus;

const GOAL_STATUSES: readonly GoalStatus[] = ["active", "paused", "completed", "archived"];

function priorityToTier(priority: number): PriorityTier {
	if (priority >= 0.75) return "high";
	if (priority >= 0.45) return "medium";
	return "low";
}

function priorityColorClass(tier: PriorityTier): string {
	switch (tier) {
		case "high":
			return "text-[var(--inno-warning)]";
		case "medium":
			return "text-[var(--inno-accent)]";
		default:
			return "text-[var(--inno-text-subtle)]";
	}
}

export function GoalRowItem({
	goal,
	expanded = false,
	onToggleDone,
	onOpen,
}: {
	goal: LearningGoal;
	expanded?: boolean;
	onToggleDone: () => void | Promise<void>;
	onOpen: () => void;
}) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotionConfig();
	const done = goal.status === "completed";
	const priTier = priorityToTier(goal.priority);
	const [pendingTarget, setPendingTarget] = useState<"completed" | "active" | null>(null);
	const [showPulseRing, setShowPulseRing] = useState(false);
	const timerRef = useRef<number | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (timerRef.current !== null) {
				window.clearTimeout(timerRef.current);
				timerRef.current = null;
			}
		};
	}, []);

	async function commitToggle() {
		try {
			await onToggleDone();
		} catch {
			// Parent surfaces error feedback; clearing pendingTarget rolls the row back cleanly.
		} finally {
			if (mountedRef.current) {
				setPendingTarget(null);
				setShowPulseRing(false);
			}
		}
	}

	function handleToggleClick() {
		if (pendingTarget !== null) return;
		const nextTarget: "completed" | "active" = done ? "active" : "completed";
		setPendingTarget(nextTarget);
		if (nextTarget === "completed" && !reducedMotion) {
			// Hold the check-fill beat briefly so the learner sees tactile completion
			// feedback before active-only lists slide the row out.
			setShowPulseRing(true);
			timerRef.current = window.setTimeout(() => {
				timerRef.current = null;
				if (mountedRef.current) setShowPulseRing(false);
				void commitToggle();
			}, 320);
			return;
		}
		void commitToggle();
	}

	const isPending = pendingTarget !== null;
	const displayStatus: GoalStatus =
		pendingTarget === "completed"
			? "completed"
			: pendingTarget === "active"
				? "active"
				: goal.status;
	const visualDone = displayStatus === "completed";

	return (
		<div className="px-1 py-1">
			<div
				data-goal-row={goal.goal_id}
				className="group/goal-row flex items-center rounded-xl transition-colors duration-[var(--inno-dur-ui)] ease-inno-out hover:bg-[var(--inno-surface-muted)]/75 has-[button:focus-visible]:bg-[var(--inno-surface-muted)]/55"
			>
				<span className="flex shrink-0 items-center self-stretch py-2.5 pl-2">
					<motion.span
						animate={showPulseRing && !reducedMotion ? { scale: [1, 1.18, 1] } : { scale: 1 }}
						transition={{ duration: reducedMotion ? 0 : 0.28, ease: [0.22, 1, 0.36, 1] }}
						className="inline-flex shrink-0 items-center justify-center"
					>
						<Button
							variant="ghost"
							size="compact"
							shape="pill"
							aria-label={visualDone ? t("profile.goals.markActive") : t("profile.goals.markComplete")}
							aria-pressed={visualDone}
							aria-busy={isPending || undefined}
							title={visualDone ? t("profile.goals.markActive") : t("profile.goals.markComplete")}
							onClick={handleToggleClick}
							className={`h-[18px] min-h-[18px] w-[18px] shrink-0 rounded-full border p-0 transition-[background-color,border-color,color,box-shadow] duration-200 ${
								visualDone
									? `border-[var(--inno-success)] bg-[var(--inno-success)] text-[var(--inno-primary-fg)] enabled:hover:bg-[var(--inno-success)] enabled:hover:text-[var(--inno-primary-fg)] ${
										showPulseRing ? "ring-4 ring-[var(--inno-success)]/25" : ""
									}`
									: "border-[var(--inno-border-strong)] bg-transparent text-transparent enabled:hover:border-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)]/50 enabled:hover:text-[var(--inno-accent)]"
							}`}
						>
							<AnimatePresence initial={false}>
								{visualDone ? (
									<motion.span
										key="check"
										initial={reducedMotion ? false : { scale: 0.3, opacity: 0 }}
										animate={{ scale: 1, opacity: 1 }}
										exit={reducedMotion ? { opacity: 0 } : { scale: 0.3, opacity: 0 }}
										transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
										className="inline-flex items-center justify-center"
									>
										<Check size={11} strokeWidth={3} aria-hidden="true" />
									</motion.span>
								) : null}
							</AnimatePresence>
						</Button>
					</motion.span>
				</span>

				<Button
					variant="ghost"
					size="md"
					onClick={onOpen}
					className="flex h-auto min-h-0 min-w-0 flex-1 items-center justify-between gap-2.5 rounded-r-xl py-2.5 pl-3 pr-2 text-left whitespace-normal enabled:hover:bg-transparent"
				>
					<span
						className={`min-w-0 flex-1 space-y-1 transition-opacity duration-200 ${
							visualDone ? "opacity-75" : "opacity-100"
						}`}
					>
						<span
							className={`block text-sm font-medium leading-[20px] transition-colors duration-200 ${
								visualDone ? "line-through text-[var(--inno-text-subtle)]" : "text-[var(--inno-text)]"
							}`}
						>
							{goal.title}
						</span>
						<span className="flex flex-wrap items-center gap-1.5 text-xs font-normal leading-[16px] text-[var(--inno-text-subtle)]">
							<span>{t(`profile.goals.typeOptions.${goal.type}`)}</span>
							<span aria-hidden="true">·</span>
							<span className={`inline-flex items-center gap-1 ${priorityColorClass(priTier)}`}>
								<Flag size={11} aria-hidden="true" />
								<span>{t(`profile.goals.priorityLevels.${priTier}`)}</span>
							</span>
							{expanded ? (
								<>
									<span aria-hidden="true">·</span>
									<span>{t(`profile.goals.statusOptions.${displayStatus}`)}</span>
								</>
							) : null}
						</span>
						{expanded && goal.success_criteria.length > 0 ? (
							<span className="block whitespace-pre-line pt-0.5 text-inno-caption font-normal leading-[19px] text-[var(--inno-text-muted)]">
								{goal.success_criteria.join("\n")}
							</span>
						) : null}
					</span>
					<ChevronRight
						size={15}
						aria-hidden="true"
						className="shrink-0 text-[var(--inno-text-subtle)] transition-transform duration-[var(--inno-dur-fast)] ease-inno-out group-hover/goal-row:translate-x-0.5 motion-reduce:transform-none"
					/>
				</Button>
			</div>
		</div>
	);
}

export function GoalsTabView({
	goals,
	filter,
	onFilterChange,
	onToggleDone,
	onEditGoal,
	onCreateNew,
}: {
	goals: LearningGoal[];
	filter: GoalStatusFilter;
	onFilterChange: (next: GoalStatusFilter) => void;
	onToggleDone: (goal: LearningGoal) => void | Promise<void>;
	onEditGoal: (goal: LearningGoal) => void;
	onCreateNew: () => void;
}) {
	const { t } = useTranslation();
	const reducedMotion = useReducedMotionConfig();
	const layoutTransition = useUITransition("layout");

	const visible = useMemo(
		() =>
			goals
				.filter((g) => (filter === "all" ? true : g.status === filter))
				.sort((a, b) => b.priority - a.priority),
		[goals, filter],
	);

	const filterOptions: Array<{ value: GoalStatusFilter; label: string }> = [
		{ value: "all", label: t("profile.goals.filterAll") },
		...GOAL_STATUSES.map((st) => ({
			value: st,
			label: t(`profile.goals.statusOptions.${st}`),
		})),
	];

	return (
		<section data-learner-section="goals" className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div
					role="group"
					aria-label={t("profile.sections.goals")}
					className="flex flex-wrap items-center gap-1.5"
				>
					{filterOptions.map((opt) => {
						const active = filter === opt.value;
						return (
							<Button
								key={opt.value}
								variant="ghost"
								size="xs"
								shape="pill"
								aria-pressed={active}
								onClick={() => onFilterChange(opt.value)}
								className={filterPillClass(active)}
							>
								{opt.label}
							</Button>
						);
					})}
				</div>
				<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
					{t("profile.goals.countSummary", { count: visible.length })}
				</span>
			</div>

			{visible.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
					<p className="text-sm text-[var(--inno-text-subtle)]">
						{goals.length === 0 ? t("profile.goals.empty") : t("profile.goals.emptyActive")}
					</p>
					<Button variant="secondary" size="sm" shape="pill" onClick={onCreateNew}>
						<Plus size={14} aria-hidden="true" />
						<span>{t("profile.goals.addNew")}</span>
					</Button>
				</div>
			) : (
				<div className="-mx-3">
					<AnimatePresence initial={false}>
						{visible.map((g) => (
							<motion.div
								key={g.goal_id}
								layout={!reducedMotion}
								initial={reducedMotion ? false : { opacity: 0, height: 0 }}
								animate={{ opacity: 1, height: "auto", x: 0 }}
								exit={
									reducedMotion
										? { opacity: 0 }
										: { opacity: 0, height: 0, x: 10, transition: { duration: 0.24, ease: [0.4, 0, 0.2, 1] } }
								}
								transition={layoutTransition}
								className="group/goal-motion overflow-hidden"
							>
								<GoalRowItem
									goal={g}
									expanded
									onToggleDone={() => onToggleDone(g)}
									onOpen={() => onEditGoal(g)}
								/>
								<div
									aria-hidden="true"
									className="mx-3 border-b border-[var(--inno-border)] group-last/goal-motion:hidden"
								/>
							</motion.div>
						))}
					</AnimatePresence>
				</div>
			)}
		</section>
	);
}

const PRIORITIES: readonly PriorityTier[] = ["high", "medium", "low"];
const GOAL_ICONS = { skill: Zap, concept: Lightbulb, project: Folder, exam: GraduationCap, habit: Repeat2 };
const STATUS_ICONS = { active: CircleDot, paused: CirclePause, completed: CircleCheck, archived: Archive };

function GoalProperty<T extends string>({
	label, value, values, labelFor, iconFor, color, onChange, disabled,
}: {
	label: string;
	value: T;
	values: readonly T[];
	labelFor: (key: T) => string;
	iconFor: (key: T) => LucideIcon;
	color: string;
	onChange: (key: T) => void;
	disabled: boolean;
}) {
	const Icon = iconFor(value);
	return (
		<div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,60%)] items-center gap-1.5 @[420px]/goal:grid-cols-1">
			<div className="text-xs font-medium text-inno-text-muted">{label}</div>
			<Select
				value={value}
				disabled={disabled}
				onValueChange={(key) => {
					const next = values.find((option) => option === key);
					if (next) onChange(next);
				}}
			>
				<SelectTrigger
					aria-label={label}
					className="min-h-9 w-full rounded-xl border-transparent bg-inno-surface-muted px-3 text-inno-caption"
				>
					<Icon size={16} aria-hidden="true" className={`shrink-0 ${color}`} />
					<span className="min-w-0 flex-1 truncate"><SelectValue /></span>
				</SelectTrigger>
				<SelectContent>
					{values.map((option) => {
						const OptionIcon = iconFor(option);
						return (
							<SelectOption
								key={option}
								value={option}
								label={labelFor(option)}
								icon={<OptionIcon size={15} aria-hidden="true" />}
							/>
						);
					})}
				</SelectContent>
			</Select>
		</div>
	);
}


export function NewGoalDialog({
	initialGoal,
	onClose,
	onSubmit,
	onDelete,
}: {
	initialGoal?: LearningGoal;
	onClose: () => void;
	onSubmit: (input: {
		title: string;
		type: GoalType;
		priority: number;
		status: GoalStatus;
		success_criteria: string[];
	}) => Promise<void>;
	onDelete?: (goalId: string) => Promise<void>;
}) {
	const { t } = useTranslation();
	const isEditing = Boolean(initialGoal);
	const [title, setTitle] = useState(initialGoal?.title ?? "");
	const [type, setType] = useState<GoalType>(initialGoal?.type ?? "skill");
	const [priorityTier, setPriorityTier] = useState<PriorityTier>(
		initialGoal ? priorityToTier(initialGoal.priority) : "high",
	);
	const [status, setStatus] = useState<GoalStatus>(initialGoal?.status ?? "active");
	const [criteriaText, setCriteriaText] = useState(initialGoal?.success_criteria.join("\n") ?? "");
	const [saving, setSaving] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!initialGoal) return;
		setTitle(initialGoal.title);
		setType(initialGoal.type);
		setPriorityTier(priorityToTier(initialGoal.priority));
		setStatus(initialGoal.status);
		setCriteriaText(initialGoal.success_criteria.join("\n"));
		setConfirmDelete(false);
		setConfirmDiscard(false);
	}, [initialGoal]);

	const isDirty = Boolean(
		title.trim() !== (initialGoal?.title ?? "").trim()
		|| type !== (initialGoal?.type ?? "skill")
		|| priorityTier !== (initialGoal ? priorityToTier(initialGoal.priority) : "high")
		|| status !== (initialGoal?.status ?? "active")
		|| criteriaText.trim() !== (initialGoal?.success_criteria.join("\n") ?? "").trim(),
	);

	function handleRequestClose() {
		if (saving) return;
		if (isDirty) {
			setConfirmDiscard(true);
			return;
		}
		onClose();
	}

	async function handleSave() {
		if (!title.trim()) return;
		setSaving(true);
		setError(null);
		try {
			await onSubmit({
				title: title.trim(),
				type,
				priority: PRIORITY_VALUES[priorityTier],
				status,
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

	async function handleDeleteConfirmed() {
		if (!initialGoal || !onDelete || saving) return;
		setSaving(true);
		try {
			await onDelete(initialGoal.goal_id);
			onClose();
		} catch (err) {
			setConfirmDelete(false);
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<>
		<Dialog
			label={isEditing ? t("profile.goals.editTitle") : t("profile.goals.newTitle")}
			onClose={handleRequestClose}
			className="m-auto flex max-h-[min(88vh,720px)] w-[min(576px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex shrink-0 items-center justify-between gap-3 px-6 pt-5 pb-4">
				<h3 className="text-lg font-semibold">
					{isEditing ? t("profile.goals.editTitle") : t("profile.goals.newTitle")}
				</h3>
				<IconButton aria-label={t("common.close")} size="xs" shape="pill" onClick={handleRequestClose} disabled={saving}>
					<X size={16} />
				</IconButton>
			</div>

			<div className="inno-stable-scroll @container/goal min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-5">
				<div className={`${PAGE_BANNER_WASH} flex items-center gap-3 rounded-xl border border-transparent p-3 focus-within:border-inno-border-strong @[420px]/goal:gap-4 @[420px]/goal:p-4`}>
					<AssetIcon src="/skill-icons/agent-focus-training.svg" size={46} fallback={<Target size={38} aria-hidden="true" />} />
					<div className="min-w-0 flex-1">
						<label htmlFor="learner-goal-title" className="block text-xs font-medium text-inno-text-muted">
							{t("profile.goals.nameLabel")}
						</label>
						<Textarea
							id="learner-goal-title"
							data-autofocus
							variant="bare"
							rows={1}
							required
							disabled={saving}
							placeholder={t("profile.goals.namePlaceholder")}
							value={title}
							onChange={(e) => setTitle(e.target.value.replace(/[\r\n]+/g, " "))}
							className="inno-stable-scroll mt-1 block max-h-32 min-h-7 resize-none overflow-y-auto text-base font-semibold leading-7 [field-sizing:content] placeholder:font-normal @[420px]/goal:text-lg"
						/>
					</div>
				</div>

				<div className={`grid gap-2 @[420px]/goal:gap-3 ${isEditing ? "@[420px]/goal:grid-cols-3" : "@[420px]/goal:grid-cols-2"}`}>
					<GoalProperty
						label={t("profile.goals.type")}
						value={type}
						values={GOAL_TYPES}
						labelFor={(tp) => t(`profile.goals.typeOptions.${tp}`)}
						iconFor={(tp) => GOAL_ICONS[tp]}
						color="text-inno-accent"
						onChange={setType}
						disabled={saving}
					/>
					<GoalProperty
						label={t("profile.goals.priority")}
						value={priorityTier}
						values={PRIORITIES}
						labelFor={(tier) => t(`profile.goals.priorityLevels.${tier}`)}
						iconFor={() => Flag}
						color={priorityColorClass(priorityTier)}
						onChange={setPriorityTier}
						disabled={saving}
					/>
					{isEditing && (
						<GoalProperty
							label={t("profile.goals.status")}
							value={status}
							values={GOAL_STATUSES}
							labelFor={(st) => t(`profile.goals.statusOptions.${st}`)}
							iconFor={(st) => STATUS_ICONS[st]}
							color={status === "active" || status === "completed" ? "text-inno-success" : "text-inno-text-muted"}
							onChange={setStatus}
							disabled={saving}
						/>
					)}
				</div>

				<GoalCriteriaEditor
					key={initialGoal?.goal_id}
					title={title}
					type={type}
					value={criteriaText}
					onChange={setCriteriaText}
					disabled={saving}
				/>

				{error ? (
					<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
			</div>

			<div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--inno-border)] px-6 py-4">
				<div>
					{isEditing && onDelete ? (
						<Button
							variant="ghost"
							className="-ml-2 text-inno-text-muted enabled:hover:bg-inno-danger-bg enabled:hover:text-inno-danger"
							size="sm"
							shape="pill"
							disabled={saving}
							onClick={() => setConfirmDelete(true)}
						>
							<Trash2 size={14} aria-hidden="true" />
							<span>{t("common.delete")}</span>
						</Button>
					) : null}
				</div>
				<div className="flex items-center gap-2">
					<Button variant="secondary" size="sm" shape="pill" onClick={handleRequestClose} disabled={saving}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						size="sm"
						shape="pill"
						disabled={saving || !title.trim()}
						onClick={() => void handleSave()}
					>
						{saving ? <Spinner size={13} /> : null}
						<span>{isEditing ? t("common.save") : t("profile.goals.createAction")}</span>
					</Button>
				</div>
			</div>
		</Dialog>

		{confirmDelete && initialGoal ? (
			<Dialog
				role="alertdialog"
				label={t("profile.goals.deleteConfirmTitle")}
				className="inno-prompt-dialog"
				onClose={() => {
					if (!saving) setConfirmDelete(false);
				}}
			>
				<ConfirmCard
					className="w-[min(420px,88vw)]"
					title={t("profile.goals.deleteConfirmTitle")}
					description={t("profile.goals.deleteConfirmDesc", { title: initialGoal.title })}
					actions={
						<>
							<PromptButton
								variant="secondary"
								disabled={saving}
								onClick={() => setConfirmDelete(false)}
							>
								{t("common.cancel")}
							</PromptButton>
							<PromptButton
								variant="danger"
								disabled={saving}
								onClick={() => void handleDeleteConfirmed()}
							>
								{saving ? <Spinner size={13} /> : null}
								<span>{t("common.delete")}</span>
							</PromptButton>
						</>
					}
				/>
			</Dialog>
		) : null}

		{confirmDiscard ? (
			<Dialog
				role="alertdialog"
				label={t("profile.bioEditor.discardConfirm")}
				className="inno-prompt-dialog"
				onClose={() => {
					if (!saving) setConfirmDiscard(false);
				}}
			>
				<ConfirmCard
					className="w-[min(420px,88vw)]"
					title={t("profile.bioEditor.discardConfirm")}
					description={t("profile.bioEditor.discardDesc")}
					actions={
						title.trim() ? (
							<>
								<PromptButton
									variant="ghost-danger"
									className="mr-auto"
									disabled={saving}
									onClick={onClose}
								>
									{t("profile.bioEditor.discard")}
								</PromptButton>
								<PromptButton
									variant="secondary"
									disabled={saving}
									onClick={() => setConfirmDiscard(false)}
								>
									{t("profile.bioEditor.keepEditing")}
								</PromptButton>
								<PromptButton
									variant="primary"
									disabled={saving}
									onClick={() => void handleSave()}
								>
									{saving ? <Spinner size={13} /> : null}
									<span>{t("profile.bioEditor.saveAndClose")}</span>
								</PromptButton>
							</>
						) : (
							<>
								<PromptButton
									variant="secondary"
									disabled={saving}
									onClick={() => setConfirmDiscard(false)}
								>
									{t("profile.bioEditor.keepEditing")}
								</PromptButton>
								<PromptButton
									variant="danger"
									disabled={saving}
									onClick={onClose}
								>
									{t("profile.bioEditor.discard")}
								</PromptButton>
							</>
						)
					}
				/>
			</Dialog>
		) : null}
		</>
	);
}
