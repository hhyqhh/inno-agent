import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import { motion } from "motion/react";
import {
	ArrowLeft, ArrowRight, ArrowUpRight, BookOpenText, FolderCog, FolderOpen, FolderPlus,
	NotebookPen, Plus, RotateCcw, Sparkles, Terminal, X,
} from "lucide-react";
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
import { useSkillsStore } from "../../stores/skills-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import {
	Button,
	Checkbox,
	cn,
	Dialog,
	IconButton,
	Input,
	pushNotice,
	SegmentedControl,
	Spinner,
	Textarea,
	Tooltip,
	useScrollEdgeFade,
	getTabTriggerId,
	Tabs,
	useUITransition,
	WorkingLogo,
} from "../ui/index.js";
import { ChoiceSearch, SkillChoice, WorkspaceLinks } from "./WorkspaceChoices.js";
import { WorkspaceIconPicker } from "./WorkspaceIconPicker.js";
import { suggestWorkspaceIcon } from "./workspace-icons.js";
import {
	WorkspaceEditFooter,
	WorkspaceFolderPickDialog,
	WorkspaceIllustration,
	WorkspaceLocation,
	WorkspaceLocationConfirmDialog,
	WorkspaceStepNav,
	workspaceSteps,
	type LocationMode,
	type PendingLocationChange,
	type WorkspaceStep,
} from "./WorkspaceSetup.js";

type NavSection = "ai" | WorkspaceStep;
type SkillFilter = "all" | "selected" | "recommended" | "ready" | "library";
type Skill = Pick<SkillInfo, "name" | "description" | "category"> & {
	status: "ready" | "disabled" | "library";
	importedFrom?: string;
};

const starters = [
	{ key: "starterLesson", icon: NotebookPen },
	{ key: "starterPaper", icon: BookOpenText },
	{ key: "starterCoding", icon: Terminal },
] as const;

function initialForm(workspaces: WorkspaceMeta[], workspace?: WorkspaceMeta, initialName?: string) {
	const autoIcon = suggestWorkspaceIcon(workspaces.filter((item) => !item.isTemp && !item.id.startsWith("channel-")).map((item) => item.icon));
	return {
		name: workspace?.name ?? initialName?.trim() ?? "",
		// Keep legacy workspaces without an explicit `icon` unset so edits never overwrite their original icon unless changed.
		icon: workspace ? workspace.icon : autoIcon,
		iconAutoAssigned: !workspace?.icon,
		purpose: workspace?.purpose ?? "",
		skillNames: workspace?.skillNames ?? [],
		skillScope: workspace ? resolveEffectiveWorkspaceSkillScope(workspace) : "all" as WorkspaceSkillScope,
		links: workspace?.linkedWorkspaceIds ?? [],
		pin: !workspace,
		locationMode: (workspace?.externalPath ? "external" : "managed") as LocationMode,
		pickedDirectory: null as { path: string; grantToken: string } | null,
		copyFromExternal: false,
		suggestedSkills: [] as string[],
		alternativeSkillNames: [] as string[],
		skillFilter: "all" as SkillFilter,
		query: "",
	};
}

type Form = ReturnType<typeof initialForm>;
type Drafts = { active: "manual" | "generated"; manual: Form; generated: Form; prompt: string };

function initialDrafts(workspaces: WorkspaceMeta[], workspace?: WorkspaceMeta, initialName?: string): Drafts {
	return { active: "manual", manual: initialForm(workspaces, workspace, initialName), generated: initialForm(workspaces), prompt: "" };
}

function folderBaseName(dirPath: string): string {
	const cleaned = dirPath.replace(/[\\/]+$/, "");
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? "";
}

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

	// Recommendations used to send both scopes through the same checkbox list.
	// "All" follows enabled global skills, irrespective of the saved selection or AI filter.
	const catalog = section === "skills" && !detailSkillName
		? skills.filter((skill) => !privateSkillSet.has(skill.name) && (!allSkills || skill.status === "ready"))
		: [];
	const term = query.trim().toLowerCase();
	const matches = (key: string, skill?: Skill) => {
		if (!term) return true;
		const copy = displayCopies[key];
		return [key, skill?.category, skill?.description, getFriendlySkillName(key, language, copy),
			getFriendlySkillDescription(key, language, copy)].some((text) => text?.toLowerCase().includes(term));
	};
	const visiblePrivate = privateSkillNames.filter((key) => matches(key));
	const visibleSkills = catalog.filter((skill) => {
		if (!allSkills) {
			if (activeFilter === "selected" && !skillNames.includes(skill.name)) return false;
			if (activeFilter === "recommended" && !suggestedSkills.includes(skill.name) && !alternativeSkillNames.includes(skill.name)) return false;
			if (activeFilter === "ready" && skill.status === "library") return false;
			if (activeFilter === "library" && skill.status !== "library") return false;
		}
		return matches(skill.name, skill);
	}).sort((a, b) => {
		// Keep item order stable when toggling checkboxes so rows never jump mid-click.
		const rank = (item: Skill) => suggestedSkills.includes(item.name) ? 2 : alternativeSkillNames.includes(item.name) ? 1 : 0;
		return (!allSkills && rank(b) - rank(a)) || a.name.localeCompare(b.name);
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
			if (!workspace) {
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
				update({ ...recommendations, skillScope: "selected" });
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
	const filters: SkillFilter[] = hasRecommendations ? ["recommended", "all", "selected", "ready", "library"] : ["all", "selected", "ready", "library"];
	const skillFilterLabel = (tab: SkillFilter) => {
		if (tab === "recommended") return t("home.skillFilterRecommended");
		if (tab === "selected") return `${t("workspace.skillFilterSelected")} (${selectedPublicSkills.length})`;
		if (tab === "ready") return t("home.skillFilterReady");
		if (tab === "library") return t("home.skillFilterLibrary");
		return t("home.skillFilterAll");
	};

	const wsBadge =
		"inno-ws-badge inline-flex items-center min-h-[20px] [html[data-ui-scale=compact]_&]:min-h-[18px] px-1.5 rounded bg-inno-surface-muted text-inno-text-subtle text-inno-micro leading-[1.2] whitespace-nowrap";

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
							<div className="inno-ws-pane flex flex-col gap-4 min-w-0">
								<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
									<h3 className="text-lg font-semibold">{workspace ? title : t("workspace.navGeneral")}</h3>
									{generatedReview && <span role="status" className="flex items-center gap-1 text-xs text-[var(--inno-accent)]">
										<Sparkles size={14} /><span>{t("home.reviewBannerTitle")}</span> · {t("home.reviewBannerBody")}
									</span>}
								</div>
								<label className="inno-ws-field flex flex-col gap-1.5">
									<span className="text-sm font-medium text-[var(--inno-text)]">
										{t("home.name")}<span className="inno-ws-required text-inno-danger ms-0.5" aria-hidden="true">*</span>
									</span>
									<Input ref={nameInputRef} className="h-9 rounded-lg px-3 text-sm" value={name} maxLength={120} placeholder={t("home.namePlaceholder")} onChange={(event) => update({ name: event.target.value })} required />
								</label>

								<label className="inno-ws-field flex flex-col gap-1.5">
									<span className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
										<span className="text-sm font-medium text-[var(--inno-text)]">{t("home.purpose")}</span>
										<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.optional")}</span>
									</span>
									<Textarea className="resize-none rounded-lg px-3 py-2 text-sm" rows={2} maxLength={2000} placeholder={t("home.purposePlaceholder")} value={purpose} onChange={(event) => update({ purpose: event.target.value })} />
								</label>

								<WorkspaceIconPicker value={icon} autoAssigned={iconAutoAssigned} disabled={busy} onChange={(next) => update({ icon: next, iconAutoAssigned: false })} />

								{!workspace ? <>
									<WorkspaceLocation mode={locationMode} name={name} path={pickedDirectory?.path} copyFromExternal={copyFromExternal}
										canPick={canPickFolder} disabled={busy} onChoose={pickFolderForCreate}
										onModeChange={(mode) => { setError(""); update({ locationMode: mode }); }} />
									<label className="inno-ws-pin-label inline-flex items-center gap-2 text-inno-text-muted cursor-pointer select-none w-fit text-sm">
										<Checkbox checked={pin} onChange={(event) => update({ pin: event.target.checked })} />
										<span>{t("home.pin")}</span>
									</label>
								</> : canPickFolder || canOpenFolder ? (
									<div className="inno-ws-field flex flex-col gap-1.5">
										<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
											<span className="text-sm font-medium">{t("workspace.locationTitle")}</span>
											<span className="text-xs text-[var(--inno-text-subtle)]">
												{locationMode === "external" ? t("workspace.locationBadgeExternal") : t("workspace.locationBadgeManaged")}
											</span>
										</div>
										<div className="inno-ws-location-summary flex items-center gap-3 min-h-[76px] rounded-xl border border-inno-border bg-inno-surface px-4 py-3 max-[641px]:flex-wrap max-[641px]:p-3">
											<WorkspaceIllustration kind={locationMode} selected={Boolean(displayedLocationPath)} />
											<div className="min-w-0 flex-1">
												<div className="truncate text-sm font-medium text-[var(--inno-text)]">
													{folderBaseName(displayedLocationPath) || workspace.name}
												</div>
												<Tooltip label={displayedLocationPath} tier="passive" onlyWhenTruncated disabled={!displayedLocationPath}>
													<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
														{displayedLocationPath}
													</div>
												</Tooltip>
											</div>
											<div className="flex shrink-0 items-center gap-1.5 max-[641px]:flex-wrap max-[641px]:max-w-full">
												{canOpenFolder ? (
													<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => void getDesktopBridge()?.openWorkspaceFolder?.(workspace.id)}>
														<FolderOpen size={14} aria-hidden="true" />
														<span>{t("workspace.openFolder")}</span>
													</Button>
												) : null}
												{canPickFolder ? (
													<Button variant="secondary" size="xs" shape="pill" disabled={busy} onClick={() => void pickFolderForRebind()}>
														{t("workspace.changeLocation")}
													</Button>
												) : null}
												{canPickFolder && locationMode === "external" ? (
													<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => setPendingLocationChange({ kind: "managed" })}>
														{t("workspace.switchToManaged")}
													</Button>
												) : null}
											</div>
										</div>
									</div>
								) : null}
							</div>
						) : section === "skills" && detailSkillName ? (
							(() => {
								const isPrivateDetail = privateSkillSet.has(detailSkillName);
								const displayCopy = displayCopies[detailSkillName];
								const friendlyName = getFriendlySkillName(detailSkillName, language, displayCopy);
								const friendlyDesc = getFriendlySkillDescription(detailSkillName, language, displayCopy) || detailSkill?.description || "";
								const isLibraryDetail = detailSkill?.status === "library";
								const isDisabledDetail = detailSkill?.status === "disabled";
								const isSelectedDetail = skillNames.includes(detailSkillName);
								return (
									<div className="inno-ws-skill-detail flex flex-col gap-3.5 min-w-0">
										<div className="inno-ws-skill-detail-nav flex items-center -ms-2">
											<Button variant="ghost" size="xs" onClick={() => setDetailSkillName(null)}>
												<ArrowLeft size={14} />{t("workspace.backToSkills")}
											</Button>
										</div>

										<div className="inno-ws-skill-detail-head flex items-center gap-3.5 min-w-0">
											<SkillBadge name={detailSkillName} category={detailSkill?.category} size="lg" />
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-center gap-2">
													<h3 className="text-base font-semibold text-[var(--inno-text)]">{friendlyName}</h3>
													{isPrivateDetail ? <span className={cn(wsBadge, "inno-ws-badge--accent bg-inno-accent-soft text-inno-accent font-medium text-xs")}>{t("home.privateSkill")}</span> : null}
													{isDisabledDetail ? <span className={cn(wsBadge, "text-xs")}>{t("home.disabledSkill")}</span> : null}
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
														onClick={() => update({ skillNames: toggle(skillNames, detailSkillName) })}
													>
														{isSelectedDetail ? t("workspace.skillRemoveFromWorkspace") : t("workspace.skillAddToWorkspace")}
													</Button>
												) : (
													<span className={cn(wsBadge, "text-xs")}>{t("workspace.skillEnabledBadge")}</span>
												)
											) : null}
										</div>

										{friendlyDesc ? (
											<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">{friendlyDesc}</p>
										) : null}

										<div className="inno-ws-skill-detail-doc border-t border-inno-border pt-3 min-w-0">
											{detailBody.status === "loading" ? (
												<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-sm"><WorkingLogo className="mx-auto" /></div>
											) : detailBody.status === "error" ? (
												<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-xs">{t("workspace.skillDetailLoadError")}</div>
											) : detailBody.content ? (
												<pre className="inno-ws-skill-detail-pre m-0 whitespace-pre-wrap break-words font-[inherit] leading-[1.65] text-inno-text-muted text-xs">{detailBody.content}</pre>
											) : (
												<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-xs">{t("workspace.skillDetailEmpty")}</div>
											)}
										</div>
									</div>
								);
							})()
						) : section === "skills" ? (
							<div className="inno-ws-catalog grid min-w-0 grid-cols-[minmax(0,1fr)]">
								<div className="inno-ws-catalog-top sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)] gap-2 pt-5 pb-4 bg-inno-bg max-[641px]:py-3 max-[641px]:static [@media(max-height:580px)]:static">
									<div className="inno-ws-pane-header flex items-center justify-between gap-3 flex-wrap">
										<div className="flex items-center gap-2">
											<h3 className="text-lg font-semibold">{t("workspace.navSkills")}</h3>
											{workspace && !showInlineAi && (
												<Button variant="ghost" size="xs" disabled={busy} onClick={() => setShowInlineAi(true)}>
													<Sparkles size={13} />{t("home.aiRecommendSkills")}
												</Button>
											)}
										</div>
										<SegmentedControl<WorkspaceSkillScope>
											value={skillScope} disabled={busy}
											ariaLabel={t("home.skillScopeLabel")}
											onValueChange={(scope) => update({ skillScope: scope, query: "" })}
											items={[
												{ value: "all", label: t("home.skillScopeAll") },
												{ value: "selected", label: t("home.skillScopeSelected") },
											]}
										/>
									</div>
									<p className="text-xs text-[var(--inno-text-subtle)]" role="status">
										{allSkills ? t("home.scopeAllHint", { count: catalog.length }) :
											t("home.scopeSelectedHint", { count: selectedPublicSkills.length })}
										{privateSkillNames.length > 0 && t("home.scopePrivateHint", { count: privateSkillNames.length })}
									</p>
									{workspace && showInlineAi && (
										<div className="inno-ws-ai-inline flex flex-col gap-2 p-3 border border-inno-border rounded-lg bg-inno-surface-muted">
											<div className="inno-ws-ai-inline-row flex items-center gap-2 [&>.inno-ui-button]:flex-none">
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
									<div className="inno-ws-skill-controls flex items-center gap-2.5 flex-wrap">
										<ChoiceSearch className="flex-[1_1_200px] min-w-0" value={query} label={t("home.searchSkills")} onChange={(value) => update({ query: value })} />
										{!allSkills && <Tabs<SkillFilter> id={`${tabsId}-filter`} variant="pill" size="compact"
											className="inno-ws-filter-tabs flex items-center gap-1 flex-wrap" ariaLabel={t("home.skills")}
											value={activeFilter} onValueChange={(tab) => update({ skillFilter: tab })}
											items={filters.map((value) => ({ value, label: skillFilterLabel(value) }))} />}
									</div>
								</div>
								{catalogState === "partial" && <p className="text-xs text-[var(--inno-warning)]">{t("home.partialSkills")}</p>}
								<div className={allSkills
									? "inno-ws-card-grid grid grid-cols-2 max-[641px]:grid-cols-[minmax(0,1fr)] content-start gap-2.5"
									: "inno-ws-selection-list grid grid-cols-[minmax(0,1fr)] gap-1.5"
								}
									role={allSkills ? undefined : "tabpanel"} id={`${tabsId}-filter-panel`}
									aria-labelledby={allSkills ? undefined : getTabTriggerId(`${tabsId}-filter`, activeFilter)}>
									{visiblePrivate.map((key) => (
										<SkillChoice key={key} name={key} status="private" busy={busy} importing={false}
											label={getFriendlySkillName(key, language, displayCopies[key])}
											description={t("workspace.skillEnabledBadge")} checked={false}
											onDetails={() => setDetailSkillName(key)} />
									))}
									{visibleSkills.map((skill) => {
										const key = skill.name;
										const copy = displayCopies[key];
										const recommendation = suggestedSkills.includes(key) ? "recommended"
											: alternativeSkillNames.includes(key) ? "alternative" : undefined;
										return (
											<SkillChoice key={key} name={key} category={skill.category} status={skill.status}
												label={getFriendlySkillName(key, language, copy)}
												description={getFriendlySkillDescription(key, language, copy) || skill.description}
												recommendation={allSkills ? undefined : recommendation}
												checked={skillNames.includes(key)} busy={busy} importing={importing === key}
												onDetails={() => setDetailSkillName(key)}
												onImport={() => void importSkill(skill)}
												onToggle={allSkills ? undefined : () => update({ skillNames: toggle(skillNames, key) })} />
										);
									})}
									{!visibleSkills.length && <div className="inno-ws-empty flex flex-col col-span-full gap-3 items-center justify-center py-8 px-3 text-inno-text-subtle text-inno-caption" role="status">
										{catalogState === "loading" ? <><WorkingLogo />{t("home.loadingSkills")}</>
											: !term && !allSkills && activeFilter === "selected" ? t("home.noneChecked")
											: allSkills && !term ? t("home.noneEnabled") : t("home.noMatchingSkills")}
									</div>}
								</div>
							</div>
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
