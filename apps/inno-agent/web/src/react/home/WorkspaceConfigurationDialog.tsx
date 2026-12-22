import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronDown, Folder, FolderOpen, FolderPlus, Lock, Plus, RotateCcw, Search, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { ApiError } from "../../api/client.js";
import {
	generateWorkspaceDraft,
	getWorkspaceLocation,
	type WorkspaceLocationInfo,
	type WorkspaceMeta,
} from "../../api/workspaces.js";
import { listSkillLibrary, listSkills } from "../../api/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillInfo } from "../../types/skills.js";
import { skillsStore } from "../../stores/skills-store.js";
import { workspacesStore } from "../../stores/workspaces-store.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import { WorkingLogo } from "../ui/index.js";
import { Button, Checkbox, Dialog, IconButton, Input, pushNotice, SegmentedControl, Spinner, Textarea, Tooltip, useScrollEdgeFade } from "../ui/index.js";

type Page = "describe" | "manual" | "loading" | "review";
type SkillFilter = "all" | "recommended" | "ready" | "library";
type LocationMode = "managed" | "external";
type PendingLocationChange =
	| { kind: "external"; path: string; grantToken: string }
	| { kind: "managed" };
type Skill = Pick<SkillInfo, "name" | "description" | "category"> & {
	status: "ready" | "disabled" | "library";
	importedFrom?: string;
};

const STARTER_KEYS = ["home.starterLesson", "home.starterPaper", "home.starterCoding"] as const;

function folderBaseName(dirPath: string): string {
	const cleaned = dirPath.replace(/[\\/]+$/, "");
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? "";
}

export function WorkspaceConfigurationDialog({ workspace, workspaces, onClose, onSaved }: {
	workspace?: WorkspaceMeta;
	workspaces: WorkspaceMeta[];
	onClose: () => void;
	onSaved: (workspace: WorkspaceMeta, pin: boolean) => void;
}) {
	const { t, i18n } = useTranslation();
	const language = i18n?.language ?? "zh-CN";
	const displayCopies = skillsStore.displayCopies ?? {};
	const reduceMotion = useReducedMotion();
	const [page, setPage] = useState<Page>(workspace ? "manual" : "describe");
	const [description, setDescription] = useState("");
	const [name, setName] = useState(workspace?.name ?? "");
	const [purpose, setPurpose] = useState(workspace?.purpose ?? "");
	const [skillNames, setSkillNames] = useState(workspace?.skillNames ?? []);
	const [links, setLinks] = useState(workspace?.linkedWorkspaceIds ?? []);
	const [pin, setPin] = useState(!workspace);
	const [skills, setSkills] = useState<Skill[]>([]);
	const [showSkills, setShowSkills] = useState(false);
	const [skillFilter, setSkillFilter] = useState<SkillFilter>("all");
	const [query, setQuery] = useState("");
	const [catalogState, setCatalogState] = useState<"loading" | "complete" | "partial">("loading");
	const [importing, setImporting] = useState<string>();
	const [suggestedSkills, setSuggestedSkills] = useState<string[]>([]);
	const [alternativeSkillNames, setAlternativeSkillNames] = useState<string[]>([]);
	const [showInlineAi, setShowInlineAi] = useState(false);
	const [inlineAiPrompt, setInlineAiPrompt] = useState("");
	const [inlineAiLoading, setInlineAiLoading] = useState(false);
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	const canPickFolder = Boolean(window.innoDesktop?.pickWorkspaceDirectory);
	const canOpenFolder = Boolean(window.innoDesktop?.openWorkspaceFolder);
	const isEditableLocation = !workspace || (!workspace.isTemp && !workspace.id.startsWith("channel-"));
	const [locationMode, setLocationMode] = useState<LocationMode>(workspace?.externalPath ? "external" : "managed");
	const [pickedDirectory, setPickedDirectory] = useState<{ path: string; grantToken: string } | null>(null);
	const [locationInfo, setLocationInfo] = useState<WorkspaceLocationInfo | null>(
		workspace?.externalPath
			? { id: workspace.id, absolutePath: workspace.externalPath, isExternal: true, hasFiles: false }
			: null,
	);
	const [pendingLocationChange, setPendingLocationChange] = useState<PendingLocationChange | null>(null);
	const [migrateFiles, setMigrateFiles] = useState(false);
	const [pickingFolder, setPickingFolder] = useState(false);
	const request = useRef<AbortController | null>(null);
	const submit = useRef(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();
	const describeInputRef = useRef<HTMLTextAreaElement>(null);
	const inlineAiInputRef = useRef<HTMLInputElement>(null);
	const title = workspace ? t("home.editWorkspace") : t("workspace.newWorkspace");
	const privateSkillNames = workspace?.privateSkillNames ?? [];
	const privateSkillSet = new Set(privateSkillNames);
	const availableLinks = workspaces.filter((item) => !item.isTemp && !item.id.startsWith("channel-") && item.id !== workspace?.id);
	const hasRecommendations = suggestedSkills.length > 0 || alternativeSkillNames.length > 0;
	const totalSelectedSkills = privateSkillNames.length + skillNames.filter((key) => !privateSkillSet.has(key)).length;
	const selectedPublicSkills = skillNames.filter((key) => !privateSkillSet.has(key));
	const skillDescriptionByName = new Map(skills.map((skill) => [skill.name, skill.description]));

	useEffect(() => () => request.current?.abort(), []);
	useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [page]);
	useEffect(() => {
		if (showInlineAi) inlineAiInputRef.current?.focus();
	}, [showInlineAi]);
	useEffect(() => {
		let active = true;
		void Promise.allSettled([listSkills(), listSkillLibrary()]).then(([installed, library]) => {
			if (!active) return;
			setSkills((current) => {
				const catalog = new Map<string, Skill>((library.status === "fulfilled" ? library.value : [])
					.filter((item) => !item.installed)
					.map((item) => [item.name, { ...item, status: "library" }]));
				for (const item of installed.status === "fulfilled" ? installed.value : []) {
					catalog.set(item.name, { ...item, status: item.enabled && item.loaded ? "ready" : "disabled" });
				}
				// The draft and its imports may finish before the initial catalog request.
				for (const item of current) {
					if (item.importedFrom) catalog.delete(item.importedFrom);
					if (item.status !== "library" || !catalog.has(item.name)) catalog.set(item.name, item);
				}
				return [...catalog.values()];
			});
			setCatalogState(installed.status === "fulfilled" && library.status === "fulfilled" ? "complete" : "partial");
		});
		return () => { active = false; };
	}, []);
	useEffect(() => {
		if (!workspace || !isEditableLocation || (!canPickFolder && !canOpenFolder)) return;
		let active = true;
		void getWorkspaceLocation(workspace.id).then((info) => {
			if (!active) return;
			setLocationInfo(info);
			setLocationMode(info.isExternal ? "external" : "managed");
		}).catch(() => { /* keep initial metadata fallback */ });
		return () => { active = false; };
	}, [workspace, isEditableLocation, canPickFolder, canOpenFolder]);

	const toggle = (names: string[], value: string) => names.includes(value) ? names.filter((item) => item !== value) : [...names, value];

	const showSkillBrowser = showSkills || hasRecommendations;
	const activeFilter: SkillFilter = skillFilter === "recommended" && !hasRecommendations ? "all" : skillFilter;
	const visibleSkills = skills.filter((skill) => {
		if (privateSkillSet.has(skill.name)) return false;
		if (!showSkills) {
			return suggestedSkills.includes(skill.name) || alternativeSkillNames.includes(skill.name);
		}
		if (activeFilter === "recommended" && !suggestedSkills.includes(skill.name) && !alternativeSkillNames.includes(skill.name)) return false;
		if (activeFilter === "ready" && skill.status === "library") return false;
		if (activeFilter === "library" && skill.status !== "library") return false;
		if (query.trim()) {
			const displayCopy = displayCopies[skill.name];
			const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
			const friendlyDescription = getFriendlySkillDescription(skill.name, language, displayCopy);
			return `${skill.name} ${friendlyName} ${skill.category ?? ""} ${skill.description} ${friendlyDescription}`.toLowerCase().includes(query.trim().toLowerCase());
		}
		return true;
	}).sort((a, b) => {
		const recRank = (item: Skill) => suggestedSkills.includes(item.name) ? 2 : alternativeSkillNames.includes(item.name) ? 1 : 0;
		const recDiff = recRank(b) - recRank(a);
		if (recDiff) return recDiff;
		const selectedDiff = Number(skillNames.includes(b.name)) - Number(skillNames.includes(a.name));
		if (selectedDiff) return selectedDiff;
		return a.name.localeCompare(b.name);
	});

	async function runDraftRequest(prompt: string, inline: boolean) {
		if (!prompt.trim() || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setError("");
		if (inline) setInlineAiLoading(true);
		else setPage("loading");
		try {
			const draft = await generateWorkspaceDraft(prompt.trim(), workspace?.id, controller.signal);
			if (controller.signal.aborted) return;
			const librarySkills = draft.librarySkills ?? [];
			const alternatives = draft.alternativeSkills ?? [];
			const nextSuggested = [...draft.skillNames, ...librarySkills.map((skill) => skill.name)];
			const nextAlternatives = alternatives.map((skill) => skill.name);
			setSuggestedSkills(nextSuggested);
			setAlternativeSkillNames(nextAlternatives);
			setSkills((current) => [
				...current,
				...[...librarySkills, ...alternatives].filter((skill) => !current.some((item) => item.name === skill.name))
					.map<Skill>((skill) => ({ ...skill, status: skill.installed ? "ready" : "library" })),
			]);
			if (nextSuggested.length > 0 || nextAlternatives.length > 0) {
				setSkillFilter("recommended");
			}
			if (!workspace) {
				setName(draft.name);
				setPurpose(draft.purpose);
				setSkillNames(draft.skillNames);
				setLinks(draft.linkedWorkspaceIds);
				setPage("review");
			} else {
				setShowInlineAi(false);
				setShowSkills(true);
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				const reason = err instanceof ApiError && typeof err.data?.reason === "string" ? err.data.reason : "";
				setError(reason ? `${t("home.generateError")} (${reason})` : t("home.generateError"));
				if (!inline) setPage("describe");
			}
		} finally {
			if (request.current === controller) request.current = null;
			if (inline) setInlineAiLoading(false);
		}
	}

	async function pickFolderForCreate() {
		if (!window.innoDesktop?.pickWorkspaceDirectory || busy) return;
		setPickingFolder(true);
		setError("");
		try {
			const picked = await window.innoDesktop.pickWorkspaceDirectory({
				...(pickedDirectory ? { defaultPath: pickedDirectory.path } : {}),
			});
			if (picked.canceled) return;
			if ("error" in picked) {
				setError(picked.error);
				return;
			}
			setLocationMode("external");
			setPickedDirectory({ path: picked.path, grantToken: picked.grantToken });
			if (!name.trim()) {
				const inferred = folderBaseName(picked.path);
				if (inferred) setName(inferred);
			}
			if (page === "describe") setPage("manual");
		} catch {
			setError(t("workspace.locationPickError"));
		} finally {
			setPickingFolder(false);
		}
	}

	async function pickFolderForEdit() {
		if (!workspace || !window.innoDesktop?.pickWorkspaceDirectory || busy) return;
		setPickingFolder(true);
		setError("");
		try {
			const picked = await window.innoDesktop.pickWorkspaceDirectory({
				...(locationInfo?.absolutePath ? { defaultPath: locationInfo.absolutePath } : {}),
			});
			if (picked.canceled) return;
			if ("error" in picked) {
				setError(picked.error);
				return;
			}
			setPendingLocationChange({ kind: "external", path: picked.path, grantToken: picked.grantToken });
			setMigrateFiles(false);
		} catch {
			setError(t("workspace.locationPickError"));
		} finally {
			setPickingFolder(false);
		}
	}

	async function save() {
		if (!name.trim() || submit.current || importing || inlineAiLoading || pickingFolder) return;
		if (!workspace && locationMode === "external" && !pickedDirectory) {
			setError(t("workspace.locationRequiredError"));
			return;
		}
		submit.current = true;
		setSaving(true);
		setError("");
		try {
			const validLinks = new Set(availableLinks.map((item) => item.id));
			const input = { name: name.trim(), purpose, skillNames, linkedWorkspaceIds: links.filter((id) => validLinks.has(id)) };
			if (workspace) {
				if (pendingLocationChange) {
					const locationResult = pendingLocationChange.kind === "managed"
						? await workspacesStore.updateLocation(workspace.id, { externalPath: null })
						: await workspacesStore.updateLocation(workspace.id, {
							externalPath: pendingLocationChange.path,
							grantToken: pendingLocationChange.grantToken,
							migrateFiles: Boolean(!locationInfo?.isExternal && locationInfo?.hasFiles && migrateFiles),
						});
					setLocationInfo({
						id: workspace.id,
						absolutePath: locationResult.workspace.externalPath ?? locationResult.workspace.relPath,
						isExternal: Boolean(locationResult.workspace.externalPath),
						hasFiles: Boolean(locationInfo?.hasFiles || locationResult.migration?.copied),
					});
					setLocationMode(locationResult.workspace.externalPath ? "external" : "managed");
					setPendingLocationChange(null);
					setMigrateFiles(false);
					const migration = locationResult.migration;
					if (migration && migration.copied > 0) {
						pushNotice({
							tone: migration.skippedConflicts.length > 0 ? "warning" : "success",
							title: migration.skippedConflicts.length > 0
								? t("workspace.locationMigratedWithConflictsNotice", { copied: migration.copied, skipped: migration.skippedConflicts.length })
								: t("workspace.locationMigratedNotice", { copied: migration.copied }),
						});
					} else {
						pushNotice({ tone: "success", title: t("workspace.locationUpdatedNotice") });
					}
				}
				const saved = await workspacesStore.update(workspace.id, input);
				onSaved(saved, pin);
			} else {
				const saved = await workspacesStore.create({
					...input,
					...(locationMode === "external" && pickedDirectory
						? { externalPath: pickedDirectory.path, grantToken: pickedDirectory.grantToken }
						: {}),
				});
				onSaved(saved, pin);
			}
		} catch (err) {
			setError(err instanceof ApiError ? err.message : t("home.saveError"));
		} finally {
			submit.current = false;
			setSaving(false);
		}
	}

	async function importSkill(skill: Skill) {
		if (importing) return;
		setImporting(skill.name);
		setError("");
		try {
			const installed = await skillsStore.importFromLibrary(skill.name);
			if (!installed?.enabled) throw new Error("Imported skill unavailable");
			setSkills((previous) => [
				...previous.filter((item) => item.name !== skill.name && item.name !== installed.name),
				{ ...installed, status: "ready", importedFrom: skill.name },
			]);
			setSuggestedSkills((previous) => previous.map((item) => item === skill.name ? installed.name : item));
			setAlternativeSkillNames((previous) => previous.map((item) => item === skill.name ? installed.name : item));
			setSkillNames((previous) => [...new Set([...previous, installed.name])]);
		} catch {
			setError(t("home.importError"));
		} finally {
			setImporting(undefined);
		}
	}

	function stopGeneration() {
		request.current?.abort();
		request.current = null;
		setInlineAiLoading(false);
		if (!workspace) setPage("describe");
	}

	function applyStarter(prompt: string) {
		setDescription(prompt);
		setError("");
		requestAnimationFrame(() => {
			const textarea = describeInputRef.current;
			if (!textarea) return;
			textarea.focus();
			textarea.setSelectionRange(prompt.length, prompt.length);
		});
	}

	const editingForm = page === "manual" || page === "review";
	const busy = saving || Boolean(importing) || inlineAiLoading || pickingFolder;
	const activeLocationIsExternal = pendingLocationChange
		? pendingLocationChange.kind === "external"
		: Boolean(locationInfo?.isExternal || workspace?.externalPath || (!workspace && locationMode === "external"));
	const displayedEditPath = pendingLocationChange?.kind === "external"
		? pendingLocationChange.path
		: pendingLocationChange?.kind === "managed"
			? t("workspace.locationModeManaged")
			: locationInfo?.absolutePath || workspace?.externalPath || "";
	const showCopyFilesOption = Boolean(
		workspace
		&& pendingLocationChange?.kind === "external"
		&& !locationInfo?.isExternal
		&& locationInfo?.hasFiles,
	);

	return (
		<Dialog label={title} className="inno-confirm-dialog inno-home-dialog inno-ws-dialog" onClose={() => { if (!submit.current && !importing && !inlineAiLoading && !pickingFolder) onClose(); }}>
			<header className="inno-home-dialog-header inno-ws-dialog-header">
				<div className="inno-ws-dialog-title-group">
					<span className="inno-ws-dialog-icon" aria-hidden="true">
						{workspace ? <SlidersHorizontal size={16} /> : <FolderPlus size={16} />}
					</span>
					<div className="inno-ws-dialog-titles">
						<h2 ref={heading} tabIndex={-1} className="text-base font-semibold leading-tight">{title}</h2>
						<p className="inno-ws-dialog-subtitle text-xs">
							{t(workspace ? "home.editWorkspaceSubtitle" : "home.newWorkspaceSubtitle")}
						</p>
					</div>
				</div>
				{!workspace && (page === "manual" || page === "describe") ? (
					<div className="inno-ws-dialog-mode-switch">
						<SegmentedControl<Page> shape="pill" size="compact" value={page} ariaLabel={t("home.configurationMode")} onValueChange={(next) => { setError(""); setPage(next); }} items={[
							{ value: "describe", label: t("home.describe") },
							{ value: "manual", label: t("home.manual") },
						]} />
					</div>
				) : null}
				<IconButton className="inno-ws-dialog-close" shape="pill" aria-label={t("common.close")} title={t("common.close")} disabled={busy} onClick={onClose}><X size={16} /></IconButton>
			</header>
			<form className="inno-home-dialog-form" onSubmit={(event) => {
				event.preventDefault();
				if (page === "describe") void runDraftRequest(description, false);
				else if (editingForm) void save();
			}}>
				<div ref={scrollBodyRef} className="inno-ws-dialog-body inno-scroll-edge-fade">
					<motion.div key={page} initial={reduceMotion ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
						{page === "describe" ? (
							<div className="inno-ws-describe">
								<div className="inno-ws-describe-intro">
									<div className="text-sm font-medium">{t("home.describeHeading")}</div>
									<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.describeHelper")}</p>
								</div>
								<div>
									<Textarea
										ref={describeInputRef}
										aria-label={t("home.description")}
										autoFocus
										rows={5}
										maxLength={4000}
										placeholder={t("home.workspacePrompt")}
										className="resize-none rounded-xl px-3.5 py-2.5"
										value={description}
										onChange={(event) => setDescription(event.target.value)}
										onKeyDown={(event) => {
											if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && description.trim()) {
												event.preventDefault();
												void runDraftRequest(description, false);
											}
										}}
									/>
									<div className="inno-ws-describe-meta text-xs">
										<span>{t("home.describeHint")}</span>
										<span className="tabular-nums">{description.length} / 4000</span>
									</div>
								</div>
								<div className="inno-ws-starters">
									<div className="text-xs font-medium text-[var(--inno-text-subtle)]">{t("home.starterHeading")}</div>
									<div className="inno-ws-starter-list">
										{STARTER_KEYS.map((key) => {
											const text = t(key);
											return (
												<button key={key} type="button" className="inno-ws-starter-chip text-xs" onClick={() => applyStarter(text)}>
													{text}
												</button>
											);
										})}
									</div>
								</div>
								{!workspace && canPickFolder ? (
									<div className="flex items-center justify-end pt-1">
										<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => void pickFolderForCreate()}>
											<FolderOpen size={14} />{t("workspace.locationPickShortcut")}
										</Button>
									</div>
								) : null}
							</div>
						) : null}

						{page === "loading" ? (
							<div className="inno-home-loading" role="status">
								<WorkingLogo className="inno-ws-loading-logo" />
								<div className="text-sm font-medium text-[var(--inno-text)]">{t("home.generating")}</div>
								<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.generatingDetail")}</p>
							</div>
						) : null}

						{editingForm ? (
							<div className="inno-ws-form-sections">
								{page === "review" ? (
									<div className="inno-ws-review-banner text-xs" role="status">
										<Sparkles size={14} className="inno-ws-review-banner-icon" aria-hidden="true" />
										<div>
											<span className="font-medium">{t("home.reviewBannerTitle")}</span>
											<span className="text-[var(--inno-text-muted)]"> — {t("home.reviewBannerBody")}</span>
										</div>
									</div>
								) : null}

								<section className="inno-ws-section">
									<label className="inno-ws-field">
										<span className="text-sm font-medium">
											{t("home.name")}<span className="inno-ws-required" aria-hidden="true">*</span>
										</span>
										<Input className="h-10 rounded-xl px-3.5" value={name} maxLength={120} placeholder={t("home.namePlaceholder")} onChange={(event) => setName(event.target.value)} required />
									</label>

									<label className="inno-ws-field">
										<span className="inno-ws-field-header">
											<span className="text-sm font-medium">{t("home.purpose")}</span>
											<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.optional")} · {t("home.purposeHint")}</span>
										</span>
										<Textarea className="resize-none rounded-xl px-3.5 py-2.5" rows={2} maxLength={2000} placeholder={t("home.purposePlaceholder")} value={purpose} onChange={(event) => setPurpose(event.target.value)} />
									</label>
								</section>

								{isEditableLocation && (canPickFolder || (workspace && locationInfo)) ? (
									<section className="inno-ws-section">
										<div className="inno-ws-section-header">
											<div className="inno-ws-section-title">
												<span className="text-sm font-medium">{t("workspace.locationTitle")}</span>
												<span className="inno-ws-badge text-xs">
													{t(activeLocationIsExternal ? "workspace.locationBadgeExternal" : "workspace.locationBadgeManaged")}
												</span>
												{pendingLocationChange ? (
													<span className="text-xs text-[var(--inno-text-subtle)]">{t("workspace.locationPendingHint")}</span>
												) : null}
											</div>
											{!workspace && canPickFolder ? (
												<SegmentedControl<LocationMode>
													shape="pill"
													size="compact"
													value={locationMode}
													ariaLabel={t("workspace.locationTitle")}
													onValueChange={(next) => { setError(""); setLocationMode(next); }}
													items={[
														{ value: "managed", label: t("workspace.locationModeManaged") },
														{ value: "external", label: t("workspace.locationModeExternal") },
													]}
												/>
											) : null}
										</div>

										{!workspace ? (
											locationMode === "external" ? (
												<div className="flex flex-col gap-2">
													<p className="text-xs text-[var(--inno-text-subtle)]">{t("workspace.locationExternalHint")}</p>
													<div className="flex items-center gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2">
														<FolderOpen size={14} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
														<span className="min-w-0 flex-1 truncate text-xs text-[var(--inno-text)]" title={pickedDirectory?.path || undefined}>
															{pickedDirectory?.path || t("workspace.locationUnselected")}
														</span>
														<Button variant="secondary" size="xs" shape="pill" disabled={busy} onClick={() => void pickFolderForCreate()}>
															{t(pickedDirectory ? "workspace.changeLocation" : "workspace.chooseFolder")}
														</Button>
													</div>
												</div>
											) : (
												<p className="text-xs text-[var(--inno-text-subtle)]">{t("workspace.locationManagedHint")}</p>
											)
										) : (
											<div className="flex flex-col gap-2">
												<p className="text-xs text-[var(--inno-text-subtle)]">
													{t(activeLocationIsExternal ? "workspace.locationExternalHint" : "workspace.locationManagedHint")}
												</p>
												<div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2">
													<FolderOpen size={14} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
													<span className="min-w-0 flex-1 truncate text-xs text-[var(--inno-text)]" title={displayedEditPath || undefined}>
														{displayedEditPath}
													</span>
													<div className="flex shrink-0 items-center gap-1.5">
														{canOpenFolder && !pendingLocationChange ? (
															<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => { void window.innoDesktop?.openWorkspaceFolder?.(workspace.id); }}>
																{t("workspace.openFolder")}
															</Button>
														) : null}
														{canPickFolder ? (
															<Button variant="secondary" size="xs" shape="pill" disabled={busy} onClick={() => void pickFolderForEdit()}>
																{t("workspace.changeLocation")}
															</Button>
														) : null}
														{canPickFolder && (locationInfo?.isExternal || workspace.externalPath || pendingLocationChange?.kind === "external") && pendingLocationChange?.kind !== "managed" ? (
															<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => { setPendingLocationChange({ kind: "managed" }); setMigrateFiles(false); }}>
																{t("workspace.switchToManaged")}
															</Button>
														) : null}
														{pendingLocationChange ? (
															<IconButton size="compact" shape="pill" aria-label={t("workspace.locationUndoChange")} title={t("workspace.locationUndoChange")} disabled={busy} onClick={() => { setPendingLocationChange(null); setMigrateFiles(false); }}>
																<RotateCcw size={13} />
															</IconButton>
														) : null}
													</div>
												</div>
												{showCopyFilesOption ? (
													<label className="flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
														<Checkbox checked={migrateFiles} onChange={(event) => setMigrateFiles(event.target.checked)} />
														<span>{t("workspace.locationCopyAndSwitch")}</span>
													</label>
												) : null}
											</div>
										)}
									</section>
								) : null}

								<fieldset className="inno-ws-section">
									<div className="inno-ws-section-header">
										<div className="inno-ws-section-title">
											<legend className="text-sm font-medium">{t("home.skills")}</legend>
											<span className="inno-ws-count-pill text-xs">{t("home.selectedCount", { count: totalSelectedSkills })}</span>
										</div>
										<div className="inno-ws-section-actions">
											{workspace ? (
												<Button variant={showInlineAi ? "primary" : "ghost"} size="xs" shape="pill" aria-pressed={showInlineAi} disabled={busy} onClick={() => setShowInlineAi((prev) => !prev)}>
													<Sparkles size={13} />{t("home.aiRecommendSkills")}
												</Button>
											) : null}
											<Button variant="secondary" size="xs" shape="pill" aria-expanded={showSkills} onClick={() => {
												const next = !showSkills;
												setShowSkills(next);
												if (next && activeFilter === "recommended" && !hasRecommendations) setSkillFilter("all");
											}}>
												{t(showSkills ? "home.showSelected" : "home.browseSkills")}
												<ChevronDown size={13} style={{ transform: showSkills ? "rotate(180deg)" : undefined, transition: "transform var(--inno-dur-fast) var(--inno-ease-out)" }} />
											</Button>
										</div>
									</div>

									{workspace && showInlineAi ? (
										<div className="inno-ws-ai-inline">
											<div className="text-xs font-medium">{t("home.aiRecommendHeading")}</div>
											<div className="inno-ws-ai-inline-row">
												<Input
													ref={inlineAiInputRef}
													size="sm"
													aria-label={t("home.description")}
													placeholder={t("home.skillPrompt")}
													value={inlineAiPrompt}
													disabled={inlineAiLoading}
													onChange={(event) => setInlineAiPrompt(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Enter") {
															event.preventDefault();
															void runDraftRequest(inlineAiPrompt, true);
														}
													}}
												/>
												{inlineAiLoading ? (
													<Button variant="secondary" size="xs" shape="pill" onClick={stopGeneration}>{t("common.cancel")}</Button>
												) : (
													<Button variant="primary" size="xs" shape="pill" disabled={!inlineAiPrompt.trim()} onClick={() => void runDraftRequest(inlineAiPrompt, true)}>
														<Sparkles size={13} />{t("home.aiRecommendAction")}
													</Button>
												)}
											</div>
											{inlineAiLoading ? (
												<div className="flex items-center gap-2 text-xs text-[var(--inno-text-subtle)]" role="status">
													<WorkingLogo />
													<span>{t("home.aiRecommending")}</span>
												</div>
											) : null}
										</div>
									) : null}

									{totalSelectedSkills > 0 ? (
										<div className="inno-ws-selected-skills">
											{privateSkillNames.map((key) => (
												<span className="inno-ws-skill-tag inno-ws-skill-tag--private text-xs" key={`private:${key}`}>
													<Lock size={11} className="inno-ws-skill-tag-lock" aria-hidden="true" />
													<span className="font-medium">{key}</span>
													<span className="inno-ws-skill-tag-meta">{t("home.privateSkill")}</span>
												</span>
											))}
											{selectedPublicSkills.map((key) => {
												const desc = skillDescriptionByName.get(key);
												const tag = (
													<span className="inno-ws-skill-tag text-xs" key={`selected:${key}`}>
														<span className="font-medium">{key}</span>
														<button
															type="button"
															className="inno-ws-skill-tag-remove"
															aria-label={t("home.removeSkill", { name: key })}
															disabled={busy}
															onClick={() => setSkillNames(toggle(skillNames, key))}
														>
															<X size={12} />
														</button>
													</span>
												);
												return desc ? (
													<Tooltip key={`selected:${key}`} label={key} description={desc} side="top" tier="info" contentClassName="inno-ws-skill-tooltip">
														{tag}
													</Tooltip>
												) : tag;
											})}
										</div>
									) : (
										<div className="inno-ws-empty-skills text-xs">
											<span>{t("home.noSkillsSelected")}</span>
											{!showSkills ? (
												<Button variant="ghost" size="xs" shape="pill" onClick={() => setShowSkills(true)}>
													{t("home.selectSkillsAction")}
												</Button>
											) : null}
										</div>
									)}

									{showSkillBrowser ? (
										<div className="inno-ws-skill-browser">
											{showSkills ? (
												<div className="inno-ws-skill-browser-head">
													<div className="inno-ws-search-wrap">
														<Search size={14} className="inno-ui-input-leading-adornment" aria-hidden="true" />
														<Input
															size="sm"
															hasLeadingAdornment
															hasTrailingAdornment={Boolean(query)}
															aria-label={t("home.searchSkills")}
															placeholder={t("home.searchSkills")}
															value={query}
															onChange={(event) => setQuery(event.target.value)}
															onKeyDown={(event) => {
																if (event.key === "Enter") event.preventDefault();
															}}
														/>
														{query ? (
															<IconButton
																size="compact"
																className="inno-ws-search-clear"
																aria-label={t("home.clearSearch")}
																onClick={() => setQuery("")}
															>
																<X size={12} />
															</IconButton>
														) : null}
													</div>
													<div className="inno-ws-filter-pills">
														{([
															{ id: "all", label: t("home.skillFilterAll") },
															...(hasRecommendations ? [{ id: "recommended" as const, label: t("home.skillFilterRecommended") }] : []),
															{ id: "ready", label: t("home.skillFilterReady") },
															{ id: "library", label: t("home.skillFilterLibrary") },
														] as const).map((tab) => (
															<Button
																key={tab.id}
																size="xs"
																shape="pill"
																variant={activeFilter === tab.id ? "primary" : "secondary"}
																aria-pressed={activeFilter === tab.id}
																onClick={() => setSkillFilter(tab.id)}
															>
																{tab.label}
															</Button>
														))}
													</div>
												</div>
											) : null}

											{catalogState !== "complete" ? (
												<p className="px-3 py-2 text-xs text-[var(--inno-text-muted)] border-b border-[var(--inno-border)]" role="status">
													{t(catalogState === "loading" ? "home.loadingSkills" : "home.partialSkills")}
												</p>
											) : null}

											<div className="inno-ws-skill-list">
												{visibleSkills.length === 0 ? (
													<div className="inno-ws-skill-empty text-xs">{t("home.noMatchingSkills")}</div>
												) : visibleSkills.map((skill) => {
													const badge = suggestedSkills.includes(skill.name) ? t("home.recommended")
														: alternativeSkillNames.includes(skill.name) ? t("home.alternativeSkill") : null;
													const isRecommended = suggestedSkills.includes(skill.name);
													const isChecked = skillNames.includes(skill.name);
													const isDisabled = skill.status === "disabled" && !isChecked;

													const displayCopy = displayCopies[skill.name];
													const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
													const friendlyDescription = getFriendlySkillDescription(skill.name, language, displayCopy) || skill.description;

													const rowMain = (
														<div className="inno-ws-skill-row-main">
															<div className="inno-ws-skill-row-top">
																<span className="inno-ws-skill-name text-sm" title={skill.name}>{friendlyName}</span>
																{skill.category ? <span className="inno-ws-badge text-xs">{skill.category}</span> : null}
																{skill.status !== "library" && badge ? (
																	<span className={`inno-ws-badge text-xs${isRecommended ? " inno-ws-badge--accent" : ""}`}>{badge}</span>
																) : null}
																{skill.status === "disabled" ? <span className="inno-ws-badge text-xs">{t("common.disabled")}</span> : null}
															</div>
															{friendlyDescription ? <p className="inno-ws-skill-desc text-xs">{friendlyDescription}</p> : null}
														</div>
													);
													const rowMainWithTooltip = friendlyDescription ? (
														<Tooltip label={friendlyName === skill.name ? skill.name : `${friendlyName} (${skill.name})`} description={friendlyDescription} side="top" align="start" tier="info" contentClassName="inno-ws-skill-tooltip">
															{rowMain}
														</Tooltip>
													) : rowMain;

													if (skill.status === "library") {
														return (
															<div className="inno-ws-skill-row" key={skill.name}>
																<SkillBadge name={skill.name} category={skill.category} size="sm" />
																{rowMainWithTooltip}
																{badge ? <span className={`inno-ws-badge text-xs${isRecommended ? " inno-ws-badge--accent" : ""}`}>{badge}</span> : null}
																<Button
																	variant="secondary"
																	size="xs"
																	shape="pill"
																	className="whitespace-nowrap shrink-0"
																	disabled={Boolean(importing)}
																	aria-label={t("home.importSkill", { name: skill.name })}
																	onClick={() => void importSkill(skill)}
																>
																	{importing === skill.name ? <Spinner size={12} /> : <Plus size={13} />}
																	{t(importing === skill.name ? "home.importingAction" : "home.importAction")}
																</Button>
															</div>
														);
													}

													return (
														<label
															className={`inno-ws-skill-row inno-ws-skill-row--selectable${isDisabled ? " inno-ws-skill-row--disabled" : ""}`}
															key={skill.name}
														>
															<Checkbox
																aria-label={badge ? `${skill.name} ${badge}` : skill.name}
																checked={isChecked}
																disabled={isDisabled}
																onChange={() => setSkillNames(toggle(skillNames, skill.name))}
															/>
															{rowMainWithTooltip}
														</label>
													);
												})}
											</div>
										</div>
									) : null}
								</fieldset>

								{availableLinks.length ? (
									<fieldset className="inno-ws-section">
										<div className="inno-ws-section-header">
											<div className="inno-ws-section-title">
												<legend className="text-sm font-medium">{t("home.links")}</legend>
												{links.length > 0 ? <span className="inno-ws-count-pill text-xs">{links.length}</span> : null}
											</div>
											<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.optional")} · {t("home.linksHint")}</span>
										</div>
										<div className="inno-ws-link-grid">
											{availableLinks.map((item) => {
												const count = (item.skillNames?.length ?? 0) + (item.privateSkillNames?.length ?? 0);
												return (
													<label className="inno-ws-link-card" key={item.id}>
														<span className="inno-ws-link-icon" aria-hidden="true"><Folder size={14} /></span>
														<span className="inno-ws-link-info">
															<span className="inno-ws-link-name text-sm">{item.name}</span>
															{count > 0 ? <span className="inno-ws-link-meta text-xs">{t("home.skillCount", { count })}</span> : null}
														</span>
														<Checkbox checked={links.includes(item.id)} onChange={() => setLinks(toggle(links, item.id))} />
													</label>
												);
											})}
										</div>
									</fieldset>
								) : null}
							</div>
						) : null}
					</motion.div>
					{error ? <p role="alert" className="text-sm text-[var(--inno-danger)]">{error}</p> : null}
				</div>

				<footer className="inno-home-dialog-footer inno-ws-dialog-footer">
					<div className="inno-ws-dialog-footer-left">
						{page === "review" ? (
							<Button variant="ghost" size="sm" shape="pill" disabled={busy} onClick={() => setPage("describe")}>
								<ArrowLeft size={14} />{t("home.reviseDescription")}
							</Button>
						) : null}
						{!workspace && editingForm ? (
							<label className="inno-ws-pin-label text-sm">
								<Checkbox checked={pin} onChange={(event) => setPin(event.target.checked)} />
								<span>{t("home.pin")}</span>
							</label>
						) : null}
						{!workspace && page === "describe" ? (
							<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.describeShortcut")}</span>
						) : null}
					</div>
					<div className="inno-ws-dialog-footer-right">
						{page === "loading" ? (
							<Button shape="pill" onClick={stopGeneration}>{t("common.cancel")}</Button>
						) : (
							<>
								<Button shape="pill" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
								<Button type="submit" variant="primary" shape="pill" disabled={page === "describe" ? !description.trim() : !name.trim() || busy}>
									{page === "describe" ? <><Sparkles size={15} />{t("home.generate")}</> : workspace ? t("common.save") : title}
								</Button>
							</>
						)}
					</div>
				</footer>
			</form>
		</Dialog>
	);
}
