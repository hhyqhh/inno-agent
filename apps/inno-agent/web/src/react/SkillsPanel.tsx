import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Upload, ChevronRight, X, Search, Puzzle, WandSparkles, ChevronDown, ArrowUpDown, Plus, EyeOff } from "lucide-react";
import { skillsStore } from "../stores/skills-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import {
	buildWorkspaceSkillToggleUpdate,
	getSkillWorkspaceUsages,
	resolveEffectiveWorkspaceSkillScope,
} from "../utils/workspace-skills.js";
import { SkillWorkspacesDialog } from "./skills/SkillWorkspacesDialog.js";
import { appStore } from "../stores/app-store.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import type { SkillInfo, SkillLibraryItem } from "../types/skills.js";
import { groupByCategory, matchesQuery } from "../utils/category-grouping.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../i18n/skill-descriptions.js";
import { useStoreSnapshot } from "./hooks.js";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	hasOpenModalDialog,
	IconButton,
	Input,
	pushNotice,
	SkillsBodySkeleton,
	TabPanel,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
} from "./ui/index.js";
import { InstalledSkillRow, LibrarySkillRow } from "./skills/SkillRow.js";
import { FeaturedSkillsShowcase } from "./skills/FeaturedSkillsShowcase.js";
import { SkillDetailModal } from "./skills/SkillDetailModal.js";
import { SkillDetailView } from "./skills/SkillDetailView.js";
import { SkillScenarioModal } from "./skills/SkillScenarioModal.js";

/* ---------- Main SkillsPanel ---------- */

type SkillsTab = "mine" | "library";
type LibrarySort = "default" | "name";

const ALL_VIEW_GROUP_LIMIT = 6;
const FEATURED_COUNT = 3;

function shuffleArray<T>(items: T[]): T[] {
	const copy = [...items];
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[copy[i], copy[j]] = [copy[j], copy[i]];
	}
	return copy;
}

/**
 * Picks 3 featured skill names, preferring items from distinct categories
 * and avoiding the previous batch when shuffling.
 */
function pickFeaturedNames(library: SkillLibraryItem[], exclude: Set<string>, randomize: boolean): string[] {
	if (library.length < 6) return [];
	const candidates = library.filter((item) => !exclude.has(item.name));
	const primaryPool = randomize ? shuffleArray(candidates) : candidates;
	const fallbackPool = randomize ? shuffleArray(library) : library;

	const picked: SkillLibraryItem[] = [];
	const usedNames = new Set<string>();
	const usedCategories = new Set<string>();

	const takePass = (pool: SkillLibraryItem[], requireDistinctCategory: boolean) => {
		for (const item of pool) {
			if (picked.length >= FEATURED_COUNT) return;
			if (usedNames.has(item.name)) continue;
			const cat = item.category?.trim() ?? "";
			if (requireDistinctCategory && usedCategories.has(cat)) continue;
			picked.push(item);
			usedNames.add(item.name);
			usedCategories.add(cat);
		}
	};

	takePass(primaryPool, true);
	takePass(primaryPool, false);
	takePass(fallbackPool, true);
	takePass(fallbackPool, false);

	return picked.map((item) => item.name);
}

export function SkillsPanel() {
	const { t, i18n } = useTranslation();
	const uploadRef = useRef<HTMLInputElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const state = useStoreSnapshot(skillsStore, () => ({
		skills: skillsStore.skills,
		displayCopies: skillsStore.displayCopies,
		selectedSkill: skillsStore.selectedSkill,
		previewSkill: skillsStore.previewSkill,
		isLoading: skillsStore.isLoading,
		isUploading: skillsStore.isUploading,
		error: skillsStore.error,
		library: skillsStore.library,
		isLoadingLibrary: skillsStore.isLoadingLibrary,
		libraryError: skillsStore.libraryError,
		importing: skillsStore.importing,
		notice: skillsStore.notice,
	}));
	const workspaces = useStoreSnapshot(workspacesStore, () => workspacesStore.workspaces);
	const [savingWorkspaceKeys, setSavingWorkspaceKeys] = useState<Set<string>>(() => new Set());

	const assignableWorkspaces = useMemo(
		() => workspaces.filter((ws) => !ws.isTemp && !ws.id.startsWith("channel-")),
		[workspaces],
	);

	useEffect(() => {
		if (workspacesStore.workspaces.length === 0) {
			void workspacesStore.load();
		}
	}, []);

	const handleToggleSkillWorkspace = useCallback(async (skillName: string, workspace: WorkspaceMeta, assign: boolean) => {
		const key = `${skillName}:${workspace.id}`;
		setSavingWorkspaceKeys((prev) => new Set(prev).add(key));
		try {
			await workspacesStore.update(workspace.id, buildWorkspaceSkillToggleUpdate(workspace, skillName, assign));
		} catch (err) {
			pushNotice({
				id: `skills-workspace-toggle-error:${key}`,
				tone: "danger",
				title: err instanceof Error && err.message ? err.message : t("home.saveError"),
				duration: 4000,
			});
		} finally {
			setSavingWorkspaceKeys((prev) => {
				const next = new Set(prev);
				next.delete(key);
				return next;
			});
		}
	}, [t]);

	// Default to the first tab ("library") so opening the Skills Warehouse lands on the library instead of "My Skills".
	const [tab, setTab] = useState<SkillsTab>("library");
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
	const [librarySort, setLibrarySort] = useState<LibrarySort>("default");
	const [hideInstalled, setHideInstalled] = useState(false);
	const [featuredNames, setFeaturedNames] = useState<string[]>([]);
	const [isStartingGenerator, setIsStartingGenerator] = useState(false);
	const [previewLibraryName, setPreviewLibraryName] = useState<string | null>(null);
	const [scenarioSkillName, setScenarioSkillName] = useState<string | null>(null);
	const [managingWorkspacesSkillName, setManagingWorkspacesSkillName] = useState<string | null>(null);
	const [pendingUpdateSkillName, setPendingUpdateSkillName] = useState<string | null>(null);
	const [pendingDeleteName, setPendingDeleteName] = useState<string | null>(null);

	useEffect(() => {
		void skillsStore.load();
	}, []);

	useEffect(() => {
		// Clear sticky detail/preview state only when actually navigating away from
		// the Skills page (not during React StrictMode dev remounts on the same page).
		const mountedOnSkillsPage = appStore.page === "skills";
		return () => {
			if (mountedOnSkillsPage && appStore.page !== "skills") {
				if (skillsStore.selectedSkill !== null) skillsStore.deselectSkill();
				skillsStore.clearSkillPreview();
			}
		};
	}, []);

	useEffect(() => {
		if (tab === "library") void skillsStore.loadLibrary();
	}, [tab]);

	useEffect(() => {
		if (searchOpen) searchInputRef.current?.focus();
	}, [searchOpen]);

	useEffect(() => {
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
			if (hasOpenModalDialog()) return;
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
			event.preventDefault();
			setSearchOpen(true);
			requestAnimationFrame(() => searchInputRef.current?.focus());
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, []);

	useEffect(() => {
		if (!state.notice) return;
		pushNotice({
			id: `skills-import:${state.notice}`,
			tone: "success",
			title: t("skills.importDone", { name: state.notice }),
			duration: 3500,
		});
	}, [state.notice, t]);

	function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
		const file = event.target.files?.[0];
		if (!file) return;
		void skillsStore.upload(file);
		event.target.value = "";
	}

	async function startSkillGenerator() {
		if (isStartingGenerator || chatStore.isSending) return;
		setIsStartingGenerator(true);
		try {
			if (!sessionsStore.currentSessionId) await sessionsStore.createSessionWith();
			if (!sessionsStore.currentSessionId) return;
			appStore.setPage("chat");
			void chatStore.send("/skill-create");
		} finally {
			setIsStartingGenerator(false);
		}
	}

	async function launchSkillInChat(skillName: string, prompt: string | null, workspaceId: string | null) {
		if (chatStore.isSending) return;
		const targetWorkspace = workspaceId ? workspaces.find((ws) => ws.id === workspaceId) ?? null : null;
		if (
			targetWorkspace &&
			!targetWorkspace.privateSkillNames?.includes(skillName) &&
			!targetWorkspace.skillNames?.includes(skillName) &&
			resolveEffectiveWorkspaceSkillScope(targetWorkspace) === "selected"
		) {
			try {
				await workspacesStore.update(
					targetWorkspace.id,
					buildWorkspaceSkillToggleUpdate(targetWorkspace, skillName, true),
				);
			} catch (err) {
				pushNotice({
					id: `skills-launch-assign-error:${targetWorkspace.id}:${skillName}`,
					tone: "danger",
					title: err instanceof Error && err.message ? err.message : t("home.saveError"),
					duration: 4000,
				});
				return;
			}
		}
		const prefill = prompt ? `/skill:${skillName} ${prompt}` : `/skill:${skillName} `;
		chatStore.setPendingComposerDraft(prefill);
		if (workspaceId) {
			sessionsStore.beginNewSessionIn(workspaceId);
		} else {
			sessionsStore.beginNewSession();
		}
		appStore.setPage("chat");
	}

	const activeSkill = state.selectedSkill ? state.skills.find((s) => s.name === state.selectedSkill) : null;
	// Prefer the locally installed skill when opening an already-installed item
	// from the Library tab so SKILL.md loads from disk instead of re-fetching remotely.
	const previewTargetName = previewLibraryName ?? state.previewSkill;
	const previewInstalledSkill = previewTargetName
		? state.skills.find((s) => s.name === previewTargetName) ?? null
		: null;
	const previewLibraryItem = previewTargetName && !previewInstalledSkill
		? state.library.find((s) => s.name === previewTargetName) ?? null
		: null;
	const scenarioSkill = scenarioSkillName ? state.skills.find((s) => s.name === scenarioSkillName) ?? null : null;
	const pendingDeleteSkill = pendingDeleteName ? state.skills.find((s) => s.name === pendingDeleteName) ?? null : null;

	const installedNames = useMemo(() => new Set(state.skills.map((s) => s.name)), [state.skills]);
	const libraryByName = useMemo(() => new Map(state.library.map((item) => [item.name, item])), [state.library]);
	const hasInstalledInLibrary = useMemo(() => state.library.some((item) => item.installed), [state.library]);
	const pendingUpdateSkill = pendingUpdateSkillName ? state.skills.find((s) => s.name === pendingUpdateSkillName) ?? null : null;

	const requestSkillUpdate = useCallback((skillName: string) => {
		const libItem = libraryByName.get(skillName);
		if (libItem?.localModified) {
			setPendingUpdateSkillName(skillName);
			return;
		}
		void skillsStore.importFromLibrary(skillName);
	}, [libraryByName]);

	useEffect(() => {
		if (state.library.length < 6) {
			setFeaturedNames([]);
			return;
		}
		setFeaturedNames((prev) => {
			const available = new Set(state.library.map((item) => item.name));
			const validPrev = prev.filter((name) => available.has(name));
			if (validPrev.length === FEATURED_COUNT) return prev;
			return pickFeaturedNames(state.library, new Set(), false);
		});
	}, [state.library]);

	const featuredEntries = useMemo(() => {
		if (featuredNames.length < FEATURED_COUNT) return [];
		const byName = new Map(state.library.map((item) => [item.name, item]));
		const uncategorized = t("skills.uncategorized");
		return featuredNames
			.map((name) => byName.get(name))
			.filter((item): item is SkillLibraryItem => Boolean(item))
			.map((item) => {
				const cat = item.category?.trim() || uncategorized;
				return {
					item,
					category: cat,
					categoryLabel: cat === uncategorized ? cat : t(`categories.${cat}`, cat),
				};
			});
	}, [featuredNames, state.library, t]);

	function handleShuffleFeatured() {
		setFeaturedNames((prev) => pickFeaturedNames(state.library, new Set(prev), true));
	}

	const uncategorizedLabel = t("skills.uncategorized");
	const sourceItems = useMemo<(SkillInfo | SkillLibraryItem)[]>(() => {
		if (tab === "library") {
			const filtered = hideInstalled ? state.library.filter((item) => !item.installed) : state.library;
			if (librarySort === "name") {
				return [...filtered].sort((a, b) =>
					getFriendlySkillName(a.name, i18n.language, state.displayCopies[a.name]).localeCompare(
						getFriendlySkillName(b.name, i18n.language, state.displayCopies[b.name]),
						i18n.language,
					),
				);
			}
			return filtered;
		}
		return state.skills;
	}, [tab, state.skills, state.library, librarySort, hideInstalled, i18n.language, state.displayCopies]);

	const groups = useMemo(
		() => groupByCategory(
			sourceItems.filter((s) => matchesQuery(
				{
					...s,
					name: `${s.name} ${getFriendlySkillName(s.name, i18n.language, state.displayCopies[s.name])}`,
					description: getFriendlySkillDescription(s.name, i18n.language, state.displayCopies[s.name]),
				},
				query,
				s.category ? t(`categories.${s.category}`, s.category) : undefined,
			)),
			uncategorizedLabel,
		),
		[sourceItems, query, uncategorizedLabel, t, i18n.language, state.displayCopies],
	);
	const visibleGroups = useMemo(
		() => (categoryFilter ? groups.filter(([cat]) => cat === categoryFilter) : groups),
		[groups, categoryFilter],
	);
	const totalMatched = useMemo(() => groups.reduce((sum, [, items]) => sum + items.length, 0), [groups]);

	function switchTab(next: SkillsTab) {
		setTab(next);
		setCategoryFilter(null);
	}

	// Dedicated editorial studio view when opened from modal ("文件与源码") or deep-linked via store
	if (activeSkill) {
		return (
			<div className="inno-skill-detail-canvas flex h-full w-full min-h-0 flex-col overflow-hidden">
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<SkillDetailView
						skill={activeSkill}
						displayCopy={state.displayCopies[activeSkill.name]}
						hasUpdate={Boolean(libraryByName.get(activeSkill.name)?.hasUpdate)}
						remoteVersion={libraryByName.get(activeSkill.name)?.remoteVersion}
						isUpdating={state.importing.has(activeSkill.name)}
						workspaceUsages={getSkillWorkspaceUsages(activeSkill.name, workspaces)}
						onManageWorkspaces={() => setManagingWorkspacesSkillName(activeSkill.name)}
						onUpdate={() => requestSkillUpdate(activeSkill.name)}
						onBack={() => skillsStore.deselectSkill()}
						onUse={() => setScenarioSkillName(activeSkill.name)}
						onRequestDelete={() => setPendingDeleteName(activeSkill.name)}
					/>
				</div>
				<SkillScenarioModal
					skill={scenarioSkill}
					displayCopy={scenarioSkill ? state.displayCopies[scenarioSkill.name] : undefined}
					workspaces={assignableWorkspaces}
					defaultWorkspaceId={workspaceStore.activeWorkspaceId}
					onClose={() => setScenarioSkillName(null)}
					onConfirm={(prompt, workspaceId) => {
						if (!scenarioSkill) return;
						const name = scenarioSkill.name;
						setScenarioSkillName(null);
						void launchSkillInChat(name, prompt, workspaceId);
					}}
				/>
				<SkillWorkspacesDialog
					skillName={managingWorkspacesSkillName}
					displayCopy={managingWorkspacesSkillName ? state.displayCopies[managingWorkspacesSkillName] : undefined}
					workspaces={assignableWorkspaces}
					savingKeys={savingWorkspaceKeys}
					onToggleWorkspace={(ws, assign) => {
						if (!managingWorkspacesSkillName) return;
						void handleToggleSkillWorkspace(managingWorkspacesSkillName, ws, assign);
					}}
					onClose={() => setManagingWorkspacesSkillName(null)}
				/>
				{pendingUpdateSkill ? (
					<Dialog
						label={t("skills.updateConfirmTitle", "覆盖更新技能")}
						onClose={() => setPendingUpdateSkillName(null)}
						className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
					>
						<h3 className="text-base font-semibold text-[var(--inno-text)]">
							{t("skills.updateConfirmTitle", "覆盖更新技能")}
						</h3>
						<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
							{t("skills.updateConfirmDesc", {
								name: getFriendlySkillName(pendingUpdateSkill.name, i18n.language, state.displayCopies[pendingUpdateSkill.name]),
								defaultValue: `检测到「${getFriendlySkillName(pendingUpdateSkill.name, i18n.language, state.displayCopies[pendingUpdateSkill.name])}」的本地文件可能已被修改，更新为上游版本将会覆盖本地改动，确定继续吗？`,
							})}
						</p>
						<div className="mt-5 flex items-center justify-end gap-2">
							<Button variant="secondary" size="sm" shape="pill" onClick={() => setPendingUpdateSkillName(null)}>
								{t("common.cancel", "取消")}
							</Button>
							<Button
								variant="primary"
								size="sm"
								shape="pill"
								onClick={() => {
									const name = pendingUpdateSkill.name;
									setPendingUpdateSkillName(null);
									void skillsStore.importFromLibrary(name);
								}}
							>
								{t("skills.confirmUpdate", "覆盖更新")}
							</Button>
						</div>
					</Dialog>
				) : null}
				{pendingDeleteSkill ? (
					<Dialog
						label={t("skills.deleteConfirmTitle", "删除技能")}
						onClose={() => setPendingDeleteName(null)}
						className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
					>
						<h3 className="text-base font-semibold text-[var(--inno-text)]">
							{t("skills.deleteConfirmTitle", "删除技能")}
						</h3>
						<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
							{t("skills.deleteConfirmDesc", {
								name: getFriendlySkillName(pendingDeleteSkill.name, i18n.language, state.displayCopies[pendingDeleteSkill.name]),
								defaultValue: `确定要删除「${getFriendlySkillName(pendingDeleteSkill.name, i18n.language, state.displayCopies[pendingDeleteSkill.name])}」吗？删除后将移除本地技能文件且无法撤销。`,
							})}
						</p>
						<div className="mt-5 flex items-center justify-end gap-2">
							<Button variant="secondary" size="sm" shape="pill" onClick={() => setPendingDeleteName(null)}>
								{t("common.cancel", "取消")}
							</Button>
							<Button
								variant="danger"
								size="sm"
								shape="pill"
								onClick={() => {
									const name = pendingDeleteSkill.name;
									setPendingDeleteName(null);
									void skillsStore.remove(name);
									skillsStore.deselectSkill();
								}}
							>
								{t("common.delete", "删除")}
							</Button>
						</div>
					</Dialog>
				) : null}
			</div>
		);
	}

	const isLibraryTab = tab === "library";
	const isEmptySource = isLibraryTab ? state.library.length === 0 : state.skills.length === 0;

	return (
		<div className={`skills-panel-scroll ${WORKBENCH_PAGE_SCROLL_CLASS}`}>
			<div className={WORKBENCH_PAGE_CONTAINER_CLASS}>
				{/* Top Bar: Tabs + right actions (Refresh -> Search -> + Add menu) */}
				<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
					<div
						role="tablist"
						aria-label={t("skills.tabs.label")}
						className="flex items-center gap-6"
					>
						{(["library", "mine"] as SkillsTab[]).map((key) => {
							const active = tab === key;
							const showMineCount = key === "mine" && state.skills.length > 0;
							return (
								<button
									key={key}
									id={`skills-source-tab-${key}`}
									type="button"
									role="tab"
									aria-selected={active}
									aria-controls="skills-source-panel"
									onClick={() => switchTab(key)}
									className={workbenchPageTabClass(active)}
								>
									<span>{t(`skills.tabs.${key}`)}</span>
									{showMineCount ? <WorkbenchPageTabCount count={state.skills.length} /> : null}
								</button>
							);
						})}
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<div className="flex items-center">
							<div
								className={`${WORKBENCH_PAGE_SEARCH_CLASS} mr-0 w-[220px] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)] ${
									searchOpen ? "flex" : "hidden sm:flex"
								}`}
							>
								<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<Input
									ref={searchInputRef}
									type="text"
									variant="bare"
									size="sm"
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === "Escape") {
											if (query) setQuery("");
											else {
												setSearchOpen(false);
												searchInputRef.current?.blur();
											}
										}
									}}
									placeholder={t("skills.searchPlaceholder")}
									aria-label={t("skills.searchPlaceholder", "搜索技能")}
									className="h-full min-w-0 flex-1 text-xs"
								/>
								{query ? (
									<IconButton
										size="compact"
										aria-label={t("common.clear", "Clear")}
										title={t("common.clear", "Clear")}
										onClick={() => setQuery("")}
									>
										<X size={12} />
									</IconButton>
								) : (
									<kbd className="hidden shrink-0 rounded border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-1.5 py-0.5 font-sans text-xs leading-none text-[var(--inno-text-subtle)] sm:inline">
										/
									</kbd>
								)}
							</div>
							{!searchOpen ? (
								<span className="sm:hidden">
									<IconButton
										size="sm"
										shape="pill"
										aria-label={t("skills.searchPlaceholder", "搜索技能")}
										title={t("skills.searchPlaceholder", "搜索技能")}
										onClick={() => setSearchOpen(true)}
									>
										<Search size={15} />
									</IconButton>
								</span>
							) : null}
						</div>

						<IconButton
							size="sm"
							shape="pill"
							aria-label={isLibraryTab ? t("skills.reload") : t("preview.refresh", "刷新")}
							title={isLibraryTab ? t("skills.reload") : t("preview.refresh", "刷新")}
							onClick={() => void (isLibraryTab ? skillsStore.loadLibrary(true) : skillsStore.reload())}
						>
							<RefreshCw size={15} />
						</IconButton>

						<input ref={uploadRef} type="file" className="hidden" accept=".zip,application/zip,.md,text/markdown,text/plain" onChange={handleUpload} />

						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button variant="primary" size="sm" shape="pill" className="shrink-0">
									<Plus size={14} />
									<span>{t("skills.add", "添加")}</span>
									<ChevronDown size={13} />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="w-64 p-1.5">
								<DropdownMenuItem
									disabled={isStartingGenerator}
									onSelect={() => void startSkillGenerator()}
									className="items-start gap-3 rounded-lg px-3 py-2.5"
								>
									<WandSparkles size={15} className="mt-0.5 shrink-0 text-[var(--inno-text)]" />
									<div className="min-w-0 flex-1">
										<div className="text-sm font-medium text-[var(--inno-text)]">
											{isStartingGenerator ? t("skills.generating") : t("skills.createViaChat", "通过对话创建")}
										</div>
										<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
											{t("skills.createViaChatDesc", "创建个性化技能，将保存在本地")}
										</div>
									</div>
								</DropdownMenuItem>
								<DropdownMenuItem
									disabled={state.isUploading}
									onSelect={() => uploadRef.current?.click()}
									className="items-start gap-3 rounded-lg px-3 py-2.5"
								>
									<Upload size={15} className="mt-0.5 shrink-0 text-[var(--inno-text)]" />
									<div className="min-w-0 flex-1">
										<div className="text-sm font-medium text-[var(--inno-text)]">
											{state.isUploading ? t("skills.uploading") : t("skills.uploadSkill", "上传技能")}
										</div>
										<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
											{t("skills.uploadSkillDesc", "导入技能文件，仅本地化安装")}
										</div>
									</div>
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>

				<TabPanel
					id="skills-source-panel"
					labelledBy={`skills-source-tab-${tab}`}
				>
					{/* Category filter pills + right filter/sort controls */}
					{groups.length > 1 || categoryFilter || (isLibraryTab && hasInstalledInLibrary) ? (
						<div className="mb-5 flex flex-wrap items-center justify-between gap-2 py-1">
							<div className="flex flex-wrap items-center gap-1.5">
								{groups.length > 1 || categoryFilter ? (
									<>
										<Button
											variant={categoryFilter === null ? "secondary" : "ghost"}
											size="xs"
											shape="pill"
											className={`shrink-0 ${categoryFilter === null ? "!font-semibold text-[var(--inno-text)]" : "!font-normal text-[var(--inno-text-subtle)]"}`}
											aria-pressed={categoryFilter === null}
											onClick={() => setCategoryFilter(null)}
										>
											<span>{t("skills.filterAll")}</span>
											<span className="text-xs font-normal tabular-nums text-[var(--inno-text-subtle)]">{totalMatched}</span>
										</Button>
										{groups.map(([cat, catItems]) => (
											<Button
												key={cat}
												variant={categoryFilter === cat ? "secondary" : "ghost"}
												size="xs"
												shape="pill"
												className={`shrink-0 ${categoryFilter === cat ? "!font-semibold text-[var(--inno-text)]" : "!font-normal text-[var(--inno-text-subtle)]"}`}
												aria-pressed={categoryFilter === cat}
												onClick={() => setCategoryFilter(cat)}
											>
												<span>{cat === uncategorizedLabel ? cat : t(`categories.${cat}`, cat)}</span>
												<span className="text-xs font-normal tabular-nums text-[var(--inno-text-subtle)]">{catItems.length}</span>
											</Button>
										))}
									</>
								) : null}
							</div>

							{isLibraryTab ? (
								<div className="flex shrink-0 items-center gap-1.5">
									{hasInstalledInLibrary ? (
										<Button
											variant={hideInstalled ? "secondary" : "ghost"}
											size="xs"
											shape="pill"
											className={`shrink-0 ${hideInstalled ? "!font-medium text-[var(--inno-text)]" : "!font-normal text-[var(--inno-text-subtle)]"}`}
											aria-pressed={hideInstalled}
											onClick={() => setHideInstalled((prev) => !prev)}
										>
											<EyeOff size={12} />
											<span>{t("skills.hideInstalled", "隐藏已安装")}</span>
										</Button>
									) : null}
									<Button
										variant="secondary"
										size="xs"
										shape="pill"
										className="shrink-0"
										onClick={() => setLibrarySort((prev) => (prev === "default" ? "name" : "default"))}
									>
										<ArrowUpDown size={12} />
										<span>{librarySort === "default" ? t("skills.sortDefault", "默认") : t("skills.sortName", "名称")}</span>
									</Button>
								</div>
							) : null}
						</div>
					) : null}

					{(isLibraryTab ? state.libraryError : state.error) ? (
						<div className="mb-3 rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{isLibraryTab ? state.libraryError : state.error}
						</div>
					) : null}

					{/* Body */}
					{(isLibraryTab ? state.isLoadingLibrary : state.isLoading) ? (
						<SkillsBodySkeleton
							variant={isLibraryTab ? "library" : "mine"}
							showFilters={!(groups.length > 1 || Boolean(categoryFilter) || (isLibraryTab && hasInstalledInLibrary))}
						/>
					) : isEmptySource ? (
						tab === "mine" ? (
							<div className="flex flex-col items-center py-24 text-center">
								<Puzzle size={44} strokeWidth={1.5} className="mb-3.5 text-[var(--inno-text-subtle)] opacity-60" />
								<div className="mb-1.5 text-base font-semibold text-[var(--inno-text)]">{t("skills.mineEmpty")}</div>
								<div className="text-xs text-[var(--inno-text-subtle)]">{t("skills.mineEmptyDesc")}</div>
							</div>
						) : (
							<div className="flex flex-col items-center py-24 text-center">
								<Puzzle size={44} strokeWidth={1.5} className="mb-3.5 text-[var(--inno-text-subtle)] opacity-60" />
								<div className="mb-1.5 text-base font-semibold text-[var(--inno-text)]">{t("skills.libraryEmpty")}</div>
							</div>
						)
					) : totalMatched === 0 ? (
						<div className="py-16 text-center text-sm text-[var(--inno-text-muted)]">{t("skills.noResults")}</div>
					) : (
						<>
							{isLibraryTab && categoryFilter === null && !query.trim() && !hideInstalled && featuredEntries.length === FEATURED_COUNT ? (
								<FeaturedSkillsShowcase
									entries={featuredEntries}
									displayCopies={state.displayCopies}
									importing={state.importing}
									installedNames={installedNames}
									canShuffle={state.library.length > FEATURED_COUNT}
									onShuffle={handleShuffleFeatured}
									onOpen={(name) => setPreviewLibraryName(name)}
									onImport={(name) => void skillsStore.importFromLibrary(name)}
									onUse={(name) => setScenarioSkillName(name)}
								/>
							) : null}

							{visibleGroups.map(([category, items]) => {
								const canCollapse = categoryFilter === null && !query.trim() && items.length > ALL_VIEW_GROUP_LIMIT;
								const displayedItems = canCollapse ? items.slice(0, ALL_VIEW_GROUP_LIMIT) : items;
								return (
									<div key={category} className="mb-7">
										<div className="mb-2.5 mt-1 flex items-center justify-between gap-2 px-0.5">
											<div className="flex items-baseline gap-2">
												<span className="text-xs font-medium text-[var(--inno-text-subtle)]">
													{category === uncategorizedLabel ? category : t(`categories.${category}`, category)}
												</span>
												<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">· {items.length}</span>
											</div>
											{canCollapse ? (
												<Button
													variant="ghost"
													size="compact"
													shape="pill"
													className="text-xs font-normal text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
													onClick={() => setCategoryFilter(category)}
												>
													<span>{t("skills.viewAllInCategory", { count: items.length, defaultValue: `查看全部 ${items.length} 项` })}</span>
													<ChevronRight size={13} />
												</Button>
											) : null}
										</div>
										<div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
											{isLibraryTab
												? (displayedItems as SkillLibraryItem[]).map((item) => (
														<LibrarySkillRow
															key={item.name}
															item={item}
															displayCopy={state.displayCopies[item.name]}
															category={category}
															isImporting={state.importing.has(item.name)}
															workspaceUsages={getSkillWorkspaceUsages(item.name, workspaces)}
															onManageWorkspaces={installedNames.has(item.name) ? () => setManagingWorkspacesSkillName(item.name) : undefined}
															onOpen={() => setPreviewLibraryName(item.name)}
															onImport={() => void skillsStore.importFromLibrary(item.name)}
															onUse={installedNames.has(item.name) ? () => setScenarioSkillName(item.name) : undefined}
														/>
													))
												: (displayedItems as SkillInfo[]).map((skill) => (
														<InstalledSkillRow
															key={skill.name}
															skill={skill}
															displayCopy={state.displayCopies[skill.name]}
															category={category}
															hasUpdate={Boolean(libraryByName.get(skill.name)?.hasUpdate)}
															workspaceUsages={getSkillWorkspaceUsages(skill.name, workspaces)}
															onManageWorkspaces={() => setManagingWorkspacesSkillName(skill.name)}
															onOpen={() => void skillsStore.selectSkill(skill.name)}
															onUse={() => setScenarioSkillName(skill.name)}
															onRemove={() => setPendingDeleteName(skill.name)}
														/>
													))}
										</div>
									</div>
								);
							})}
						</>
					)}
				</TabPanel>
			</div>

			{/* Centered Detail Modal */}
			<SkillDetailModal
				skill={previewInstalledSkill}
				libraryItem={previewLibraryItem}
				displayCopy={
					previewInstalledSkill
						? state.displayCopies[previewInstalledSkill.name]
						: previewLibraryItem
							? state.displayCopies[previewLibraryItem.name]
							: undefined
				}
				isImporting={previewLibraryItem ? state.importing.has(previewLibraryItem.name) : false}
				hasUpdate={previewInstalledSkill ? Boolean(libraryByName.get(previewInstalledSkill.name)?.hasUpdate) : false}
				remoteVersion={previewInstalledSkill ? libraryByName.get(previewInstalledSkill.name)?.remoteVersion : undefined}
				isUpdating={previewInstalledSkill ? state.importing.has(previewInstalledSkill.name) : false}
				workspaceUsages={previewInstalledSkill ? getSkillWorkspaceUsages(previewInstalledSkill.name, workspaces) : []}
				onUpdate={previewInstalledSkill ? () => requestSkillUpdate(previewInstalledSkill.name) : undefined}
				onManageWorkspaces={
					previewInstalledSkill
						? () => {
								const name = previewInstalledSkill.name;
								setPreviewLibraryName(null);
								skillsStore.clearSkillPreview();
								setManagingWorkspacesSkillName(name);
							}
						: undefined
				}
				onClose={() => {
					setPreviewLibraryName(null);
					skillsStore.clearSkillPreview();
				}}
				onToggleEnabled={
					previewInstalledSkill
						? (enabled) => void skillsStore.setEnabled(previewInstalledSkill.name, enabled)
						: undefined
				}
				onUse={
					previewInstalledSkill
						? () => {
								const name = previewInstalledSkill.name;
								setPreviewLibraryName(null);
								skillsStore.clearSkillPreview();
								setScenarioSkillName(name);
							}
						: undefined
				}
				onImport={
					previewLibraryItem
						? () => void skillsStore.importFromLibrary(previewLibraryItem.name)
						: undefined
				}
				onOpenFiles={
					previewInstalledSkill
						? () => {
								const name = previewInstalledSkill.name;
								setPreviewLibraryName(null);
								skillsStore.clearSkillPreview();
								void skillsStore.selectSkill(name);
							}
						: undefined
				}
			/>

			{/* Use Scenario Selection Modal */}
			<SkillScenarioModal
				skill={scenarioSkill}
				displayCopy={scenarioSkill ? state.displayCopies[scenarioSkill.name] : undefined}
				workspaces={assignableWorkspaces}
				defaultWorkspaceId={workspaceStore.activeWorkspaceId}
				onClose={() => setScenarioSkillName(null)}
				onConfirm={(prompt, workspaceId) => {
					if (!scenarioSkill) return;
					const name = scenarioSkill.name;
					setScenarioSkillName(null);
					void launchSkillInChat(name, prompt, workspaceId);
				}}
			/>

			{/* Workspace Assignment Dialog */}
			<SkillWorkspacesDialog
				skillName={managingWorkspacesSkillName}
				displayCopy={managingWorkspacesSkillName ? state.displayCopies[managingWorkspacesSkillName] : undefined}
				workspaces={assignableWorkspaces}
				savingKeys={savingWorkspaceKeys}
				onToggleWorkspace={(ws, assign) => {
					if (!managingWorkspacesSkillName) return;
					void handleToggleSkillWorkspace(managingWorkspacesSkillName, ws, assign);
				}}
				onClose={() => setManagingWorkspacesSkillName(null)}
			/>

			{/* Overwrite Confirmation Dialog for locally modified skills */}
			{pendingUpdateSkill ? (
				<Dialog
					label={t("skills.updateConfirmTitle", "覆盖更新技能")}
					onClose={() => setPendingUpdateSkillName(null)}
					className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
				>
					<h3 className="text-base font-semibold text-[var(--inno-text)]">
						{t("skills.updateConfirmTitle", "覆盖更新技能")}
					</h3>
					<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
						{t("skills.updateConfirmDesc", {
							name: getFriendlySkillName(pendingUpdateSkill.name, i18n.language, state.displayCopies[pendingUpdateSkill.name]),
							defaultValue: `检测到「${getFriendlySkillName(pendingUpdateSkill.name, i18n.language, state.displayCopies[pendingUpdateSkill.name])}」的本地文件可能已被修改，更新为上游版本将会覆盖本地改动，确定继续吗？`,
						})}
					</p>
					<div className="mt-5 flex items-center justify-end gap-2">
						<Button variant="secondary" size="sm" shape="pill" onClick={() => setPendingUpdateSkillName(null)}>
							{t("common.cancel", "取消")}
						</Button>
						<Button
							variant="primary"
							size="sm"
							shape="pill"
							onClick={() => {
								const name = pendingUpdateSkill.name;
								setPendingUpdateSkillName(null);
								void skillsStore.importFromLibrary(name);
							}}
						>
							{t("skills.confirmUpdate", "覆盖更新")}
						</Button>
					</div>
				</Dialog>
			) : null}

			{/* Delete Confirmation Dialog */}
			{pendingDeleteSkill ? (
				<Dialog
					label={t("skills.deleteConfirmTitle", "删除技能")}
					onClose={() => setPendingDeleteName(null)}
					className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
				>
					<h3 className="text-base font-semibold text-[var(--inno-text)]">
						{t("skills.deleteConfirmTitle", "删除技能")}
					</h3>
					<p className="mt-2 text-sm leading-relaxed text-[var(--inno-text-muted)]">
						{t("skills.deleteConfirmDesc", {
							name: getFriendlySkillName(pendingDeleteSkill.name, i18n.language, state.displayCopies[pendingDeleteSkill.name]),
							defaultValue: `确定要删除「${getFriendlySkillName(pendingDeleteSkill.name, i18n.language, state.displayCopies[pendingDeleteSkill.name])}」吗？删除后将移除本地技能文件且无法撤销。`,
						})}
					</p>
					<div className="mt-5 flex items-center justify-end gap-2">
						<Button variant="secondary" size="sm" shape="pill" onClick={() => setPendingDeleteName(null)}>
							{t("common.cancel", "取消")}
						</Button>
						<Button
							variant="danger"
							size="sm"
							shape="pill"
							onClick={() => {
								const name = pendingDeleteSkill.name;
								setPendingDeleteName(null);
								void skillsStore.remove(name);
							}}
						>
							{t("common.delete", "删除")}
						</Button>
					</div>
				</Dialog>
			) : null}
		</div>
	);
}
