import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, ChevronRight, Folder, FolderOpen, Link2, Lock, Plus, RotateCcw, Search, SlidersHorizontal, Sparkles, Wand2, X } from "lucide-react";
import { ApiError } from "../../api/client.js";
import {
	generateWorkspaceDraft,
	getWorkspaceLocation,
	type WorkspaceLocationInfo,
	type WorkspaceMeta,
	type WorkspaceSkillScope,
} from "../../api/workspaces.js";
import { resolveEffectiveWorkspaceSkillScope } from "../../utils/workspace-skills.js";
import { getSkillContent, getSkillLibraryContent, listSkillLibrary, listSkills } from "../../api/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillDisplayCopies, SkillInfo } from "../../types/skills.js";
import { stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import { skillsStore } from "../../stores/skills-store.js";
import { workspaceStore } from "../../stores/workspace-store.js";
import { workspacesStore } from "../../stores/workspaces-store.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import {
	Button,
	Checkbox,
	Dialog,
	IconButton,
	Input,
	pushNotice,
	SegmentedControl,
	Spinner,
	Textarea,
	useScrollEdgeFade,
	WorkingLogo,
} from "../ui/index.js";

type NavSection = "ai" | "general" | "skills" | "links";
type SkillFilter = "all" | "selected" | "recommended" | "ready" | "library";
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
	const [displayCopies, setDisplayCopies] = useState<SkillDisplayCopies>(() => skillsStore.displayCopies ?? {});

	// Create mode starts on AI one-line description by default; edit mode opens directly on General.
	const [section, setSection] = useState<NavSection>(workspace ? "general" : "ai");
	const [isGenerating, setIsGenerating] = useState(false);
	const [generatedReview, setGeneratedReview] = useState(false);

	const [description, setDescription] = useState("");
	const [name, setName] = useState(workspace?.name ?? "");
	const [purpose, setPurpose] = useState(workspace?.purpose ?? "");
	const [skillNames, setSkillNames] = useState(workspace?.skillNames ?? []);
	const [skillScope, setSkillScope] = useState<WorkspaceSkillScope>(
		workspace ? resolveEffectiveWorkspaceSkillScope(workspace) : "all",
	);
	const [links, setLinks] = useState(workspace?.linkedWorkspaceIds ?? []);
	const [pin, setPin] = useState(!workspace);

	const [skills, setSkills] = useState<Skill[]>([]);
	const [skillFilter, setSkillFilter] = useState<SkillFilter>("all");
	const [query, setQuery] = useState("");
	const [catalogState, setCatalogState] = useState<"loading" | "complete" | "partial">("loading");
	const [importing, setImporting] = useState<string>();
	const [suggestedSkills, setSuggestedSkills] = useState<string[]>([]);
	const [alternativeSkillNames, setAlternativeSkillNames] = useState<string[]>([]);
	const [showInlineAi, setShowInlineAi] = useState(false);
	const [inlineAiPrompt, setInlineAiPrompt] = useState("");
	const [inlineAiLoading, setInlineAiLoading] = useState(false);
	const [detailSkillName, setDetailSkillName] = useState<string | null>(null);
	const [detailBody, setDetailBody] = useState<{ status: "loading" | "ready" | "error"; content: string }>({ status: "loading", content: "" });

	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);

	const canPickFolder = Boolean(window.innoDesktop?.pickWorkspaceDirectory);
	const canOpenFolder = Boolean(window.innoDesktop?.openWorkspaceFolder);
	const [locationMode, setLocationMode] = useState<LocationMode>(workspace?.externalPath ? "external" : "managed");
	const [pickedDirectory, setPickedDirectory] = useState<{ path: string; grantToken: string } | null>(null);
	const [locationInfo, setLocationInfo] = useState<WorkspaceLocationInfo | null>(
		workspace?.externalPath
			? { id: workspace.id, absolutePath: workspace.externalPath, isExternal: true, hasFiles: false }
			: null,
	);
	const [pendingLocationChange, setPendingLocationChange] = useState<PendingLocationChange | null>(null);
	const [changingLocation, setChangingLocation] = useState(false);
	const [pickingFolder, setPickingFolder] = useState(false);

	const request = useRef<AbortController | null>(null);
	const submit = useRef(false);
	const heading = useRef<HTMLHeadingElement>(null);
	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();
	const describeInputRef = useRef<HTMLTextAreaElement>(null);
	const nameInputRef = useRef<HTMLInputElement>(null);
	const inlineAiInputRef = useRef<HTMLInputElement>(null);

	const title = workspace ? t("home.editWorkspace") : t("workspace.newWorkspace");
	const privateSkillNames = workspace?.privateSkillNames ?? [];
	const privateSkillSet = new Set(privateSkillNames);
	const availableLinks = workspaces.filter((item) => !item.isTemp && !item.id.startsWith("channel-") && item.id !== workspace?.id);
	const hasRecommendations = suggestedSkills.length > 0 || alternativeSkillNames.length > 0;
	const selectedPublicSkills = skillNames.filter((key) => !privateSkillSet.has(key));
	const totalSelectedSkills = privateSkillNames.length + selectedPublicSkills.length;

	useEffect(() => {
		const syncCopies = () => setDisplayCopies({ ...(skillsStore.displayCopies ?? {}) });
		syncCopies();
		const unsubscribe = typeof skillsStore.on === "function" ? skillsStore.on("change", syncCopies) : undefined;
		if (typeof skillsStore.load === "function" && Object.keys(skillsStore.displayCopies ?? {}).length === 0) {
			void skillsStore.load();
		}
		return () => { unsubscribe?.(); };
	}, []);

	const detailSkill = detailSkillName ? skills.find((item) => item.name === detailSkillName) ?? null : null;
	const detailSkillStatusRef = useRef(detailSkill?.status);
	detailSkillStatusRef.current = detailSkill?.status;

	useEffect(() => {
		if (!detailSkillName) return;
		let active = true;
		setDetailBody({ status: "loading", content: "" });
		const fetcher = detailSkillStatusRef.current === "library"
			? getSkillLibraryContent(detailSkillName)
			: getSkillContent(detailSkillName);
		void fetcher.then((res) => {
			if (!active) return;
			const stripped = stripSkillFrontmatter(res.content ?? "").trim();
			setDetailBody({ status: "ready", content: stripped });
		}).catch(() => {
			if (!active) return;
			setDetailBody({ status: "error", content: "" });
		});
		return () => { active = false; };
	}, [detailSkillName]);

	useEffect(() => () => request.current?.abort(), []);
	useEffect(() => {
		if (!workspace || (!canPickFolder && !canOpenFolder)) return;
		let active = true;
		void getWorkspaceLocation(workspace.id).then((info) => {
			if (!active) return;
			setLocationInfo(info);
			setLocationMode(info.isExternal ? "external" : "managed");
		}).catch(() => {
			// Keep fallback metadata if location query fails transiently.
		});
		return () => { active = false; };
	}, [workspace, canPickFolder, canOpenFolder]);

	useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
	useEffect(() => {
		if (isGenerating) return;
		if (section === "ai") {
			requestAnimationFrame(() => {
				const el = describeInputRef.current;
				if (!el) return;
				el.focus();
				const len = el.value.length;
				el.setSelectionRange(len, len);
			});
		} else if (section === "general" && generatedReview) {
			requestAnimationFrame(() => {
				const el = nameInputRef.current;
				if (!el) return;
				el.focus();
				const len = el.value.length;
				el.setSelectionRange(len, len);
			});
		}
	}, [section, isGenerating, generatedReview]);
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

	const toggle = (names: string[], value: string) => names.includes(value) ? names.filter((item) => item !== value) : [...names, value];

	const activeFilter: SkillFilter = skillFilter === "recommended" && !hasRecommendations ? "all" : skillFilter;
	const visibleSkills = skills.filter((skill) => {
		if (privateSkillSet.has(skill.name)) return false;
		if (activeFilter === "selected" && !skillNames.includes(skill.name)) return false;
		if (activeFilter === "recommended" && !suggestedSkills.includes(skill.name) && !alternativeSkillNames.includes(skill.name)) return false;
		if (activeFilter === "ready" && skill.status === "library") return false;
		if (activeFilter === "library" && skill.status !== "library") return false;
		if (query.trim()) {
			const displayCopy = displayCopies[skill.name];
			const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
			const friendlyDescription = getFriendlySkillDescription(skill.name, language, displayCopy);
			return `${skill.name} ${friendlyName} ${skill.category ?? ""} ${skill.description} ${friendlyDescription}`
				.toLowerCase()
				.includes(query.trim().toLowerCase());
		}
		return true;
	}).sort((a, b) => {
		// Keep item order stable when toggling checkboxes so rows never jump mid-click.
		const recRank = (item: Skill) => suggestedSkills.includes(item.name) ? 2 : alternativeSkillNames.includes(item.name) ? 1 : 0;
		const recDiff = recRank(b) - recRank(a);
		if (recDiff) return recDiff;
		return a.name.localeCompare(b.name);
	});

	async function runDraftRequest(prompt: string, inline: boolean) {
		if (!prompt.trim() || request.current) return;
		const controller = new AbortController();
		request.current = controller;
		setError("");
		if (inline) setInlineAiLoading(true);
		else setIsGenerating(true);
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
				...[...librarySkills, ...alternatives]
					.filter((skill) => !current.some((item) => item.name === skill.name))
					.map<Skill>((skill) => ({ ...skill, status: skill.installed ? "ready" : "library" })),
			]);
			if (nextSuggested.length > 0 || nextAlternatives.length > 0) {
				setSkillFilter("recommended");
			}
			if (!workspace) {
				setName(draft.name);
				setPurpose(draft.purpose);
				setSkillNames(draft.skillNames);
				setSkillScope(nextSuggested.length > 0 ? "selected" : "all");
				setLinks(draft.linkedWorkspaceIds);
				setGeneratedReview(true);
				setSection("general");
			} else {
				setShowInlineAi(false);
				setSkillScope("selected");
				setSection("skills");
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				const reason = err instanceof ApiError && typeof err.data?.reason === "string" ? err.data.reason : "";
				setError(reason ? `${t("home.generateError")} (${reason})` : t("home.generateError"));
			}
		} finally {
			if (request.current === controller) request.current = null;
			setIsGenerating(false);
			setInlineAiLoading(false);
		}
	}

	async function pickFolderForCreate() {
		if (!window.innoDesktop?.pickWorkspaceDirectory || busy || pickingFolder) return;
		setError("");
		setPickingFolder(true);
		try {
			const picked = await window.innoDesktop.pickWorkspaceDirectory({
				defaultPath: pickedDirectory?.path,
			});
			if (picked.canceled) return;
			if ("error" in picked) {
				setError(picked.error);
				return;
			}
			setPickedDirectory({ path: picked.path, grantToken: picked.grantToken });
			setLocationMode("external");
			if (!name.trim()) {
				const inferred = folderBaseName(picked.path);
				if (inferred) setName(inferred);
			}
		} catch {
			setError(t("workspace.locationUpdateError", "选择文件夹失败，请重试"));
		} finally {
			setPickingFolder(false);
		}
	}

	async function pickFolderForRebind() {
		if (!workspace || !window.innoDesktop?.pickWorkspaceDirectory || busy || pickingFolder) return;
		setError("");
		setPickingFolder(true);
		try {
			const picked = await window.innoDesktop.pickWorkspaceDirectory({
				defaultPath: locationInfo?.absolutePath ?? workspace.externalPath,
			});
			if (picked.canceled) return;
			if ("error" in picked) {
				setError(picked.error);
				return;
			}
			setPendingLocationChange({ kind: "external", path: picked.path, grantToken: picked.grantToken });
		} catch {
			setError(t("workspace.locationUpdateError", "选择文件夹失败，请重试"));
		} finally {
			setPickingFolder(false);
		}
	}

	async function confirmLocationChange(migrateFiles: boolean) {
		if (!workspace || !pendingLocationChange || changingLocation) return;
		setChangingLocation(true);
		setError("");
		try {
			const payload = pendingLocationChange.kind === "external"
				? { externalPath: pendingLocationChange.path, grantToken: pendingLocationChange.grantToken, migrateFiles }
				: { externalPath: null };
			const result = await workspacesStore.updateLocation(workspace.id, payload);
			const refreshed = await getWorkspaceLocation(workspace.id).catch(() => ({
				id: workspace.id,
				absolutePath: result.workspace.externalPath ?? "",
				isExternal: Boolean(result.workspace.externalPath),
				hasFiles: false,
			}));
			setLocationInfo(refreshed);
			setLocationMode(refreshed.isExternal ? "external" : "managed");
			setPendingLocationChange(null);
			if (workspaceStore.activeWorkspaceId === workspace.id) {
				void workspaceStore.loadTree();
			}
			if (result.migration) {
				const { copied, skippedConflicts } = result.migration;
				pushNotice({
					id: "workspace-location-updated",
					scope: "workspace",
					tone: "success",
					title: skippedConflicts.length > 0
						? t("workspace.locationMigratedWithConflictsNotice", { copied, skipped: skippedConflicts.length })
						: t("workspace.locationMigratedNotice", { copied }),
					duration: 3600,
				});
			} else {
				pushNotice({
					id: "workspace-location-updated",
					scope: "workspace",
					tone: "success",
					title: t("workspace.locationUpdatedNotice"),
					duration: 2400,
				});
			}
		} catch (err) {
			setError(err instanceof ApiError && typeof err.data?.error === "string"
				? err.data.error
				: t("home.saveError"));
			setPendingLocationChange(null);
		} finally {
			setChangingLocation(false);
		}
	}

	async function save() {
		if (!name.trim() || submit.current || importing || inlineAiLoading || changingLocation) {
			if (!name.trim() && section !== "ai") setSection("general");
			return;
		}
		if (!workspace && canPickFolder && locationMode === "external" && !pickedDirectory) {
			setSection("general");
			setError(t("workspace.locationRequiredError"));
			return;
		}
		submit.current = true;
		setSaving(true);
		setError("");
		try {
			const validLinks = new Set(availableLinks.map((item) => item.id));
			const baseInput = { name: name.trim(), purpose, skillNames, skillScope, linkedWorkspaceIds: links.filter((id) => validLinks.has(id)) };
			const saved = workspace
				? await workspacesStore.update(workspace.id, baseInput)
				: await workspacesStore.create(
					canPickFolder && locationMode === "external" && pickedDirectory
						? { ...baseInput, externalPath: pickedDirectory.path, grantToken: pickedDirectory.grantToken }
						: baseInput,
				);
			if (!workspace) {
				pushNotice({
					tone: "success",
					title: t("workspace.createdNotice", { name: saved.name || baseInput.name }),
				});
			}
			onSaved(saved, pin);
		} catch (err) {
			setError(err instanceof ApiError && typeof err.data?.error === "string"
				? err.data.error
				: t("home.saveError"));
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
			setDetailSkillName((current) => current === skill.name ? installed.name : current);
		} catch {
			setError(t("home.importError"));
		} finally {
			setImporting(undefined);
		}
	}

	function stopGeneration() {
		request.current?.abort();
		request.current = null;
		setIsGenerating(false);
		setInlineAiLoading(false);
	}

	function resetGeneratedDraft(clearDescription = false) {
		if (clearDescription) setDescription("");
		setName("");
		setPurpose("");
		setSkillNames([]);
		setSkillScope("all");
		setLinks([]);
		setSuggestedSkills([]);
		setAlternativeSkillNames([]);
		setSkillFilter("all");
		setGeneratedReview(false);
		setError("");
		requestAnimationFrame(() => (clearDescription ? describeInputRef.current : nameInputRef.current)?.focus());
	}

	function goToNextStep() {
		if (!nextCreateSection || busy) return;
		if (section === "general") {
			if (!name.trim()) {
				nameInputRef.current?.focus();
				return;
			}
			if (canPickFolder && locationMode === "external" && !pickedDirectory) {
				setError(t("workspace.locationRequiredError"));
				return;
			}
		}
		setError("");
		setDetailSkillName(null);
		setSection(nextCreateSection);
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

	const busy = saving || isGenerating || Boolean(importing) || inlineAiLoading || changingLocation || pickingFolder;
	const nextCreateSection: NavSection | null = !workspace
		? section === "general"
			? "skills"
			: section === "skills"
				? "links"
				: null
		: null;
	const skillNavMeta = skillScope === "all" ? t("home.skillScopeAll") : String(totalSelectedSkills);
	const linksNavMeta = links.length > 0 ? String(links.length) : undefined;
	const installedReadySkills = skills
		.filter((skill) => skill.status === "ready" && !privateSkillSet.has(skill.name))
		.filter((skill) => {
			if (!query.trim()) return true;
			const displayCopy = displayCopies[skill.name];
			const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
			const friendlyDescription = getFriendlySkillDescription(skill.name, language, displayCopy);
			return `${skill.name} ${friendlyName} ${skill.category ?? ""} ${skill.description} ${friendlyDescription}`
				.toLowerCase()
				.includes(query.trim().toLowerCase());
		})
		.sort((a, b) => a.name.localeCompare(b.name));
	const skillFilterLabel = (tab: SkillFilter) => {
		if (tab === "recommended") return t("home.skillFilterRecommended");
		if (tab === "selected") return `${t("workspace.skillFilterSelected")} (${selectedPublicSkills.length})`;
		if (tab === "ready") return t("home.skillFilterReady");
		if (tab === "library") return t("home.skillFilterLibrary");
		return t("home.skillFilterAll");
	};

	return (
		<Dialog label={title} className="inno-confirm-dialog inno-home-dialog inno-ws-dialog" onClose={() => { if (!submit.current && !importing && !inlineAiLoading && !isGenerating && !changingLocation && !pickingFolder) onClose(); }}>
			<header className="inno-home-dialog-header inno-ws-dialog-header">
				<h2 ref={heading} tabIndex={-1} className="text-base font-semibold leading-tight text-[var(--inno-text)]">{title}</h2>
				<IconButton className="inno-ws-dialog-close" aria-label={t("common.close")} title={t("common.close")} disabled={busy} onClick={onClose}><X size={16} /></IconButton>
			</header>

			<form className="inno-home-dialog-form" onSubmit={(event) => {
				event.preventDefault();
				if (section === "ai") void runDraftRequest(description, false);
				else if (nextCreateSection) goToNextStep();
				else void save();
			}}>
				<div className="inno-ws-shell">
					<nav className="inno-ws-nav" aria-label={title}>
						{!workspace ? (
							<>
								<button
									type="button"
									className={`inno-ws-nav-item text-sm${section === "ai" ? " is-active" : ""}`}
									aria-current={section === "ai" ? "page" : undefined}
									disabled={isGenerating}
									onClick={() => { setError(""); setDetailSkillName(null); setSection("ai"); }}
								>
									<Sparkles size={15} className="inno-ws-nav-icon" aria-hidden="true" />
									<span className="inno-ws-nav-label">{t("workspace.navAiDescribe")}</span>
								</button>
								<div className="inno-ws-nav-divider" />
							</>
						) : null}

						<button
							type="button"
							className={`inno-ws-nav-item text-sm${section === "general" ? " is-active" : ""}`}
							aria-current={section === "general" ? "page" : undefined}
							disabled={isGenerating}
							onClick={() => { setError(""); setDetailSkillName(null); setSection("general"); }}
						>
							<SlidersHorizontal size={15} className="inno-ws-nav-icon" aria-hidden="true" />
							<span className="inno-ws-nav-label">{t("workspace.navGeneral")}</span>
						</button>

						<button
							type="button"
							className={`inno-ws-nav-item text-sm${section === "skills" ? " is-active" : ""}`}
							aria-current={section === "skills" ? "page" : undefined}
							disabled={isGenerating}
							onClick={() => { setError(""); setDetailSkillName(null); setSection("skills"); }}
						>
							<Wand2 size={15} className="inno-ws-nav-icon" aria-hidden="true" />
							<span className="inno-ws-nav-label">{t("workspace.navSkills")}</span>
							<span className="inno-ws-nav-meta text-xs">{skillNavMeta}</span>
						</button>

						<button
							type="button"
							className={`inno-ws-nav-item text-sm${section === "links" ? " is-active" : ""}`}
							aria-current={section === "links" ? "page" : undefined}
							disabled={isGenerating}
							onClick={() => { setError(""); setDetailSkillName(null); setSection("links"); }}
						>
							<Link2 size={15} className="inno-ws-nav-icon" aria-hidden="true" />
							<span className="inno-ws-nav-label">{t("workspace.navLinks")}</span>
							{linksNavMeta ? <span className="inno-ws-nav-meta text-xs">{linksNavMeta}</span> : null}
						</button>
					</nav>

					<div ref={scrollBodyRef} className="inno-ws-main inno-scroll-edge-fade">
						<div className="inno-ws-stage">
							{isGenerating ? (
								<div className="inno-home-loading" role="status">
									<WorkingLogo className="inno-ws-loading-logo" />
									<div className="text-sm font-medium text-[var(--inno-text)]">{t("home.generating")}</div>
									<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.generatingDetail")}</p>
								</div>
							) : section === "ai" ? (
								<div className="inno-ws-describe">
									<div className="flex items-start justify-between gap-3">
										<div className="inno-ws-describe-intro">
											<div className="text-sm font-medium text-[var(--inno-text)]">{t("home.describeHeading")}</div>
											<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.describeHelper")}</p>
										</div>
										{description.trim() || generatedReview || name.trim() || skillNames.length > 0 || links.length > 0 ? (
											<Button variant="ghost" size="xs" disabled={busy} onClick={() => resetGeneratedDraft(true)}>
												<RotateCcw size={13} />{t("workspace.resetDraft")}
											</Button>
										) : null}
									</div>
									<div>
										<Textarea
											ref={describeInputRef}
											aria-label={t("home.description")}
											autoFocus
											rows={6}
											maxLength={4000}
											placeholder={t("home.workspacePrompt")}
											className="resize-none rounded-lg px-3.5 py-2.5 text-sm"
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
								</div>
							) : section === "general" ? (
								<div className="inno-ws-pane">
									{generatedReview ? (
										<div className="inno-ws-review-banner text-xs" role="status">
											<Sparkles size={13} className="inno-ws-review-banner-icon" aria-hidden="true" />
											<span className="min-w-0 flex-1">
												<span className="font-medium text-[var(--inno-text)]">{t("home.reviewBannerTitle")}</span>
												<span className="text-[var(--inno-text-subtle)]"> · {t("home.reviewBannerBody")}</span>
											</span>
											<Button variant="ghost" size="compact" disabled={busy} onClick={() => resetGeneratedDraft(false)}>
												<RotateCcw size={12} />{t("workspace.resetDraft")}
											</Button>
										</div>
									) : null}

									<label className="inno-ws-field">
										<span className="text-sm font-medium text-[var(--inno-text)]">
											{t("home.name")}<span className="inno-ws-required" aria-hidden="true">*</span>
										</span>
										<Input ref={nameInputRef} className="h-9 rounded-lg px-3 text-sm" value={name} maxLength={120} placeholder={t("home.namePlaceholder")} onChange={(event) => setName(event.target.value)} required />
									</label>

									<label className="inno-ws-field">
										<span className="inno-ws-field-header">
											<span className="text-sm font-medium text-[var(--inno-text)]">{t("home.purpose")}</span>
											<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.optional")}</span>
										</span>
										<Textarea className="resize-none rounded-lg px-3 py-2 text-sm" rows={3} maxLength={2000} placeholder={t("home.purposePlaceholder")} value={purpose} onChange={(event) => setPurpose(event.target.value)} />
									</label>

									{(!workspace && canPickFolder) || (workspace && (canPickFolder || canOpenFolder)) ? (
										<div className="inno-ws-field">
											<div className="inno-ws-field-header">
												<span className="text-sm font-medium text-[var(--inno-text)]">{t("workspace.locationTitle")}</span>
												{workspace ? (
													<span className="text-xs text-[var(--inno-text-subtle)]">
														{locationMode === "external" ? t("workspace.locationBadgeExternal") : t("workspace.locationBadgeManaged")}
													</span>
												) : null}
											</div>

											{!workspace ? (
												<div className="flex flex-col gap-2.5">
													<div className="inno-ws-choice-grid" role="radiogroup" aria-label={t("workspace.locationTitle")}>
														<button
															type="button"
															role="radio"
															aria-checked={locationMode === "managed"}
															className={`inno-ws-choice-card${locationMode === "managed" ? " is-selected" : ""}`}
															onClick={() => { setError(""); setLocationMode("managed"); }}
														>
															<div className="inno-ws-choice-head">
																<span className="inno-ws-choice-badge" aria-hidden="true"><Folder size={15} /></span>
																<span className="text-sm font-medium text-[var(--inno-text)]">{t("workspace.locationModeManaged")}</span>
																<span className="inno-ws-choice-check" aria-hidden="true">
																	{locationMode === "managed" ? <Check size={11} strokeWidth={2.75} /> : null}
																</span>
															</div>
															<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("workspace.locationManagedHint")}</p>
														</button>

														<button
															type="button"
															role="radio"
															aria-checked={locationMode === "external"}
															className={`inno-ws-choice-card${locationMode === "external" ? " is-selected" : ""}`}
															onClick={() => { setError(""); setLocationMode("external"); }}
														>
															<div className="inno-ws-choice-head">
																<span className="inno-ws-choice-badge" aria-hidden="true"><FolderOpen size={15} /></span>
																<span className="text-sm font-medium text-[var(--inno-text)]">{t("workspace.locationModeExternal")}</span>
																<span className="inno-ws-choice-check" aria-hidden="true">
																	{locationMode === "external" ? <Check size={11} strokeWidth={2.75} /> : null}
																</span>
															</div>
															<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("workspace.locationExternalHint")}</p>
														</button>
													</div>

													{locationMode === "external" ? (
														<div className="inno-ws-location-inline">
															<FolderOpen size={15} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
															<span
																className={`min-w-0 flex-1 truncate text-sm ${pickedDirectory ? "text-[var(--inno-text)]" : "text-[var(--inno-text-subtle)]"}`}
																title={pickedDirectory?.path}
															>
																{pickedDirectory?.path || t("workspace.locationUnselected")}
															</span>
															<Button variant="secondary" size="xs" shape="pill" disabled={busy} onClick={() => void pickFolderForCreate()}>
																{pickedDirectory ? t("workspace.changeLocation") : t("workspace.chooseFolder")}
															</Button>
														</div>
													) : null}
												</div>
											) : (
												<div className="inno-ws-location-summary">
													<span className="inno-ws-choice-badge is-active" aria-hidden="true">
														{locationMode === "external" ? <FolderOpen size={16} /> : <Folder size={16} />}
													</span>
													<div className="min-w-0 flex-1">
														<div className="truncate text-sm font-medium text-[var(--inno-text)]">
															{folderBaseName(locationInfo?.absolutePath || workspace.externalPath || workspace.relPath) || workspace.name}
														</div>
														<div className="truncate text-xs text-[var(--inno-text-subtle)]" title={locationInfo?.absolutePath ?? workspace.externalPath ?? ""}>
															{locationInfo?.absolutePath || workspace.externalPath || workspace.relPath}
														</div>
													</div>
													<div className="flex shrink-0 items-center gap-1">
														{canOpenFolder ? (
															<Button variant="ghost" size="xs" disabled={busy} onClick={() => void window.innoDesktop?.openWorkspaceFolder?.(workspace.id)}>
																{t("workspace.openFolder")}
															</Button>
														) : null}
														{canPickFolder ? (
															<Button variant="ghost" size="xs" disabled={busy} onClick={() => void pickFolderForRebind()}>
																{t("workspace.changeLocation")}
															</Button>
														) : null}
														{canPickFolder && locationMode === "external" ? (
															<Button variant="ghost" size="xs" disabled={busy} onClick={() => setPendingLocationChange({ kind: "managed" })}>
																{t("workspace.switchToManaged")}
															</Button>
														) : null}
													</div>
												</div>
											)}
										</div>
									) : null}
								</div>
							) : section === "skills" ? (
								detailSkillName ? (() => {
									const isPrivateDetail = privateSkillSet.has(detailSkillName);
									const displayCopy = displayCopies[detailSkillName];
									const friendlyName = getFriendlySkillName(detailSkillName, language, displayCopy);
									const friendlyDesc = getFriendlySkillDescription(detailSkillName, language, displayCopy) || detailSkill?.description || "";
									const isLibraryDetail = detailSkill?.status === "library";
									const isDisabledDetail = detailSkill?.status === "disabled";
									const isSelectedDetail = skillNames.includes(detailSkillName);
									return (
										<div className="inno-ws-skill-detail">
											<div className="inno-ws-skill-detail-nav">
												<Button variant="ghost" size="xs" onClick={() => setDetailSkillName(null)}>
													<ArrowLeft size={14} />{t("workspace.backToSkills")}
												</Button>
											</div>

											<div className="inno-ws-skill-detail-head">
												<SkillBadge name={detailSkillName} category={detailSkill?.category} size="lg" />
												<div className="min-w-0 flex-1">
													<div className="flex flex-wrap items-center gap-2">
														<h3 className="text-base font-semibold text-[var(--inno-text)]">{friendlyName}</h3>
														{isPrivateDetail ? <span className="inno-ws-badge inno-ws-badge--accent text-xs">{t("home.privateSkill")}</span> : null}
														{isDisabledDetail ? <span className="inno-ws-badge text-xs">{t("home.disabledSkill")}</span> : null}
													</div>
													<div className="mt-0.5 font-mono text-xs text-[var(--inno-text-subtle)]">{detailSkillName}</div>
												</div>
												{!isPrivateDetail ? (
													isLibraryDetail ? (
														<Button
															variant="primary"
															size="xs"
															shape="pill"
															disabled={Boolean(importing) || busy}
															onClick={() => { if (detailSkill) void importSkill(detailSkill); }}
														>
															{importing === detailSkillName ? <Spinner size={13} /> : <><Plus size={13} />{t("home.importAction")}</>}
														</Button>
													) : skillScope === "selected" ? (
														<Button
															variant={isSelectedDetail ? "secondary" : "primary"}
															size="xs"
															shape="pill"
															disabled={isDisabledDetail || busy}
															onClick={() => setSkillNames(toggle(skillNames, detailSkillName))}
														>
															{isSelectedDetail ? t("workspace.skillRemoveFromWorkspace") : t("workspace.skillAddToWorkspace")}
														</Button>
													) : (
														<span className="inno-ws-badge text-xs">{t("workspace.skillEnabledBadge")}</span>
													)
												) : null}
											</div>

											{friendlyDesc ? (
												<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">{friendlyDesc}</p>
											) : null}

											<div className="inno-ws-skill-detail-doc">
												{detailBody.status === "loading" ? (
													<div className="inno-ws-skill-empty text-sm"><Spinner size={16} /></div>
												) : detailBody.status === "error" ? (
													<div className="inno-ws-skill-empty text-xs">{t("workspace.skillDetailLoadError")}</div>
												) : detailBody.content ? (
													<pre className="inno-ws-skill-detail-pre text-xs">{detailBody.content}</pre>
												) : (
													<div className="inno-ws-skill-empty text-xs">{t("workspace.skillDetailEmpty")}</div>
												)}
											</div>
										</div>
									);
								})() : (
								<div className="inno-ws-pane">
									<div className="inno-ws-pane-header">
										<span className="text-sm font-medium text-[var(--inno-text)]">{t("home.skillScopeLabel")}</span>
										<SegmentedControl<WorkspaceSkillScope>
											size="compact"
											value={skillScope}
											ariaLabel={t("home.skillScopeLabel")}
											onValueChange={setSkillScope}
											items={[
												{ value: "all", label: t("home.skillScopeAll") },
												{ value: "selected", label: t("home.skillScopeSelected") },
											]}
										/>
									</div>

									{workspace ? (
										<div className="inno-ws-ai-strip">
											{!showInlineAi ? (
												<Button variant="ghost" size="xs" disabled={busy} onClick={() => setShowInlineAi(true)}>
													<Sparkles size={13} />{t("home.aiRecommendSkills")}
												</Button>
											) : (
												<div className="inno-ws-ai-inline">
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
															<>
																<Button variant="primary" size="xs" shape="pill" disabled={!inlineAiPrompt.trim()} onClick={() => void runDraftRequest(inlineAiPrompt, true)}>
																	<Sparkles size={13} />{t("home.aiRecommendAction")}
																</Button>
																<IconButton size="xs" aria-label={t("common.cancel")} onClick={() => setShowInlineAi(false)}><X size={14} /></IconButton>
															</>
														)}
													</div>
													{inlineAiLoading ? (
														<div className="flex items-center gap-2 text-xs text-[var(--inno-text-subtle)]" role="status">
															<WorkingLogo />
															<span>{t("home.aiRecommending")}</span>
														</div>
													) : null}
												</div>
											)}
										</div>
									) : null}

									<div className="inno-ws-skill-controls">
										<div className="inno-ws-search-wrap flex-1">
											<Search size={14} className="inno-ui-input-leading-adornment" aria-hidden="true" />
											<Input
												size="sm"
												hasLeadingAdornment
												hasTrailingAdornment={Boolean(query)}
												className="rounded-lg text-sm"
												placeholder={t("home.searchSkills")}
												aria-label={t("home.searchSkills")}
												value={query}
												onChange={(event) => setQuery(event.target.value)}
												onKeyDown={(event) => {
													if (event.key === "Enter") event.preventDefault();
												}}
											/>
											{query ? (
												<IconButton size="compact" className="inno-ws-search-clear" aria-label={t("common.clearSearch", "清除搜索")} onClick={() => setQuery("")}>
													<X size={12} />
												</IconButton>
											) : null}
										</div>
										{skillScope === "selected" || hasRecommendations ? (
											<div className="inno-ws-filter-tabs" role="tablist" aria-label={t("home.skills")}>
												{(hasRecommendations
													? (["recommended", "all", "selected", "ready", "library"] as const)
													: (["all", "selected", "ready", "library"] as const)
												).map((tab) => {
													const active = activeFilter === tab;
													return (
														<button
															key={tab}
															type="button"
															role="tab"
															aria-selected={active}
															className={`inno-ws-filter-tab text-xs${active ? " is-active" : ""}`}
															onClick={() => setSkillFilter(tab)}
														>
															{skillFilterLabel(tab)}
														</button>
													);
												})}
											</div>
										) : null}
									</div>

									{skillScope === "all" && !hasRecommendations ? (
										<div className="inno-ws-skill-rows">
											{privateSkillNames.map((key) => {
												const friendlyName = getFriendlySkillName(key, language, displayCopies[key]);
												return (
													<div className="inno-ws-skill-item" key={`private:${key}`}>
														<span className="inno-ws-private-icon" aria-hidden="true"><Lock size={14} /></span>
														<div className="inno-ws-skill-item-body">
															<div className="inno-ws-skill-item-top">
																<span className="inno-ws-skill-item-name text-sm">{friendlyName}</span>
																<span className="inno-ws-badge inno-ws-badge--accent text-xs">{t("home.privateSkill")}</span>
															</div>
														</div>
														<span className="inno-ws-skill-item-status text-xs">{t("workspace.skillEnabledBadge")}</span>
													</div>
												);
											})}
											{catalogState === "loading" && installedReadySkills.length === 0 ? (
												<div className="inno-ws-skill-empty text-sm"><Spinner size={16} /></div>
											) : installedReadySkills.length === 0 ? (
												<div className="inno-ws-skill-empty text-sm">{t("home.noMatchingSkills")}</div>
											) : (
												installedReadySkills.map((skill) => {
													const displayCopy = displayCopies[skill.name];
													const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
													const friendlyDesc = getFriendlySkillDescription(skill.name, language, displayCopy) || skill.description;
													return (
														<div className="inno-ws-skill-item" key={skill.name}>
															<SkillBadge name={skill.name} category={skill.category} size="sm" />
															<div className="inno-ws-skill-item-body">
																<div className="inno-ws-skill-item-top">
																	<span className="inno-ws-skill-item-name text-sm">{friendlyName}</span>
																</div>
																{friendlyDesc ? <div className="inno-ws-skill-item-desc text-xs">{friendlyDesc}</div> : null}
															</div>
															<div className="inno-ws-skill-item-trailing">
																<span className="inno-ws-skill-item-status text-xs">{t("workspace.skillEnabledBadge")}</span>
																<button
																	type="button"
																	className="inno-ws-detail-trigger text-xs"
																	aria-label={`${t("workspace.skillDetail")} ${friendlyName}`}
																	onClick={() => setDetailSkillName(skill.name)}
																>
																	<span>{t("workspace.skillDetail")}</span>
																	<ChevronRight size={13} aria-hidden="true" />
																</button>
															</div>
														</div>
													);
												})
											)}
										</div>
									) : (
										<div className="inno-ws-skill-rows">
											{privateSkillNames.map((key) => {
												const friendlyName = getFriendlySkillName(key, language, displayCopies[key]);
												return (
													<div className="inno-ws-skill-item" key={`private:${key}`}>
														<span className="inno-ws-private-icon" aria-hidden="true"><Lock size={14} /></span>
														<div className="inno-ws-skill-item-body">
															<div className="inno-ws-skill-item-top">
																<span className="inno-ws-skill-item-name text-sm">{friendlyName}</span>
																<span className="inno-ws-badge inno-ws-badge--accent text-xs">{t("home.privateSkill")}</span>
															</div>
														</div>
														<span className="inno-ws-skill-item-status text-xs">{t("workspace.skillEnabledBadge")}</span>
													</div>
												);
											})}
											{catalogState === "loading" && visibleSkills.length === 0 ? (
												<div className="inno-ws-skill-empty text-sm"><Spinner size={16} /></div>
											) : visibleSkills.length === 0 ? (
												<div className="inno-ws-skill-empty text-sm">{t("home.noMatchingSkills")}</div>
											) : (
												visibleSkills.map((skill) => {
													const displayCopy = displayCopies[skill.name];
													const friendlyName = getFriendlySkillName(skill.name, language, displayCopy);
													const friendlyDesc = getFriendlySkillDescription(skill.name, language, displayCopy) || skill.description;
													const isRecommended = suggestedSkills.includes(skill.name);
													const isAlternative = alternativeSkillNames.includes(skill.name);
													const checked = skillNames.includes(skill.name);
													const isLibrary = skill.status === "library";
													const isDisabled = skill.status === "disabled";
													const badge = isRecommended
														? <span className="inno-ws-badge inno-ws-badge--accent text-xs">{t("home.recommended")}</span>
														: isAlternative
															? <span className="inno-ws-badge text-xs">{t("home.alternativeSkill")}</span>
															: isDisabled
																? <span className="inno-ws-badge text-xs">{t("home.disabledSkill")}</span>
																: null;

													return (
														<div
															className={`inno-ws-skill-item${checked ? " is-selected" : ""}${isDisabled ? " is-disabled" : ""}`}
															key={skill.name}
														>
															{!isLibrary ? (
																<Checkbox
																	checked={checked}
																	disabled={isDisabled || busy}
																	aria-label={isAlternative ? `${skill.name} ${t("home.alternativeSkill")}` : skill.name}
																	onChange={() => setSkillNames(toggle(skillNames, skill.name))}
																/>
															) : null}
															<SkillBadge name={skill.name} category={skill.category} size="sm" />
															<div
																className={`inno-ws-skill-item-body${!isLibrary && !isDisabled ? " cursor-pointer" : ""}`}
																onClick={() => {
																	if (!isLibrary && !isDisabled && !busy) {
																		setSkillNames(toggle(skillNames, skill.name));
																	}
																}}
															>
																<div className="inno-ws-skill-item-top">
																	<span className="inno-ws-skill-item-name text-sm">{friendlyName}</span>
																	{badge}
																</div>
																{friendlyDesc ? <div className="inno-ws-skill-item-desc text-xs">{friendlyDesc}</div> : null}
															</div>
															<div className="inno-ws-skill-item-trailing">
																<button
																	type="button"
																	className="inno-ws-detail-trigger text-xs"
																	aria-label={`${t("workspace.skillDetail")} ${friendlyName}`}
																	onClick={() => setDetailSkillName(skill.name)}
																>
																	<span>{t("workspace.skillDetail")}</span>
																	<ChevronRight size={13} aria-hidden="true" />
																</button>
																{isLibrary ? (
																	<Button
																		variant="secondary"
																		size="xs"
																		shape="pill"
																		aria-label={t("home.importSkill", { name: skill.name })}
																		disabled={Boolean(importing) || busy}
																		onClick={() => void importSkill(skill)}
																	>
																		{importing === skill.name ? <Spinner size={13} /> : <><Plus size={13} />{t("home.importAction")}</>}
																	</Button>
																) : null}
															</div>
														</div>
													);
												})
											)}
										</div>
									)}
								</div>
								)
							) : (
								<div className="inno-ws-pane">
									<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.linksHint")}</p>
									{availableLinks.length > 0 ? (
										<div className="inno-ws-link-list">
											{availableLinks.map((item) => {
												const count = (item.skillNames?.length ?? 0) + (item.privateSkillNames?.length ?? 0);
												return (
													<label className="inno-ws-link-row" key={item.id}>
														<span className="inno-ws-link-name text-sm">{item.name}</span>
														<span className="inno-ws-link-trailing">
															{count > 0 ? <span className="inno-ws-link-meta text-xs">{t("home.skillCount", { count })}</span> : null}
															<Checkbox checked={links.includes(item.id)} onChange={() => setLinks(toggle(links, item.id))} />
														</span>
													</label>
												);
											})}
										</div>
									) : (
										<div className="inno-ws-skill-empty text-sm">{t("workspace.linksEmpty")}</div>
									)}
								</div>
							)}
						</div>
						{error ? <p role="alert" className="mt-3 text-sm text-[var(--inno-danger)]">{error}</p> : null}
					</div>
				</div>

				<footer className="inno-home-dialog-footer inno-ws-dialog-footer">
					<div className="inno-ws-dialog-footer-left">
						{!workspace && !isGenerating && section !== "ai" ? (
							<label className="inno-ws-pin-label text-sm">
								<Checkbox checked={pin} onChange={(event) => setPin(event.target.checked)} />
								<span>{t("home.pin")}</span>
							</label>
						) : null}
						{!workspace && !isGenerating && section === "ai" ? (
							<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.describeShortcut")}</span>
						) : null}
					</div>
					<div className="inno-ws-dialog-footer-right">
						{isGenerating ? (
							<Button size="sm" shape="pill" onClick={stopGeneration}>{t("common.cancel")}</Button>
						) : (
							<>
								<Button variant="ghost" size="sm" shape="pill" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
								{!workspace && section !== "ai" ? (
									nextCreateSection ? (
										<Button
											className="inno-ws-footer-secondary"
											variant="secondary"
											size="sm"
											shape="pill"
											disabled={!name.trim() || busy}
											onClick={() => void save()}
										>
											{t("workspace.createDirectly")}
										</Button>
									) : (
										<Button
											className="inno-ws-footer-secondary"
											variant="secondary"
											size="sm"
											shape="pill"
											disabled={busy}
											onClick={() => setSection("skills")}
										>
											{t("workspace.prevStep")}
										</Button>
									)
								) : null}
								<Button
									className="inno-ws-footer-primary"
									type="submit"
									variant="primary"
									size="sm"
									shape="pill"
									disabled={
										section === "ai"
											? !description.trim() || busy
											: nextCreateSection
												? (section === "general" && !name.trim()) || busy
												: !name.trim() || busy
									}
								>
									{section === "ai"
										? <><Sparkles size={14} />{t("home.generate")}</>
										: nextCreateSection
											? t("workspace.nextStep")
											: workspace
												? t("common.save")
												: title}
								</Button>
							</>
						)}
					</div>
				</footer>
			</form>

			{workspace && pendingLocationChange ? (
				<Dialog
					label={t("workspace.locationChangeTitle")}
					className="inno-confirm-dialog"
					onClose={() => { if (!changingLocation) setPendingLocationChange(null); }}
				>
					<div className="flex flex-col gap-3 p-5">
						<h3 className="text-base font-semibold text-[var(--inno-text)]">{t("workspace.locationChangeTitle")}</h3>
						<p className="text-sm text-[var(--inno-text-muted)]">
							{pendingLocationChange.kind === "managed"
								? t("workspace.locationChangeToManaged")
								: locationInfo?.isExternal
									? t("workspace.locationChangeExternalToExternal")
									: locationInfo?.hasFiles
										? t("workspace.locationChangeManagedToExternalWithFiles")
										: t("workspace.locationChangeManagedToExternalEmpty")}
						</p>
						{pendingLocationChange.kind === "external" ? (
							<div className="rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2 text-xs text-[var(--inno-text)] break-all">
								{pendingLocationChange.path}
							</div>
						) : null}
						<div className="mt-2 flex flex-wrap justify-end gap-2">
							<Button variant="ghost" size="sm" shape="pill" disabled={changingLocation} onClick={() => setPendingLocationChange(null)}>
								{t("common.cancel")}
							</Button>
							{pendingLocationChange.kind === "external" && !locationInfo?.isExternal && locationInfo?.hasFiles ? (
								<>
									<Button variant="secondary" size="sm" shape="pill" disabled={changingLocation} onClick={() => void confirmLocationChange(false)}>
										{t("workspace.locationSwitchOnly")}
									</Button>
									<Button variant="primary" size="sm" shape="pill" disabled={changingLocation} onClick={() => void confirmLocationChange(true)}>
										{t("workspace.locationCopyAndSwitch")}
									</Button>
								</>
							) : (
								<Button variant="primary" size="sm" shape="pill" disabled={changingLocation} onClick={() => void confirmLocationChange(false)}>
									{t("workspace.locationConfirmSwitch")}
								</Button>
							)}
						</div>
					</div>
				</Dialog>
			) : null}
		</Dialog>
	);
}
