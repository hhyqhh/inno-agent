import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import { motion } from "motion/react";
import {
	ArrowLeft, ArrowRight, ArrowUpRight, BookOpenText, FolderCog, FolderPlus,
	NotebookPen, RotateCcw, Sparkles, Terminal, X,
} from "lucide-react";
import { ApiError } from "../../api/client.js";
import {
	generateWorkspaceDraft,
	getWorkspaceLocation,
	type WorkspaceLocationInfo,
	type WorkspaceMeta,
} from "../../api/workspaces.js";
import { getSkillContent, getSkillLibraryContent, listSkillLibrary, listSkills } from "../../api/skills.js";
import type { SkillDisplayCopies } from "../../types/skills.js";
import { stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import {
	Button,
	cn,
	Dialog,
	getTabTriggerId,
	IconButton,
	pushNotice,
	Textarea,
	useScrollEdgeFade,
	useUITransition,
	WorkingLogo,
} from "../ui/index.js";
import { WorkspaceLinks } from "./WorkspaceChoices.js";
import {
	folderBaseName,
	initialDrafts,
	WorkspaceGeneralSection,
	WorkspaceSkillDetailSection,
	WorkspaceSkillsSection,
	type SkillFilter,
	type WorkspaceConfigDrafts as Drafts,
	type WorkspaceConfigForm as Form,
	type WorkspaceConfigSkill as Skill,
} from "./WorkspaceDialogPanels.js";
import {
	WorkspaceEditFooter,
	WorkspaceFolderPickDialog,
	WorkspaceIllustration,
	WorkspaceLocationConfirmDialog,
	WorkspaceStepNav,
	workspaceSteps,
	type PendingLocationChange,
	type WorkspaceStep,
} from "./WorkspaceSetup.js";

type NavSection = "ai" | WorkspaceStep;

const starters = [
	{ key: "starterLesson", icon: NotebookPen },
	{ key: "starterPaper", icon: BookOpenText },
	{ key: "starterCoding", icon: Terminal },
] as const;

export function WorkspaceConfigurationDialog({ workspace, initialName, workspaces, onClose, onSaved }: {
	workspace?: WorkspaceMeta; initialName?: string;
	workspaces: WorkspaceMeta[];
	onClose: () => void;
	onSaved: (workspace: WorkspaceMeta, pin: boolean) => void;
}) {
	const { t, i18n } = useTranslation();
	const language = i18n?.language ?? "zh-CN";
	const [displayCopies, setDisplayCopies] = useState<SkillDisplayCopies>(() => useSkillsStore.getState?.()?.displayCopies ?? {});

	// Create mode starts on AI one-line description by default; edit mode or a prefilled name opens directly on General.
	const [section, setSection] = useState<NavSection>(workspace || initialName?.trim() ? "general" : "ai");
	const [isGenerating, setIsGenerating] = useState(false);
	const [description, setDescription] = useState("");
	// Keep manual choices independent of AI suggestions, including the native folder grant.
	const [drafts, setDrafts] = useState(() => initialDrafts(workspaces, workspace, initialName));
	const [undo, setUndo] = useState<{ drafts: Drafts; description: string; section: NavSection }>();
	const { name, icon, iconAutoAssigned, purpose, skillNames, skillScope, links, pin, locationMode, pickedDirectory, copyFromExternal,
		suggestedSkills, alternativeSkillNames, skillFilter, query } = drafts[drafts.active];
	const update = useCallback((changes: Partial<Form> | ((form: Form) => Partial<Form>)) => {
		setDrafts((current) => {
			const form = current[current.active];
			return { ...current, [current.active]: { ...form, ...(typeof changes === "function" ? changes(form) : changes) } };
		});
	}, []);
	const generatedReview = drafts.active === "generated";
	const canResume = !!drafts.prompt && drafts.prompt === description.trim();
	const tabsId = useId();
	const transition = useUITransition("ui");
	// Use fast-starting ease-out (--inno-ease-out) so step content stays in sync with the header indicator.
	const stepTransition = { ...transition, ease: [0.23, 1, 0.32, 1] as const };
	// Only animate navigation within the dialog. Radix already handles the initial entrance.
	const [direction, setDirection] = useState(0);

	const [skills, setSkills] = useState<Skill[]>([]);
	const [catalogState, setCatalogState] = useState<"loading" | "complete" | "partial">("loading");
	const [importing, setImporting] = useState<string>();
	const [showInlineAi, setShowInlineAi] = useState(false);
	const [inlineAiPrompt, setInlineAiPrompt] = useState("");
	const [inlineAiLoading, setInlineAiLoading] = useState(false);
	const [detailSkillName, setDetailSkillName] = useState<string | null>(null);
	const [detailBody, setDetailBody] = useState<{ status: "loading" | "ready" | "error"; content: string }>({ status: "loading", content: "" });

	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);

	const canPickFolder = Boolean(getDesktopBridge()?.pickWorkspaceDirectory);
	const canOpenFolder = Boolean(getDesktopBridge()?.openWorkspaceFolder);
	const [locationInfo, setLocationInfo] = useState<WorkspaceLocationInfo | null>(
		workspace?.externalPath
			? { id: workspace.id, absolutePath: workspace.externalPath, isExternal: true, hasFiles: false }
			: null,
	);
	const displayedLocationPath = workspace
		? locationInfo?.absolutePath || workspace.externalPath || workspace.relPath
		: "";
	const [pendingCreateDirectory, setPendingCreateDirectory] = useState<{ path: string; grantToken: string } | null>(null);
	const [pendingLocationChange, setPendingLocationChange] = useState<PendingLocationChange | null>(null);
	const [changingLocation, setChangingLocation] = useState(false);
	const [pickingFolder, setPickingFolder] = useState(false);

	const request = useRef<AbortController | null>(null);
	const submit = useRef(false);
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
	const allSkills = skillScope === "all";
	const activeFilter: SkillFilter = skillFilter === "recommended" && !hasRecommendations ? "all" : skillFilter;

	useEffect(() => {
		const initial = useSkillsStore.getState?.()?.displayCopies;
		if (initial) setDisplayCopies((prev) => (prev === initial ? prev : initial));
		const unsubscribe = typeof useSkillsStore.subscribe === "function"
			? useSkillsStore.subscribe((next, prev) => {
				if (next.displayCopies !== prev.displayCopies) setDisplayCopies(next.displayCopies);
			})
			: undefined;
		const currentSkills = useSkillsStore.getState?.();
		if (typeof currentSkills?.load === "function" && Object.keys(currentSkills.displayCopies ?? {}).length === 0) {
			void currentSkills.load();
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
			update({ locationMode: info.isExternal ? "external" : "managed" });
		}).catch(() => {
			// Keep fallback metadata if location query fails transiently.
		});
		return () => { active = false; };
	}, [workspace, canPickFolder, canOpenFolder, update]);

	useEffect(() => {
		if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
		if (section === "ai" && !isGenerating) describeInputRef.current?.focus();
	}, [section, isGenerating, scrollBodyRef, detailSkillName, skillScope, activeFilter, query]);

	function navigate(to: NavSection) {
		const order: NavSection[] = ["ai", ...workspaceSteps];
		setDirection(Math.sign(order.indexOf(to) - order.indexOf(section)));
		setDetailSkillName(null);
		setError("");
		setSection(to);
	}

	function openDraft(active: Drafts["active"]) {
		setUndo(undefined);
		setDrafts((current) => ({ ...current, active }));
		navigate("general");
		requestAnimationFrame(() => nameInputRef.current?.focus());
	}

	function generateOrResume() {
		if (canResume) openDraft("generated");
		else void runDraftRequest(description, false);
	}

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

			setSkills((current) => [
				...current,
				...[...librarySkills, ...alternatives]
					.filter((skill) => !current.some((item) => item.name === skill.name))
					.map<Skill>((skill) => ({ ...skill, status: skill.installed ? "ready" : "library" })),
			]);
			const recommendations = {
				suggestedSkills: nextSuggested,
				alternativeSkillNames: nextAlternatives,
				skillFilter: (nextSuggested.length || nextAlternatives.length ? "recommended" : "all") as SkillFilter,
			};
			// Inline requests only filter skills, even for an unsaved manual workspace.
			if (!inline) {
				setDrafts((current) => ({
					...current,
					prompt: prompt.trim(),
					generated: {
						...current.generated, ...recommendations, query: "",
						name: draft.name, purpose: draft.purpose, skillNames: draft.skillNames,
						skillScope: nextSuggested.length ? "selected" : "all",
						links: draft.linkedWorkspaceIds,
					},
				}));
				openDraft("generated");
			} else {
				setShowInlineAi(false);
				update({ ...recommendations, skillScope: "selected", query: "" });
				navigate("skills");
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				const reason = err instanceof ApiError && typeof err.data?.reason === "string" ? err.data.reason : "";
				setError(reason ? `${t("home.generateError")} (${reason})` : t("home.generateError"));
			}
		} finally {
			// A cancelled request can settle after a retry. Only its owner may stop the spinner.
			if (request.current === controller) {
				request.current = null;
				setIsGenerating(false);
				setInlineAiLoading(false);
			}
		}
	}

	async function pickFolderForCreate() {
		const pickWorkspaceDirectory = getDesktopBridge()?.pickWorkspaceDirectory;
		if (!pickWorkspaceDirectory || busy || pickingFolder) return;
		setError("");
		setPickingFolder(true);
		try {
			const picked = await pickWorkspaceDirectory({
				defaultPath: pickedDirectory?.path,
			});
			if (picked.canceled) return;
			if ("error" in picked) {
				setError(picked.error);
				return;
			}
			setPendingCreateDirectory({ path: picked.path, grantToken: picked.grantToken });
		} catch {
			setError(t("workspace.locationUpdateError", "选择文件夹失败，请重试"));
		} finally {
			setPickingFolder(false);
		}
	}

	function confirmCreateDirectory(copy: boolean) {
		if (!pendingCreateDirectory) return;
		const picked = pendingCreateDirectory;
		setPendingCreateDirectory(null);
		update((form) => ({
			pickedDirectory: picked,
			locationMode: "external",
			copyFromExternal: copy,
			name: form.name.trim() ? form.name : folderBaseName(picked.path),
		}));
	}

	async function pickFolderForRebind() {
		const pickWorkspaceDirectory = getDesktopBridge()?.pickWorkspaceDirectory;
		if (!workspace || !pickWorkspaceDirectory || busy || pickingFolder) return;
		setError("");
		setPickingFolder(true);
		try {
			const picked = await pickWorkspaceDirectory({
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

	async function confirmLocationChange(options: { migrateFiles?: boolean; copyFromExternal?: boolean }) {
		if (!workspace || !pendingLocationChange || changingLocation) return;
		setChangingLocation(true);
		setError("");
		try {
			const payload = pendingLocationChange.kind === "external"
				? {
					externalPath: pendingLocationChange.path,
					grantToken: pendingLocationChange.grantToken,
					...(options.copyFromExternal ? { copyFromExternal: true } : { migrateFiles: Boolean(options.migrateFiles) }),
				}
				: { externalPath: null };
			const result = await useWorkspacesStore.getState().updateLocation(workspace.id, payload);
			const refreshed = await getWorkspaceLocation(workspace.id).catch(() => ({
				id: workspace.id,
				absolutePath: result.workspace.externalPath ?? "",
				isExternal: Boolean(result.workspace.externalPath),
				hasFiles: false,
			}));
			setLocationInfo(refreshed);
			update({ locationMode: refreshed.isExternal ? "external" : "managed" });
			setPendingLocationChange(null);
			if (useWorkspaceStore.getState().activeWorkspaceId === workspace.id) {
				void useWorkspaceStore.getState().loadTree();
			}
			if (result.migration) {
				const { copied, skippedConflicts, failed } = result.migration;
				const noticeBase = options.copyFromExternal
					? (skippedConflicts.length > 0
						? t("workspace.locationCopiedFromExternalWithConflictsNotice", { copied, skipped: skippedConflicts.length })
						: t("workspace.locationCopiedFromExternalNotice", { copied }))
					: (skippedConflicts.length > 0
						? t("workspace.locationMigratedWithConflictsNotice", { copied, skipped: skippedConflicts.length })
						: t("workspace.locationMigratedNotice", { copied }));
				const title = failed > 0 ? `${noticeBase}${t("workspace.locationCopyFailedSuffix", { failed })}` : noticeBase;
				pushNotice({ id: "workspace-location-updated", scope: "workspace", tone: failed > 0 ? "warning" : "success", title, duration: 3600 });
			} else {
				pushNotice({ id: "workspace-location-updated", scope: "workspace", tone: "success", title: t("workspace.locationUpdatedNotice"), duration: 2400 });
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
		if (submit.current || busy) return;
		if (!validGeneral()) return;
		submit.current = true;
		setSaving(true);
		setError("");
		try {
			const validLinks = new Set(availableLinks.map((item) => item.id));
			const baseInput = { name: name.trim(), ...(icon ? { icon } : {}), purpose, skillNames, skillScope, linkedWorkspaceIds: links.filter((id) => validLinks.has(id)) };
			const shouldCopy = !workspace && canPickFolder && locationMode === "external" && Boolean(pickedDirectory) && copyFromExternal;
			const saved = workspace
				? await useWorkspacesStore.getState().update(workspace.id, baseInput)
				: await useWorkspacesStore.getState().create(
					canPickFolder && locationMode === "external" && pickedDirectory
						? { ...baseInput, externalPath: pickedDirectory.path, grantToken: pickedDirectory.grantToken, ...(copyFromExternal ? { copyFromExternal: true } : {}) }
						: baseInput,
				);
			if (!workspace) {
				pushNotice({
					tone: "success",
					title: t(shouldCopy ? "workspace.createdCopyNotice" : "workspace.createdNotice", { name: saved.name || baseInput.name }),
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
			const installed = await useSkillsStore.getState().importFromLibrary(skill.name);
			if (!installed?.enabled) throw new Error("Imported skill unavailable");
			setSkills((previous) => [
				...previous.filter((item) => item.name !== skill.name && item.name !== installed.name),
				{ ...installed, status: "ready", importedFrom: skill.name },
			]);
			const resolveName = (item: string) => item === skill.name ? installed.name : item;
			update((form) => ({
				suggestedSkills: form.suggestedSkills.map(resolveName),
				alternativeSkillNames: form.alternativeSkillNames.map(resolveName),
				skillNames: [...new Set([...form.skillNames, installed.name])],
			}));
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

	function resetDraft() {
		setShowInlineAi(false);
		setInlineAiPrompt("");
		setUndo({ drafts, section, description });
		setDrafts(initialDrafts(workspaces));
		setDescription("");
		navigate("ai");
	}

	function undoReset() {
		if (!undo) return;
		setDrafts(undo.drafts);
		setDescription(undo.description);
		navigate(undo.section);
		setUndo(undefined);
	}

	function validGeneral() {
		const missingFolder = !workspace && canPickFolder && locationMode === "external" && !pickedDirectory;
		if (name.trim() && !missingFolder) return true;
		navigate("general");
		if (!name.trim()) requestAnimationFrame(() => nameInputRef.current?.focus());
		setError(!name.trim() ? t("workspace.nameRequired") : t("workspace.locationRequiredError"));
		return false;
	}

	function goToNextStep() {
		if (!nextCreateSection || busy || (section === "general" && !validGeneral())) return;
		navigate(nextCreateSection);
	}

	function applyStarter(prompt: string) {
		setUndo(undefined);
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
	const skillNavMeta = skillScope === "all" ? t("home.skillScopeAll") : t("home.skillCount", { count: totalSelectedSkills });

	return (
		<Dialog
			label={title}
			className={cn(
				"inno-confirm-dialog inno-home-dialog inno-ws-dialog flex flex-col w-[min(760px,100%)] max-h-full overflow-hidden border border-inno-border rounded-2xl text-inno-text shadow-inno-panel",
				section === "ai"
					? "is-intro h-[min(584px,100%)] [background:radial-gradient(ellipse_68%_40%_at_84%_0%,var(--inno-accent-soft),transparent),var(--inno-background)]"
					: "h-[min(680px,100%)] bg-inno-bg",
			)}
			onClose={() => { if (!submit.current && !busy) onClose(); }}
		>
			<header className={cn(
				"inno-home-dialog-header inno-ws-dialog-header flex flex-none items-center justify-between gap-2 flex-nowrap max-[641px]:gap-1 max-[641px]:px-2",
				section === "ai" ? "border-b-0 py-4 px-5" : "border-b border-inno-border py-3 px-4",
			)}>
				{section === "ai" ? (
					<motion.h2 className="flex items-center gap-2 text-base font-semibold"
						initial={direction ? { opacity: 0 } : false} animate={{ opacity: 1 }} transition={stepTransition}>
						<FolderPlus size={20} className="text-[var(--inno-accent)]" />{title}
					</motion.h2>
				) : (
					<>
						{!workspace && <IconButton aria-label={t("home.reviseDescription")} title={t("home.reviseDescription")}
							disabled={busy} onClick={() => navigate("ai")}><ArrowLeft size={18} /></IconButton>}
						<WorkspaceStepNav id={tabsId} section={section} editing={!!workspace} disabled={busy}
							name={name} icon={icon} toneKey={workspace?.id} skillsList={[...skillNames, ...privateSkillNames]} ready={!!name.trim() && (locationMode === "managed" || !!pickedDirectory)}
							skills={skillNavMeta} links={links.length} onChange={navigate} />
					</>
				)}
				<IconButton className="inno-ws-dialog-close flex-none" aria-label={t("common.close")} title={t("common.close")} disabled={busy} onClick={onClose}><X size={16} /></IconButton>
			</header>

			<form className="inno-home-dialog-form flex flex-col flex-1 min-h-0" onSubmit={(event) => {
				event.preventDefault();
				if (busy) return;
				if (section === "ai") generateOrResume();
				else if (nextCreateSection) goToNextStep();
				else void save();
			}}>
				<div
					ref={scrollBodyRef}
					className={cn(
						"inno-ws-main inno-scroll-edge-fade flex flex-col flex-1 min-w-0 min-h-0 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] has-[.inno-ws-catalog]:pt-0 has-[.inno-ws-catalog]:[--inno-scroll-fade-top:0px]",
						section === "ai" ? "px-8 pt-0 pb-3 max-[641px]:p-4" : "py-5 px-8 max-[641px]:p-4",
					)}
					role={section === "ai" ? undefined : "tabpanel"} id={`${tabsId}-panel`}
					aria-labelledby={section === "ai" ? undefined : getTabTriggerId(tabsId, section)}>
					<motion.div className="inno-ws-stage flex flex-col flex-[1_0_auto] min-w-0" key={isGenerating ? "loading" : section}
						initial={!direction ? false : undo ? { opacity: 0, scale: .97 } : { opacity: 0, x: direction * 12 }}
						animate={{ opacity: 1, x: 0, scale: 1 }} transition={stepTransition}>
						{isGenerating ? (
							<div className="inno-home-loading flex-1 min-h-[224px] grid place-content-center justify-items-center gap-3 text-center text-inno-text-muted" role="status">
								<WorkingLogo className="inno-ws-loading-logo w-[56px] h-[42px] text-inno-text" />
								<div className="text-sm font-medium text-[var(--inno-text)]">{t("home.generating")}</div>
								<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.generatingDetail")}</p>
							</div>
						) : section === "ai" ? (
							<div className="inno-ws-describe flex flex-col gap-4">
								<div className="inno-ws-hero flex items-center justify-between gap-3 max-[641px]:mt-3">
									<div className="min-w-0">
										<h3 className="text-xl font-semibold">{t("home.describeHeading")}</h3>
										<p className="mt-1 text-[length:var(--inno-font-size-caption)] text-[var(--inno-text-subtle)]">{t("home.describeHelper")}</p>
									</div>
									<WorkspaceIllustration />
								</div>
								<div className="inno-ws-composer flex flex-col p-4 gap-3 border border-inno-border rounded-2xl bg-inno-surface shadow-[var(--inno-shadow-composer)] focus-within:border-inno-border-strong">
									<Textarea
										ref={describeInputRef}
										aria-label={t("home.description")}
										variant="bare"
										autoFocus
										rows={4}
										maxLength={4000}
										placeholder={t("home.workspacePrompt")}
										className="resize-none text-sm"
										value={description}
										onChange={(event) => { setDescription(event.target.value); setError(""); setUndo(undefined); }}
										onKeyDown={(event) => {
											if (!event.nativeEvent.isComposing && (event.metaKey || event.ctrlKey) && event.key === "Enter" && description.trim()) {
												event.preventDefault();
												generateOrResume();
											}
										}}
									/>
									<div className="inno-ws-describe-meta flex items-center justify-between flex-wrap gap-2 text-inno-text-subtle text-xs">
										<div className="flex items-center gap-1">
											<span className="tabular-nums">{description.length} / 4000</span>
											{description && <IconButton size="xs" aria-label={t("workspace.clearDescription")} onClick={() => applyStarter("")}><X size={14} /></IconButton>}
										</div>
										<Button type="submit" size="md" shape="pill" variant="primary" className="inno-ws-generate-btn px-[18px] bg-[color-mix(in_srgb,var(--inno-accent)_82%,var(--inno-surface))] text-inno-primary-fg shadow-[0_2px_8px_color-mix(in_srgb,var(--inno-accent)_16%,transparent)] enabled:hover:bg-[color-mix(in_srgb,var(--inno-accent)_92%,var(--inno-surface))] enabled:hover:text-inno-primary-fg enabled:hover:shadow-[0_3px_10px_color-mix(in_srgb,var(--inno-accent)_22%,transparent)]" title={t("home.describeShortcut")} disabled={!description.trim() || busy}>
											<Sparkles size={16} />{canResume ? t("workspace.resume") : t("home.generate")}
										</Button>
									</div>
								</div>
								<div className="inno-ws-starters grid gap-2.5">
									<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--inno-text-subtle)]">
										<span>{t("home.starterHeading")}</span>
										{undo && <span role="status" className="flex items-center gap-1">
											{t("workspace.resetDone")}
											<Button variant="ghost" size="xs" onClick={undoReset}>{t("workspace.undoReset")}</Button>
										</span>}
									</div>
									<div className="inno-ws-starter-list grid grid-cols-3 gap-3 max-[641px]:grid-cols-[minmax(0,1fr)] max-[641px]:gap-1.5">
										{starters.map(({ key, icon: Icon }) => (
											<Button key={key} variant="secondary" className="group/ex" title={t(`home.${key}`)} onClick={() => applyStarter(t(`home.${key}`))}>
												<span className="inno-ws-example grid grid-cols-[auto_minmax(0,1fr)_auto] w-full gap-2 items-center py-3 text-start whitespace-normal leading-[1.4]">
													<Icon size={18} strokeWidth={1.65} aria-hidden="true" />
													<span className="font-semibold">{t(`home.${key}Title`)}</span>
													<ArrowUpRight size={15} className="ml-auto text-[var(--inno-text-subtle)] motion-safe:transition-transform motion-safe:duration-[var(--inno-dur-ui)] motion-safe:ease-inno-out motion-safe:group-hover/ex:[transform:translate(2px,-2px)]" />
													<span className="inno-ws-example-hint col-span-full max-[641px]:hidden text-xs text-[var(--inno-text-subtle)]">{t(`home.${key}Hint`)}</span>
												</span>
											</Button>
										))}
									</div>
								</div>
							</div>
						) : section === "general" ? (
							<WorkspaceGeneralSection
								workspace={workspace}
								title={title}
								generatedReview={generatedReview}
								name={name}
								purpose={purpose}
								icon={icon}
								iconAutoAssigned={iconAutoAssigned}
								locationMode={locationMode}
								pickedDirectoryPath={pickedDirectory?.path}
								copyFromExternal={copyFromExternal}
								pin={pin}
								displayedLocationPath={displayedLocationPath}
								canPickFolder={canPickFolder}
								canOpenFolder={canOpenFolder}
								busy={busy}
								nameInputRef={nameInputRef}
								onUpdate={update}
								onClearError={() => setError("")}
								onPickFolderForCreate={() => void pickFolderForCreate()}
								onPickFolderForRebind={() => void pickFolderForRebind()}
								onSwitchToManaged={setPendingLocationChange}
							/>
						) : section === "skills" && detailSkillName ? (
							<WorkspaceSkillDetailSection
								detailSkillName={detailSkillName}
								detailSkill={detailSkill}
								detailBody={detailBody}
								isPrivate={privateSkillSet.has(detailSkillName)}
								isSelected={skillNames.includes(detailSkillName)}
								skillScope={skillScope}
								displayCopies={displayCopies}
								language={language}
								importing={importing}
								busy={busy}
								onBack={() => setDetailSkillName(null)}
								onImport={(skill) => void importSkill(skill)}
								onToggleSelected={() => update({ skillNames: toggle(skillNames, detailSkillName) })}
							/>
						) : section === "skills" ? (
							<WorkspaceSkillsSection
								tabsId={tabsId}
								canRecommendSkills={!generatedReview}
								busy={busy}
								skillScope={skillScope}
								allSkills={allSkills}
								skills={skills}
								privateSkillNames={privateSkillNames}
								selectedPublicCount={selectedPublicSkills.length}
								hasRecommendations={hasRecommendations}
								activeFilter={activeFilter}
								query={query}
								catalogState={catalogState}
								showInlineAi={showInlineAi}
								inlineAiPrompt={inlineAiPrompt}
								inlineAiLoading={inlineAiLoading}
								inlineAiInputRef={inlineAiInputRef}
								skillNames={skillNames}
								suggestedSkills={suggestedSkills}
								alternativeSkillNames={alternativeSkillNames}
								displayCopies={displayCopies}
								language={language}
								importing={importing}
								onShowInlineAiChange={setShowInlineAi}
								onInlineAiPromptChange={setInlineAiPrompt}
								onRunInlineAi={() => void runDraftRequest(inlineAiPrompt, true)}
								onStopGeneration={stopGeneration}
								onScopeChange={(scope) => update({ skillScope: scope, query: "" })}
								onQueryChange={(value) => update({ query: value })}
								onFilterChange={(tab) => update({ skillFilter: tab })}
								onOpenSkillDetail={setDetailSkillName}
								onImportSkill={(skill) => void importSkill(skill)}
								onToggleSkill={(key) => update({ skillNames: toggle(skillNames, key) })}
							/>
						) : (
							<WorkspaceLinks workspaces={availableLinks} selected={links}
								onToggle={(id) => update({ links: toggle(links, id) })} />
						)}
					</motion.div>
					{error ? <p role="alert" className="mt-3 text-sm text-[var(--inno-danger)]">{error}</p> : null}
				</div>

				<footer className={cn(
					"inno-home-dialog-footer inno-ws-dialog-footer flex flex-none flex-wrap items-center justify-between gap-2 border-t border-inno-border [&_.inno-ui-button]:flex-none",
					section === "ai" && "bg-inno-surface-raised",
					!isGenerating && section === "ai" ? "p-0" : "py-3.5 px-6 max-[641px]:p-3",
				)}>
					{isGenerating ? (
						<Button className="ml-auto" shape="pill" onClick={stopGeneration}>{t("common.cancel")}</Button>
					) : section === "ai" ? (
						<Button className="inno-ws-manual-action group/manual w-full h-auto py-5 px-7 max-[641px]:p-4 rounded-none focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:-outline-offset-[3px]" variant="ghost" onClick={() => openDraft("manual")}>
							<span className="inno-ws-manual flex w-full items-center gap-3 whitespace-normal text-start">
								<FolderCog size={18} strokeWidth={1.65} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
								<span className="flex-1">
									<span className="block text-sm font-semibold">{t("workspace.customize")}</span>
									<span className="block text-xs text-[var(--inno-text-subtle)]">{t("workspace.manualHint")}</span>
								</span>
								<ArrowRight size={18} className="motion-safe:transition-transform motion-safe:duration-[var(--inno-dur-ui)] motion-safe:ease-inno-out motion-safe:group-hover/manual:[transform:translateX(4px)]" aria-hidden="true" />
							</span>
						</Button>
					) : workspace ? (
						<WorkspaceEditFooter showLinksSummary={section === "links"} workspaces={availableLinks} selectedLinks={links}
							busy={busy} canSave={Boolean(name.trim())} onToggleLink={(id) => update({ links: toggle(links, id) })}
							onClearLinks={() => update({ links: [] })} onClose={onClose} />
					) : (
						<>
							<Button variant="ghost" shape="pill" disabled={busy} onClick={resetDraft}><RotateCcw size={14} />{t("workspace.resetDraft")}</Button>
							<div className="inno-ws-dialog-footer-right flex items-center justify-end flex-wrap gap-2 ms-auto">
								{nextCreateSection && <Button variant="ghost" shape="pill" disabled={!name.trim() || busy} onClick={() => void save()}>
									{t("workspace.createDirectly")}
								</Button>}
								<Button shape="pill" disabled={busy} onClick={() => navigate(section === "general" ? "ai" : section === "skills" ? "general" : "skills")}>
									<ArrowLeft size={14} />{section === "general" ? t("workspace.backToStart") : t("workspace.prevStep")}
								</Button>
								<Button type="submit" variant="primary" shape="pill" disabled={busy || (section === "general" && !name.trim())}>
									{nextCreateSection ? <>{t("workspace.nextStep")}<ArrowRight size={14} /></> : title}
								</Button>
							</div>
						</>
					)}
				</footer>
			</form>

			{!workspace && pendingCreateDirectory ? (
				<WorkspaceFolderPickDialog path={pendingCreateDirectory.path} busy={busy}
					onCancel={() => setPendingCreateDirectory(null)}
					onConfirmCopy={() => confirmCreateDirectory(true)}
					onConfirmBind={() => confirmCreateDirectory(false)} />
			) : null}
			{workspace && pendingLocationChange ? (
				<WorkspaceLocationConfirmDialog change={pendingLocationChange}
					isCurrentlyExternal={Boolean(locationInfo?.isExternal)} hasFiles={Boolean(locationInfo?.hasFiles)}
					busy={changingLocation} onCancel={() => setPendingLocationChange(null)}
					onConfirm={(options) => void confirmLocationChange(options)} />
			) : null}
		</Dialog>
	);
}
