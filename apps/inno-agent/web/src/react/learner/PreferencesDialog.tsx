import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Check, Globe2, Info, Plus, RotateCcw, X } from "lucide-react";
import type { LearnerPreferences, LearningDirection } from "../../types/learner.js";
import { Button, ConfirmCard, Dialog, IconButton, Input, Spinner, useScrollEdgeFade } from "../ui/index.js";
import { getLearnerTheme } from "./learner-themes.js";
import { PrefCategoryBadge } from "./PreferenceBadge.js";
import {
	arePartialPreferencesEqual,
	arePreferencesEqual,
	compactDirectionPreferences,
	formatPreferenceLabel,
	hasDirectionPreferenceOverrides,
	PREFERENCE_KEYS,
	PREFERENCE_PRESETS,
} from "./profile-utils.js";

function clonePrefs(p: LearnerPreferences): LearnerPreferences {
	return {
		explanation_style: [...p.explanation_style],
		practice_style: [...p.practice_style],
		feedback_tone: [...p.feedback_tone],
		avoid: [...p.avoid],
	};
}

function appendUnique(list: string[], value: string): string[] {
	const v = value.trim();
	if (!v || list.includes(v)) return list;
	return [...list, v];
}

type DirectionOverridesMap = Record<string, Partial<LearnerPreferences>>;

function buildInitialOverridesMap(
	directions: LearningDirection[],
	globalPrefs: LearnerPreferences,
): DirectionOverridesMap {
	const map: DirectionOverridesMap = {};
	for (const dir of directions) {
		const compact = compactDirectionPreferences(dir.preferences, globalPrefs);
		if (compact) map[dir.direction_id] = compact;
	}
	return map;
}

/**
 * Single-layer flat editor for Global and Per-Direction learning preferences.
 *
 * Uses dimension-level inheritance:
 * - "Global (default)" configures all 4 preference dimensions.
 * - Any learning direction overrides ONLY the dimensions the user checks;
 *   unchecked dimensions automatically stay synced with Global.
 */
export function PreferencesDialog({
	preferences: initialPreferences,
	directions: initialDirections,
	initialScopeId = "",
	initialFocusKey,
	onSave,
	onClose,
}: {
	preferences: LearnerPreferences;
	directions: LearningDirection[];
	/** Empty string edits Global preferences; otherwise matches `direction_id`. */
	initialScopeId?: string;
	initialFocusKey?: keyof LearnerPreferences;
	onSave: (patch: {
		preferences: LearnerPreferences;
		directions: LearningDirection[];
	}) => Promise<void>;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const activeDirections = useMemo(
		() => initialDirections.filter((d) => d.active),
		[initialDirections],
	);

	const [baselineGlobal] = useState<LearnerPreferences>(() => clonePrefs(initialPreferences));
	const [baselineOverrides] = useState<DirectionOverridesMap>(() =>
		buildInitialOverridesMap(initialDirections, initialPreferences),
	);

	const [globalDraft, setGlobalDraft] = useState<LearnerPreferences>(() => clonePrefs(initialPreferences));
	const [dirOverrides, setDirOverrides] = useState<DirectionOverridesMap>(() =>
		buildInitialOverridesMap(initialDirections, initialPreferences),
	);
	const [scopeId, setScopeId] = useState<string>(() =>
		activeDirections.some((d) => d.direction_id === initialScopeId) ? initialScopeId : "",
	);
	const [customDrafts, setCustomDrafts] = useState<Record<keyof LearnerPreferences, string>>({
		explanation_style: "",
		practice_style: "",
		feedback_tone: "",
		avoid: "",
	});
	const [saving, setSaving] = useState(false);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const sectionRefs = useRef<Partial<Record<keyof LearnerPreferences, HTMLElement | null>>>({});
	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();

	useEffect(() => {
		if (!initialFocusKey) return;
		const node = sectionRefs.current[initialFocusKey];
		node?.scrollIntoView({ behavior: "smooth", block: "nearest" });
	}, [initialFocusKey]);

	const activeDirection = useMemo(
		() => activeDirections.find((d) => d.direction_id === scopeId) ?? null,
		[activeDirections, scopeId],
	);

	const prefLabels = useMemo(
		() => [
			t("profile.preferences.explanationStyle"),
			t("profile.preferences.practiceStyle"),
			t("profile.preferences.feedbackTone"),
			t("profile.preferences.avoid"),
		],
		[t],
	);

	const currentScopeOverrideCount = activeDirection
		? PREFERENCE_KEYS.filter((k) => (dirOverrides[activeDirection.direction_id]?.[k]?.length ?? 0) > 0).length
		: 0;

	const hasDraftInput = PREFERENCE_KEYS.some((k) => customDrafts[k].trim().length > 0);
	const isDirty = useMemo(() => {
		if (hasDraftInput) return true;
		if (!arePreferencesEqual(globalDraft, baselineGlobal)) return true;
		return initialDirections.some(
			(d) =>
				!arePartialPreferencesEqual(
					compactDirectionPreferences(dirOverrides[d.direction_id], globalDraft),
					baselineOverrides[d.direction_id] ?? null,
				),
		);
	}, [baselineGlobal, baselineOverrides, dirOverrides, globalDraft, hasDraftInput, initialDirections]);

	function getSelectedForKey(key: keyof LearnerPreferences): string[] {
		if (!activeDirection) return globalDraft[key];
		return dirOverrides[activeDirection.direction_id]?.[key] ?? [];
	}

	function setSelectedForKey(key: keyof LearnerPreferences, nextList: string[]) {
		if (!activeDirection) {
			setGlobalDraft((prev) => ({ ...prev, [key]: nextList }));
			return;
		}
		const dirId = activeDirection.direction_id;
		setDirOverrides((prev) => {
			const current = { ...(prev[dirId] ?? {}) };
			if (nextList.length === 0) {
				delete current[key];
			} else {
				current[key] = nextList;
			}
			const next = { ...prev };
			if (Object.keys(current).length === 0) {
				delete next[dirId];
			} else {
				next[dirId] = current;
			}
			return next;
		});
	}

	function toggleOption(key: keyof LearnerPreferences, value: string) {
		const current = getSelectedForKey(key);
		const exists = current.includes(value);
		const next = exists ? current.filter((v) => v !== value) : [...current, value];
		setSelectedForKey(key, next);
	}

	function commitCustom(key: keyof LearnerPreferences) {
		const trimmed = customDrafts[key].trim();
		if (!trimmed) return;
		const next = appendUnique(getSelectedForKey(key), trimmed);
		setSelectedForKey(key, next);
		setCustomDrafts((prev) => ({ ...prev, [key]: "" }));
	}

	function resetDirectionAll(dirId: string) {
		setDirOverrides((prev) => {
			const next = { ...prev };
			delete next[dirId];
			return next;
		});
		setCustomDrafts({ explanation_style: "", practice_style: "", feedback_tone: "", avoid: "" });
	}

	function switchScope(nextScopeId: string) {
		// Commit any pending typed custom tag before switching scopes so input isn't lost.
		for (const key of PREFERENCE_KEYS) {
			if (customDrafts[key].trim()) {
				commitCustom(key);
			}
		}
		setScopeId(nextScopeId);
	}

	async function handleSave() {
		if (saving) return;
		// Fold any unsubmitted custom draft inputs into the current scope before persisting.
		let finalGlobal = clonePrefs(globalDraft);
		const finalOverrides: DirectionOverridesMap = { ...dirOverrides };
		for (const key of PREFERENCE_KEYS) {
			const pending = customDrafts[key].trim();
			if (!pending) continue;
			if (!activeDirection) {
				finalGlobal = { ...finalGlobal, [key]: appendUnique(finalGlobal[key], pending) };
			} else {
				const dirId = activeDirection.direction_id;
				const prevDir = { ...(finalOverrides[dirId] ?? {}) };
				prevDir[key] = appendUnique(prevDir[key] ?? [], pending);
				finalOverrides[dirId] = prevDir;
			}
		}

		const nowIso = new Date().toISOString();
		const nextDirections: LearningDirection[] = initialDirections.map((dir) => {
			const nextPrefs = compactDirectionPreferences(finalOverrides[dir.direction_id], finalGlobal);
			const changed = !arePartialPreferencesEqual(nextPrefs, dir.preferences);
			return changed
				? { ...dir, preferences: nextPrefs, updated_at: nowIso }
				: dir;
		});

		setSaving(true);
		setError(null);
		try {
			await onSave({
				preferences: finalGlobal,
				directions: nextDirections,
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
				label={t("profile.sections.preferences")}
				onClose={handleRequestClose}
				className="m-auto flex max-h-[min(90vh,780px)] w-[min(660px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			>
				{/* Fixed Header + Persistent Scope Switcher (borderless so scroll fade blends seamlessly) */}
				<div className="shrink-0 space-y-3 px-6 pb-2.5 pt-5">
					<div className="flex items-center justify-between gap-3">
						<h3 className="text-base font-semibold text-[var(--inno-text)]">
							{t("profile.sections.preferences")}
						</h3>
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

					{/* Scope Switcher Bar (flat soft pills, zero outer borders) */}
					<div
						role="tablist"
						aria-label={t("profile.prefDialog.scopeLabel")}
						className="flex flex-wrap items-center gap-1.5"
					>
						<Button
							role="tab"
							aria-selected={scopeId === ""}
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => switchScope("")}
							className={`h-8 gap-1.5 border-0 px-3 text-xs ${
								scopeId === ""
									? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
									: "bg-[var(--inno-surface-muted)]/75 text-[var(--inno-text-muted)]"
							}`}
						>
							<Globe2 size={13} aria-hidden="true" />
							<span>{t("profile.prefDialog.globalDefault")}</span>
						</Button>

						{activeDirections.length > 0 ? (
							<span className="mx-0.5 h-3.5 w-px bg-[var(--inno-border)]" aria-hidden="true" />
						) : null}

						{activeDirections.map((dir) => {
							const selected = scopeId === dir.direction_id;
							const customized = hasDirectionPreferenceOverrides(
								dirOverrides[dir.direction_id],
								globalDraft,
							);
							const theme = getLearnerTheme(dir.theme_id);
							return (
								<Button
									key={dir.direction_id}
									role="tab"
									aria-selected={selected}
									variant="ghost"
									size="xs"
									shape="pill"
									onClick={() => switchScope(dir.direction_id)}
									className={`h-8 max-w-[180px] gap-1.5 border-0 pl-1.5 pr-2.5 text-xs ${
										selected
											? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
											: "bg-[var(--inno-surface-muted)]/75 text-[var(--inno-text-muted)]"
									}`}
								>
									<img
										src={theme.bannerSrc}
										alt=""
										aria-hidden="true"
										className="h-4 w-5 shrink-0 object-contain"
									/>
									<span className="truncate">{dir.name}</span>
									{customized ? (
										<span
											aria-label={t("profile.prefDialog.customizedBadge")}
											className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-accent)]"
										/>
									) : null}
								</Button>
							);
						})}
					</div>

					{/* Quiet Inline Scope Rule (no enclosing box) */}
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
						<span className="inline-flex min-w-0 items-center gap-1.5">
							<Info size={13} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
							<span className="leading-relaxed">
								{activeDirection
									? t("profile.prefDialog.directionRule", { name: activeDirection.name })
									: t("profile.prefDialog.globalRule")}
							</span>
						</span>
						{activeDirection && currentScopeOverrideCount > 0 ? (
							<Button
								variant="ghost"
								size="compact"
								shape="pill"
								onClick={() => resetDirectionAll(activeDirection.direction_id)}
								className="shrink-0 gap-1 px-2 text-xs text-[var(--inno-text-muted)]"
							>
								<RotateCcw size={11} aria-hidden="true" />
								<span>{t("profile.prefDialog.resetDirectionAll")}</span>
							</Button>
						) : null}
					</div>
				</div>

				{/* Flat Borderless Scrollable Sheet with Dynamic Top/Bottom Feathering */}
				<div
					ref={scrollBodyRef}
					className="inno-stable-scroll inno-scroll-edge-fade min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3 [--inno-scroll-fade-top-size:22px]"
				>
					<div className="divide-y divide-[var(--inno-border)]/55">
						{PREFERENCE_KEYS.map((key, idx) => {
							const selected = getSelectedForKey(key);
							const globalInherited = globalDraft[key];
							const isDirectionMode = Boolean(activeDirection);
							const isOverridden = isDirectionMode && selected.length > 0;
							const suggestions = Array.from(
								new Set([...selected, ...PREFERENCE_PRESETS[key]]),
							);
							const inheritedText = globalInherited
								.map((v) => formatPreferenceLabel(v, i18n.language))
								.join(" · ");

							return (
								<section
									key={key}
									ref={(el) => {
										sectionRefs.current[key] = el;
									}}
									className="space-y-3 py-5 first:pt-1 last:pb-1"
								>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="flex items-center gap-2.5">
											<PrefCategoryBadge index={idx} size="sm" />
											<h4 className="text-sm font-semibold text-[var(--inno-text)]">
												{prefLabels[idx]}
											</h4>
											{isDirectionMode ? (
												isOverridden ? (
													<span className="rounded-md bg-[var(--inno-accent-soft)] px-1.5 py-0.5 text-xs font-medium text-[var(--inno-accent)]">
														{t("profile.prefDialog.customizedBadge")}
													</span>
												) : (
													<span className="rounded-md bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-xs text-[var(--inno-text-subtle)]">
														{t("profile.prefDialog.inheritingShort")}
													</span>
												)
											) : null}
										</div>

										{isDirectionMode ? (
											isOverridden ? (
												<Button
													variant="ghost"
													size="compact"
													shape="pill"
													onClick={() => setSelectedForKey(key, [])}
													className="gap-1 px-2 text-xs text-[var(--inno-text-subtle)]"
												>
													<RotateCcw size={11} aria-hidden="true" />
													<span>{t("profile.prefDialog.resetDimension")}</span>
												</Button>
											) : null
										) : selected.length > 0 ? (
											<Button
												variant="ghost"
												size="compact"
												shape="pill"
												onClick={() => setSelectedForKey(key, [])}
												className="px-2 text-xs text-[var(--inno-text-subtle)]"
											>
												{t("profile.bioEditor.clearSelection")}
											</Button>
										) : null}
									</div>

									{/* Inherited global preview so user knows what applies without switching tabs */}
									{isDirectionMode && !isOverridden ? (
										<p className="text-xs text-[var(--inno-text-subtle)]">
											{inheritedText
												? t("profile.prefDialog.inheritingValue", { value: inheritedText })
												: t("profile.prefDialog.inheritingEmpty")}
										</p>
									) : null}

									<div className="flex flex-wrap gap-2">
										{suggestions.map((val) => {
											const isSelected = selected.includes(val);
											const label = formatPreferenceLabel(val, i18n.language);
											return (
												<Button
													key={val}
													variant="ghost"
													size="xs"
													shape="pill"
													aria-pressed={isSelected}
													onClick={() => toggleOption(key, val)}
													className={`h-8 border-0 px-3 text-inno-caption ${
														isSelected
															? "bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
															: "bg-[var(--inno-surface-muted)]/75 text-[var(--inno-text-muted)]"
													}`}
												>
													{isSelected ? <Check size={12} aria-hidden="true" /> : null}
													<span>{label}</span>
												</Button>
											);
										})}
									</div>

									<div className="flex items-center gap-2 rounded-xl bg-[var(--inno-surface-muted)]/60 px-3 py-1 transition-colors focus-within:bg-[var(--inno-surface-muted)]">
										<Plus size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
										<Input
											variant="bare"
											aria-label={t("profile.bioEditor.customPrefLabel", { category: prefLabels[idx] })}
											placeholder={t("profile.bioEditor.customPrefPlaceholder")}
											value={customDrafts[key]}
											onChange={(e) =>
												setCustomDrafts((prev) => ({ ...prev, [key]: e.target.value }))
											}
											onKeyDown={(e) => {
												if (e.key === "Enter" && !e.nativeEvent.isComposing) {
													e.preventDefault();
													commitCustom(key);
												}
											}}
											className="h-7 flex-1 text-inno-caption"
										/>
										<Button
											variant="ghost"
											size="compact"
											shape="pill"
											disabled={!customDrafts[key].trim()}
											onClick={() => commitCustom(key)}
											className="px-2.5 text-xs font-medium text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
										>
											{t("profile.preferences.addPlaceholder")}
										</Button>
									</div>
								</section>
							);
						})}
					</div>

					{error ? (
						<div className="mt-3 rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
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
						<span>{t("profile.prefDialog.savePreferences")}</span>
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
