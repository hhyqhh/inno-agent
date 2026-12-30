import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, GraduationCap, Plus, RotateCcw, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { generateLearnerSummary } from "../../api/learner.js";
import type { LearningDirection } from "../../types/learner.js";
import {
	Button,
	ConfirmCard,
	Dialog,
	IconButton,
	Input,
	Spinner,
	Textarea,
	useScrollEdgeFade,
} from "../ui/index.js";
import {
	getLearnerTheme,
	getLearnerThemeName,
	LEARNER_THEMES,
	matchThemeId,
} from "./learner-themes.js";
import {
	arePartialPreferencesEqual,
	BIO_MAX_LENGTH,
	joinProfileSummary,
} from "./profile-utils.js";

function cloneDirections(list: LearningDirection[]): LearningDirection[] {
	return list.map((d) => ({
		...d,
		preferences: d.preferences ? { ...d.preferences } : d.preferences,
		domain_keys: d.domain_keys ? [...d.domain_keys] : undefined,
	}));
}

function areDirectionsEqual(a: LearningDirection[], b: LearningDirection[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const da = a[i];
		const db = b[i];
		if (
			da.direction_id !== db.direction_id
			|| da.name !== db.name
			|| da.theme_id !== db.theme_id
			|| da.active !== db.active
			|| (da.summary ?? "") !== (db.summary ?? "")
			|| !arePartialPreferencesEqual(da.preferences, db.preferences)
		) {
			return false;
		}
	}
	return true;
}

function SummaryField({
	direction,
	value,
	onChange,
	saving,
}: {
	direction?: LearningDirection;
	value: string;
	onChange: (text: string) => void;
	saving: boolean;
}) {
	const { t } = useTranslation();
	const [generating, setGenerating] = useState(false);
	const [proposal, setProposal] = useState("");
	const [original, setOriginal] = useState<string | null>(null);
	const [error, setError] = useState("");

	async function generate() {
		if (generating || saving) return;
		setGenerating(true);
		setError("");
		try {
			const generated = direction
				? await generateLearnerSummary(direction.name)
				: await generateLearnerSummary();
			if (generated.trim()) setProposal(generated.trim().slice(0, BIO_MAX_LENGTH));
			else setError(t("profile.bioEditor.noSuggestion"));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setGenerating(false);
		}
	}

	return (
		<section className="min-w-0 space-y-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<label htmlFor="learner-bio-summary" className="min-w-0 break-words text-sm font-semibold">
					{direction
						? t("profile.bioEditor.directionSummary", { name: direction.name })
						: t("profile.bioEditor.summaryLabel")}
				</label>
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					disabled={generating || saving}
					onClick={() => {
						if (original !== null) {
							onChange(original);
							setOriginal(null);
						} else {
							void generate();
						}
					}}
					className="shrink-0 gap-1.5 text-xs text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
				>
					{generating ? <Spinner size={13} /> : original !== null ? <RotateCcw size={13} /> : <Sparkles size={13} />}
					{generating
						? t("profile.summary.generating")
						: original !== null
							? t("profile.bioEditor.restoreOriginal")
							: t("profile.bioEditor.generateSummary")}
				</Button>
			</div>
			<div className="rounded-xl border border-transparent bg-inno-surface-muted px-4 pt-3 pb-2 focus-within:border-inno-border-strong">
				<Textarea
					id="learner-bio-summary"
					data-autofocus
					variant="bare"
					rows={4}
					disabled={saving}
					maxLength={BIO_MAX_LENGTH}
					placeholder={direction
						? t("profile.bioEditor.directionPlaceholder", { name: direction.name })
						: t("profile.bioEditor.summaryPlaceholder")}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					className="inno-stable-scroll block min-h-24 max-h-48 resize-none overflow-y-auto leading-relaxed [field-sizing:content]"
				/>
				<div className="mt-2 flex items-end justify-between gap-3 text-xs text-inno-text-subtle">
					<span>{t(direction ? "profile.bioEditor.directionHint" : "profile.bioEditor.summaryHint")}</span>
					<span className={`shrink-0 ${value.length >= BIO_MAX_LENGTH ? "text-inno-warning" : ""}`}>
						{value.length} / {BIO_MAX_LENGTH}
					</span>
				</div>
			</div>
			{proposal && (
				<div className="space-y-2 rounded-xl bg-inno-accent-soft px-4 py-3" aria-live="polite">
					<div className="flex items-center gap-2">
						<span className="flex-1 text-inno-caption font-medium">{t("profile.bioEditor.suggestion")}</span>
						<Button size="xs" variant="ghost" disabled={saving} onClick={() => setProposal("")}>
							{t("profile.bioEditor.dismissSuggestion")}
						</Button>
						<Button
							size="xs"
							shape="pill"
							variant="secondary"
							disabled={saving}
							onClick={() => {
								setOriginal(value);
								onChange(proposal);
								setProposal("");
							}}
						>
							{t("profile.bioEditor.applySuggestion")}
						</Button>
					</div>
					<p className="whitespace-pre-line break-words text-sm leading-relaxed">{proposal}</p>
				</div>
			)}
			{error && <p role="alert" className="text-xs text-inno-danger">{error}</p>}
		</section>
	);
}


export function BioEditorDialog({
	bio,
	rawRecordLines,
	directions: initialDirections,
	initialScopeId = "",
	onSave,
	onClose,
}: {
	bio: string;
	rawRecordLines: string[];
	directions: LearningDirection[];
	initialScopeId?: string;
	onSave: (patch: {
		profile_summary?: string;
		directions?: LearningDirection[];
	}) => Promise<void>;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const [initialSummary] = useState(() => bio.trim());
	const [baselineDirections] = useState<LearningDirection[]>(() => cloneDirections(initialDirections));
	const [summary, setSummary] = useState(initialSummary);
	const [dirs, setDirs] = useState<LearningDirection[]>(() => cloneDirections(initialDirections));
	const [entry, setEntry] = useState("");
	const [managing, setManaging] = useState(false);
	const [scopeId, setScopeId] = useState(() =>
		initialDirections.some((d) => d.active && d.direction_id === initialScopeId) ? initialScopeId : "",
	);
	const [saving, setSaving] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();

	const activeDirections = useMemo(() => dirs.filter((d) => d.active), [dirs]);

	const current = activeDirections.find((d) => d.direction_id === scopeId);
	const candidateDirections = useMemo(() => {
		const q = entry.trim().toLowerCase();
		const inactiveDirs = dirs
			.filter((d) => !d.active)
			.map((d) => ({ name: d.name, theme_id: d.theme_id }));
		const themeCandidates = LEARNER_THEMES
			.filter((theme) => theme.id !== "general")
			.filter(
				(theme) =>
					!dirs.some(
						(d) =>
							d.active
							&& (d.name.toLowerCase() === getLearnerThemeName(theme, i18n.language).toLowerCase()
								|| d.theme_id === theme.id),
					),
			)
			.map((theme) => ({
				name: getLearnerThemeName(theme, i18n.language),
				theme_id: theme.id,
			}));
		const merged = [
			...inactiveDirs,
			...themeCandidates.filter((theme) => !inactiveDirs.some((d) => d.name.toLowerCase() === theme.name.toLowerCase())),
		];
		const filtered = q ? merged.filter((item) => item.name.toLowerCase().includes(q)) : merged;
		return q ? filtered.slice(0, 12) : filtered.slice(0, 8);
	}, [dirs, entry, i18n.language]);

	const isDirty = Boolean(
		summary.trim() !== initialSummary
		|| entry.trim()
		|| !areDirectionsEqual(dirs, baselineDirections),
	);

	function enableDirectionInList(name: string, list: LearningDirection[]) {
		const trimmed = name.trim();
		if (!trimmed) return;
		const existingIdx = list.findIndex((d) => d.name.toLowerCase() === trimmed.toLowerCase());
		const nowIso = new Date().toISOString();
		if (existingIdx >= 0) {
			const existing = list[existingIdx];
			if (!existing.active) list[existingIdx] = { ...existing, active: true, updated_at: nowIso };
			return existing.direction_id;
		}
		const id = `dir_${Date.now().toString(36)}_${list.length}`;
		list.push({
			direction_id: id,
			name: trimmed,
			theme_id: matchThemeId(trimmed),
			active: true,
			updated_at: nowIso,
		});
		return id;
	}

	function handleAddDirection(name: string) {
		if (!name.trim()) return;
		const next = [...dirs];
		const id = enableDirectionInList(name, next);
		if (id) setScopeId(id);
		setManaging(false);
		setDirs(next);
		setEntry("");
	}

	function handleRemoveDirection(target: LearningDirection) {
		if (scopeId === target.direction_id) setScopeId("");
		setDirs(
			dirs.map((d) => (d.direction_id === target.direction_id ? { ...d, active: false } : d)),
		);
	}

	function changeSummary(text: string) {
		if (!current) {
			setSummary(text);
			return;
		}
		setDirs((list) => list.map((dir) => dir.direction_id === current.direction_id ? { ...dir, summary: text } : dir));
	}

	async function handleSave() {
		if (saving) return;
		const nextDirs = [...dirs];
		if (entry.trim()) {
			enableDirectionInList(entry, nextDirs);
		}
		// PATCH replaces the directions array. A direction-only edit must not resubmit global history.
		const patch: Parameters<typeof onSave>[0] = {};
		if (summary.trim() !== initialSummary) patch.profile_summary = joinProfileSummary(summary, rawRecordLines);
		if (!areDirectionsEqual(nextDirs, baselineDirections)) {
			const now = new Date().toISOString();
			const baseline = new Map(baselineDirections.map((dir) => [dir.direction_id, dir]));
			patch.directions = nextDirs.map((dir) => {
				const old = baseline.get(dir.direction_id);
				const text = dir.summary?.trim() || undefined;
				const changed = text !== old?.summary?.trim() || old?.active !== dir.active;
				return changed ? { ...dir, summary: text, updated_at: now } : dir;
			});
		}
		if (!patch.directions && patch.profile_summary === undefined) {
			onClose();
			return;
		}
		setSaving(true);
		setError(null);
		try {
			await onSave(patch);
			onClose();
		} catch (err) {
			setConfirmDiscard(false);
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	function handleRequestClose() {
		if (saving) return;
		if (isDirty) {
			setConfirmDiscard(true);
			return;
		}
		onClose();
	}

	return (
		<>
			<Dialog
				label={t("profile.bioEditor.dialogTitle")}
				onClose={handleRequestClose}
				className="m-auto flex max-h-[min(88vh,720px)] w-[min(600px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			>
				<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2.5 pt-5">
					<div>
						<h3 className="text-lg font-semibold text-[var(--inno-text)]">
							{t("profile.bioEditor.dialogTitle")}
						</h3>
						<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
							{t("profile.bioEditor.dialogSubtitle")}
						</p>
					</div>
					<IconButton
						aria-label={t("common.close")}
						title={t("common.close")}
						size="xs"
						shape="pill"
						onClick={handleRequestClose}
					>
						<X size={16} />
					</IconButton>
				</div>

				<div
					ref={scrollBodyRef}
					className="inno-stable-scroll inno-scroll-edge-fade min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-3 [--inno-scroll-fade-top-size:20px]"
				>
					<section className="space-y-3">
						<div className="flex items-center justify-between gap-2">
							<h4 className="flex items-center gap-2 text-inno-caption font-medium text-inno-text-muted">
								{t("profile.directions.title")}
								<span className="text-xs text-inno-text-subtle">{activeDirections.length}</span>
							</h4>
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								aria-expanded={managing}
								disabled={saving}
								onClick={() => {
									if (managing && entry.trim()) handleAddDirection(entry);
									else setManaging(!managing);
								}}
							>
								{managing ? <Check size={14} /> : <SlidersHorizontal size={14} />}
								{t(managing ? "profile.bioEditor.doneManaging" : "profile.directions.manage")}
							</Button>
						</div>

						<div role="group" aria-label={t("profile.bioEditor.scope")} className="flex flex-wrap gap-2">
							{[undefined, ...activeDirections].map((dir) => {
								const id = dir?.direction_id ?? "";
								const selected = id === scopeId;
								const name = dir?.name ?? t("profile.bioEditor.global");
								return (
									<div
										key={id}
										className={`flex max-w-full items-center rounded-xl ${selected ? "bg-inno-accent-soft" : "bg-inno-surface-muted"}`}
									>
										<Button
											variant="ghost"
											size="sm"
											aria-pressed={selected}
											disabled={saving}
											title={name}
											onClick={() => setScopeId(id)}
											className={`min-w-0 gap-1.5 rounded-xl px-2.5 text-inno-caption font-medium ${selected
												? "text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
												: "text-inno-text-muted enabled:hover:bg-inno-surface-raised"}`}
										>
											{dir ? (
												<img src={getLearnerTheme(dir.theme_id).bannerSrc} alt="" className="-ml-1 h-6 w-8 shrink-0 object-contain" />
											) : <GraduationCap size={16} aria-hidden="true" />}
											<span className="truncate">{name}</span>
										</Button>
										{managing && dir && (
											<IconButton
												size="xs"
												shape="pill"
												disabled={saving}
												aria-label={`${t("common.remove")} ${name}`}
												title={t("profile.directions.removeHint")}
												onClick={() => handleRemoveDirection(dir)}
												className="mr-0.5 text-inno-text-subtle enabled:hover:text-inno-danger"
											>
												<X size={13} />
											</IconButton>
										)}
									</div>
								);
							})}
							{!managing && (
								<Button size="sm" variant="ghost" disabled={saving} onClick={() => setManaging(true)}
									className="rounded-xl border border-dashed border-inno-border px-2.5 text-xs">
									<Plus size={14} aria-hidden="true" />
									{t("profile.directions.addFirst")}
								</Button>
							)}
						</div>
						{managing && (
							<div className="space-y-3">
								<p className="text-xs text-inno-text-subtle">
									{t(activeDirections.length ? "profile.directions.removePreserveNote" : "profile.directions.emptyHint")}
								</p>

								<div className="flex items-center gap-2 rounded-xl bg-[var(--inno-surface-muted)]/60 px-3 py-1 transition-colors focus-within:bg-[var(--inno-surface-muted)]">
									<Plus size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
									<Input
										variant="bare"
										aria-label={t("profile.directions.customPlaceholder")}
										placeholder={t("profile.directions.customPlaceholder")}
										disabled={saving}
										value={entry}
										onChange={(e) => setEntry(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !e.nativeEvent.isComposing) {
												e.preventDefault();
												handleAddDirection(entry);
											}
										}}
										className="h-7 flex-1 text-inno-caption"
									/>
									<Button
										variant="ghost"
										size="compact"
										shape="pill"
										disabled={saving || !entry.trim()}
										onClick={() => handleAddDirection(entry)}
										className="px-2.5 text-xs font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
									>
										{t("profile.preferences.addPlaceholder")}
									</Button>
								</div>

								{candidateDirections.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{candidateDirections.map((cand) => {
											const candTheme = getLearnerTheme(cand.theme_id);
											return (
												<Button
													key={cand.name}
													disabled={saving}
													variant="ghost"
													size="xs"
													onClick={() => handleAddDirection(cand.name)}
													className="h-7 gap-1 rounded-lg bg-[var(--inno-surface-muted)]/75 pl-1.5 pr-2 text-xs text-[var(--inno-text-muted)]"
												>
													<img
														src={candTheme.bannerSrc}
														alt=""
														aria-hidden="true"
														className="h-4 w-5 shrink-0 object-contain"
													/>
													<span>{cand.name}</span>
													<Plus size={11} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
												</Button>
											);
										})}
									</div>
								) : null}
							</div>
						)}
					</section>

					{/* Scope changes drop pending AI suggestions but keep every typed draft in the parent. */}
					<SummaryField
						key={scopeId}
						direction={current}
						value={current ? current.summary ?? "" : summary}
						onChange={changeSummary}
						saving={saving}
					/>

					{error ? (
						<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{error}
						</div>
					) : null}
				</div>

				<div className="flex shrink-0 items-center justify-end gap-2 px-6 pb-5 pt-3">
					<Button
						variant="secondary"
						size="sm"
						shape="pill"
						disabled={saving}
						onClick={handleRequestClose}
					>
						{t("common.cancel")}
					</Button>
					<Button
						variant="primary"
						size="sm"
						shape="pill"
						disabled={saving}
						onClick={() => void handleSave()}
					>
						{saving ? <Spinner size={13} /> : null}
						<span>{t("profile.bioEditor.saveProfile")}</span>
					</Button>
				</div>
			</Dialog>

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
						icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-warning,var(--inno-accent))]" />}
						title={t("profile.bioEditor.discardConfirm")}
						description={t("profile.bioEditor.discardDesc")}
						actions={
							<>
								<Button
									variant="ghost"
									size="sm"
									shape="pill"
									disabled={saving}
									onClick={() => setConfirmDiscard(false)}
								>
									{t("profile.bioEditor.keepEditing")}
								</Button>
								<Button
									variant="danger"
									size="sm"
									shape="pill"
									disabled={saving}
									onClick={onClose}
								>
									{t("profile.bioEditor.discard")}
								</Button>
								<Button
									variant="primary"
									size="sm"
									shape="pill"
									disabled={saving}
									onClick={() => void handleSave()}
								>
									{saving ? <Spinner size={13} /> : null}
									<span>{t("profile.bioEditor.saveAndClose")}</span>
								</Button>
							</>
						}
					/>
				</Dialog>
			) : null}
		</>
	);
}
