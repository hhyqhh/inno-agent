import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Plus, RotateCcw, Sparkles, X } from "lucide-react";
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

/**
 * Single-layer editor for learner narrative summary and active learning directions.
 * Opens directly into editable controls with zero nested sub-pages.
 */
export function BioEditorDialog({
	bio,
	rawRecordLines,
	directions: initialDirections,
	onSave,
	onClose,
}: {
	bio: string;
	rawRecordLines: string[];
	directions: LearningDirection[];
	onSave: (patch: {
		profile_summary: string;
		directions: LearningDirection[];
	}) => Promise<void>;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const initialSummary = useMemo(() => bio.trim(), [bio]);
	const [baselineDirections] = useState<LearningDirection[]>(() => cloneDirections(initialDirections));
	const [summary, setSummary] = useState(initialSummary);
	const [dirs, setDirs] = useState<LearningDirection[]>(() => cloneDirections(initialDirections));
	const [entry, setEntry] = useState("");
	const [undoSummary, setUndoSummary] = useState<string | null>(null);
	const [generating, setGenerating] = useState(false);
	const [saving, setSaving] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();
	const summaryRef = useRef<HTMLTextAreaElement>(null);

	useLayoutEffect(() => {
		const el = summaryRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(Math.max(el.scrollHeight, 96), 168)}px`;
	}, [summary]);

	const activeDirections = useMemo(() => dirs.filter((d) => d.active), [dirs]);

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
		const merged = [...inactiveDirs, ...themeCandidates];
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
			list[existingIdx] = { ...list[existingIdx], active: true, updated_at: nowIso };
			return;
		}
		list.push({
			direction_id: `dir_${Date.now().toString(36)}_${list.length}`,
			name: trimmed,
			theme_id: matchThemeId(trimmed),
			active: true,
			updated_at: nowIso,
		});
	}

	function handleAddDirection(name: string) {
		if (!name.trim()) return;
		const next = [...dirs];
		enableDirectionInList(name, next);
		setDirs(next);
		setEntry("");
	}

	function handleRemoveDirection(target: LearningDirection) {
		setDirs(
			dirs.map((d) => (d.direction_id === target.direction_id ? { ...d, active: false } : d)),
		);
	}

	async function handleGenerateSummary() {
		if (undoSummary !== null) {
			setSummary(undoSummary);
			setUndoSummary(null);
			return;
		}
		if (generating || saving) return;
		setGenerating(true);
		setError(null);
		try {
			const generated = await generateLearnerSummary();
			if (generated) {
				setUndoSummary(summary);
				setSummary(generated.trim().slice(0, BIO_MAX_LENGTH));
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setGenerating(false);
		}
	}

	async function handleSave() {
		if (saving) return;
		const nextDirs = [...dirs];
		if (entry.trim()) {
			enableDirectionInList(entry, nextDirs);
		}
		setSaving(true);
		setError(null);
		try {
			await onSave({
				profile_summary: joinProfileSummary(summary, rawRecordLines),
				directions: nextDirs,
			});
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
				className="m-auto flex max-h-[min(88vh,720px)] w-[min(560px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			>
				<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2.5 pt-5">
					<div>
						<h3 className="text-base font-semibold text-[var(--inno-text)]">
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
					{/* Unified Learning Summary (single field, 160-char cap) */}
					<section className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<label
								htmlFor="learner-bio-summary"
								className="text-inno-caption font-medium text-[var(--inno-text)]"
							>
								{t("profile.bioEditor.summaryLabel")}
							</label>
							<Button
								variant="ghost"
								size="compact"
								shape="pill"
								disabled={generating || saving}
								onClick={() => void handleGenerateSummary()}
								className="h-7 gap-1.5 px-2.5 text-xs font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
							>
								{generating ? (
									<Spinner size={12} />
								) : undoSummary === null ? (
									<Sparkles size={12} aria-hidden="true" />
								) : (
									<RotateCcw size={12} aria-hidden="true" />
								)}
								<span>
									{generating
										? t("profile.summary.generating")
										: undoSummary === null
											? t("profile.bioEditor.generateSummary")
											: t("profile.bioEditor.restoreOriginal")}
								</span>
							</Button>
						</div>
						<Textarea
							id="learner-bio-summary"
							ref={summaryRef}
							rows={4}
							maxLength={BIO_MAX_LENGTH}
							placeholder={t("profile.bioEditor.summaryPlaceholder")}
							value={summary}
							onChange={(e) => setSummary(e.target.value)}
							className="inno-stable-scroll max-h-[168px] min-h-[96px] resize-none overflow-y-auto"
						/>
						<div className="flex items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
							<span>{t("profile.bioEditor.summaryHint")}</span>
							<span
								className={`shrink-0 tabular-nums ${
									summary.length > BIO_MAX_LENGTH
										? "font-medium text-[var(--inno-warning)]"
										: summary.length >= BIO_MAX_LENGTH - 15
											? "text-[var(--inno-text-muted)]"
											: ""
								}`}
							>
								{summary.length} / {BIO_MAX_LENGTH}
							</span>
						</div>
					</section>

					{/* Active Learning Directions (always inline, zero sub-page toggle) */}
					<section className="space-y-3">
						<div className="flex items-baseline justify-between gap-2">
							<div className="flex items-baseline gap-1.5">
								<h4 className="text-sm font-semibold text-[var(--inno-text)]">
									{t("profile.directions.title")}
								</h4>
								<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
									{activeDirections.length}
								</span>
							</div>
							<span className="text-xs text-[var(--inno-text-subtle)]">
								{t("profile.directions.removePreserveNote")}
							</span>
						</div>

						{activeDirections.length > 0 ? (
							<div className="flex flex-wrap gap-2">
								{activeDirections.map((dir) => {
									const dirTheme = getLearnerTheme(dir.theme_id);
									return (
										<span
											key={dir.direction_id}
											className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-xl bg-[var(--inno-surface-muted)]/75 pl-1.5 pr-1 text-inno-caption text-[var(--inno-text)]"
										>
											<img
												src={dirTheme.bannerSrc}
												alt=""
												aria-hidden="true"
												className="h-5 w-7 shrink-0 object-contain"
											/>
											<span className="truncate">{dir.name}</span>
											<IconButton
												size="xs"
												shape="pill"
												aria-label={`${t("common.remove")} ${dir.name}`}
												title={t("profile.directions.removeHint")}
												onClick={() => handleRemoveDirection(dir)}
												className="h-6 w-6 text-[var(--inno-text-subtle)]"
											>
												<X size={12} />
											</IconButton>
										</span>
									);
								})}
							</div>
						) : (
							<p className="text-xs text-[var(--inno-text-subtle)]">
								{t("profile.directions.emptyHint")}
							</p>
						)}

						<div className="flex items-center gap-2 rounded-xl bg-[var(--inno-surface-muted)]/60 px-3 py-1 transition-colors focus-within:bg-[var(--inno-surface-muted)]">
							<Plus size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<Input
								variant="bare"
								aria-label={t("profile.directions.customPlaceholder")}
								placeholder={t("profile.directions.customPlaceholder")}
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
								disabled={!entry.trim()}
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
					</section>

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
