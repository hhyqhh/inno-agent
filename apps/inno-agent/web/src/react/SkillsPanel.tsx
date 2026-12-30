import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Puzzle } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSkillsStore } from "../stores/skills-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import {
	buildWorkspaceSkillToggleUpdate,
	getSkillWorkspaceUsages,
	resolveEffectiveWorkspaceSkillScope,
} from "../utils/workspace-skills.js";
import { SkillWorkspacesDialog } from "./skills/SkillWorkspacesDialog.js";
import { useAppStore } from "../stores/app-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import type { SkillInfo, SkillLibraryItem } from "../types/skills.js";
import { groupByCategory, matchesQuery } from "../utils/category-grouping.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../i18n/skill-descriptions.js";
import {
	hasOpenModalDialog,
	useViewMotion,
	pushNotice,
	SkillsBodySkeleton,
	TabPanel,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
} from "./ui/index.js";
import { InstalledSkillRow, LibrarySkillRow } from "./skills/SkillRow.js";
import {
	getRecommendedRank,
	resolvePackSkills,
	SKILL_PACKS,
	SkillPackHeader,
	SkillPackShowcase,
	type SkillPackId,
} from "./skills/FeaturedSkillsShowcase.js";
import { SkillDetailModal } from "./skills/SkillDetailModal.js";
import { SkillDetailView } from "./skills/SkillDetailView.js";
import { SkillScenarioModal } from "./skills/SkillScenarioModal.js";
import {
	SkillBatchUpdateDialog,
	SkillDeleteConfirmDialog,
	SkillOverwriteUpdateDialog,
} from "./skills/SkillsPanelDialogs.js";
import {
	SkillsPanelFilterBar,
	SkillsPanelTopBar,
	SkillsToolbarActions,
	type LibrarySort,
	type SkillsTab,
	type SkillsViewMode,
} from "./skills/SkillsPanelHeader.js";

/* ---------- Main SkillsPanel ---------- */

const PREFERRED_CATEGORY_ORDER = ["教学辅导", "研究检索", "内容创作", "文档处理", "开发工具", "家庭教育"] as const;
const PREFERRED_CATEGORY_RANK = new Map<string, number>(PREFERRED_CATEGORY_ORDER.map((cat, idx) => [cat, idx]));

export function SkillsPanel() {
	const { t, i18n } = useTranslation();
	const uploadRef = useRef<HTMLInputElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const state = useSkillsStore(
		useShallow((s) => ({
			skills: s.skills,
			displayCopies: s.displayCopies,
			selectedSkill: s.selectedSkill,
			previewSkill: s.previewSkill,
			isLoading: s.isLoading,
			isUploading: s.isUploading,
			error: s.error,
			library: s.library,
			isLoadingLibrary: s.isLoadingLibrary,
			libraryError: s.libraryError,
			importing: s.importing,
			notice: s.notice,
		})),
	);
	const workspaces = useWorkspacesStore((s) => s.workspaces);
	const [savingWorkspaceKeys, setSavingWorkspaceKeys] = useState<Set<string>>(() => new Set());

	const assignableWorkspaces = useMemo(
		() => workspaces.filter((ws) => !ws.isTemp && !ws.id.startsWith("channel-")),
		[workspaces],
	);

	useEffect(() => {
		if (useWorkspacesStore.getState().workspaces.length === 0) {
			void useWorkspacesStore.getState().load();
		}
	}, []);

	const handleToggleSkillWorkspace = useCallback(async (skillName: string, workspace: WorkspaceMeta, assign: boolean) => {
		const key = `${skillName}:${workspace.id}`;
		setSavingWorkspaceKeys((prev) => new Set(prev).add(key));
		try {
			await useWorkspacesStore.getState().update(workspace.id, buildWorkspaceSkillToggleUpdate(workspace, skillName, assign));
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
	const [activePackId, setActivePackId] = useState<SkillPackId | null>(null);
	const [packBatchIndex, setPackBatchIndex] = useState(0);
	const [librarySort, setLibrarySort] = useState<LibrarySort>("recommended");
	const [hideInstalled, setHideInstalled] = useState(false);
	const [viewMode, setViewMode] = useState<SkillsViewMode>("grid");
	const [isStartingGenerator, setIsStartingGenerator] = useState(false);
	const [previewLibraryName, setPreviewLibraryName] = useState<string | null>(null);
	const [scenarioSkillName, setScenarioSkillName] = useState<string | null>(null);
	const [managingWorkspacesSkillName, setManagingWorkspacesSkillName] = useState<string | null>(null);
	const [pendingUpdateSkillName, setPendingUpdateSkillName] = useState<string | null>(null);
	const [pendingBatchUpdateOpen, setPendingBatchUpdateOpen] = useState(false);
	const [pendingDeleteName, setPendingDeleteName] = useState<string | null>(null);

	useEffect(() => {
		void useSkillsStore.getState().load();
	}, []);

	useEffect(() => {
		// Clear sticky detail/preview state only when actually navigating away from
		// the Skills page (not during React StrictMode dev remounts on the same page).
		const mountedOnSkillsPage = useAppStore.getState().page === "skills";
		return () => {
			if (mountedOnSkillsPage && useAppStore.getState().page !== "skills") {
				if (useSkillsStore.getState().selectedSkill !== null) useSkillsStore.getState().deselectSkill();
				useSkillsStore.getState().clearSkillPreview();
			}
		};
	}, []);

	useEffect(() => {
		if (tab === "library") void useSkillsStore.getState().loadLibrary();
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
		void useSkillsStore.getState().upload(file);
		event.target.value = "";
	}

	async function startSkillGenerator() {
		if (isStartingGenerator || useChatStore.getState().isSending) return;
		setIsStartingGenerator(true);
		try {
			if (!useSessionsStore.getState().currentSessionId) await useSessionsStore.getState().createSessionWith();
			if (!useSessionsStore.getState().currentSessionId) return;
			useAppStore.getState().setPage("chat");
			void useChatStore.getState().send("/skill-create");
		} finally {
			setIsStartingGenerator(false);
		}
	}

	async function launchSkillInChat(skillName: string, prompt: string | null, workspaceId: string | null) {
		if (useChatStore.getState().isSending) return;
		const targetWorkspace = workspaceId ? workspaces.find((ws) => ws.id === workspaceId) ?? null : null;
		if (
			targetWorkspace &&
			!targetWorkspace.privateSkillNames?.includes(skillName) &&
			!targetWorkspace.skillNames?.includes(skillName) &&
			resolveEffectiveWorkspaceSkillScope(targetWorkspace) === "selected"
		) {
			try {
				await useWorkspacesStore.getState().update(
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
		useChatStore.getState().setPendingComposerSkill({
			key: skillName,
			...(prompt ? { prompt } : {}),
		});
		if (workspaceId) {
			useSessionsStore.getState().beginNewSessionIn(workspaceId);
		} else {
			useSessionsStore.getState().beginNewSession();
		}
		useAppStore.getState().setPage("chat");
	}

	const installedNames = useMemo(() => new Set(state.skills.map((s) => s.name)), [state.skills]);
	const libraryByName = useMemo(() => new Map(state.library.map((item) => [item.name, item])), [state.library]);
	const resolveSkillWithCategory = useCallback((skill: SkillInfo | null | undefined): SkillInfo | null => {
		if (!skill) return null;
		if (skill.category?.trim()) return skill;
		const libCat = libraryByName.get(skill.name)?.category?.trim();
		return libCat ? { ...skill, category: libCat } : skill;
	}, [libraryByName]);

	const activeSkill = resolveSkillWithCategory(
		state.selectedSkill ? state.skills.find((s) => s.name === state.selectedSkill) : null,
	);
	// Prefer the locally installed skill when opening an already-installed item
	// from the Library tab so SKILL.md loads from disk instead of re-fetching remotely.
	const previewTargetName = previewLibraryName ?? state.previewSkill;
	const previewInstalledSkill = resolveSkillWithCategory(
		previewTargetName ? state.skills.find((s) => s.name === previewTargetName) ?? null : null,
	);
	const previewLibraryItem = previewTargetName && !previewInstalledSkill
		? state.library.find((s) => s.name === previewTargetName) ?? null
		: null;
	const scenarioSkill = scenarioSkillName ? state.skills.find((s) => s.name === scenarioSkillName) ?? null : null;
	const pendingDeleteSkill = pendingDeleteName ? state.skills.find((s) => s.name === pendingDeleteName) ?? null : null;

	const hasInstalledInLibrary = useMemo(() => state.library.some((item) => item.installed), [state.library]);
	const updatableItems = useMemo(() => state.library.filter((item) => item.installed && item.hasUpdate), [state.library]);
	const updatableSafeItems = useMemo(() => updatableItems.filter((item) => !item.localModified), [updatableItems]);
	const updatableModifiedItems = useMemo(() => updatableItems.filter((item) => item.localModified), [updatableItems]);
	const isBatchUpdating = useMemo(
		() => updatableItems.some((item) => state.importing.has(item.name)),
		[updatableItems, state.importing],
	);
	const pendingUpdateSkill = pendingUpdateSkillName ? state.skills.find((s) => s.name === pendingUpdateSkillName) ?? null : null;

	const requestSkillUpdate = useCallback((skillName: string) => {
		const libItem = libraryByName.get(skillName);
		if (libItem?.localModified) {
			setPendingUpdateSkillName(skillName);
			return;
		}
		void useSkillsStore.getState().importFromLibrary(skillName);
	}, [libraryByName]);

	const runBatchUpdate = useCallback(async (names: string[]) => {
		if (names.length === 0) return;
		const result = await useSkillsStore.getState().updateSkillsBatch(names);
		if (result.updated.length > 0 && result.failed.length === 0) {
			pushNotice({
				id: "skills-batch-update:done",
				tone: "success",
				title: t("skills.batchUpdateDone", {
					count: result.updated.length,
					defaultValue: `已更新 ${result.updated.length} 个技能`,
				}),
				duration: 3500,
			});
		} else if (result.updated.length > 0 && result.failed.length > 0) {
			const sep = i18n.language.toLowerCase().startsWith("zh") ? "、" : ", ";
			pushNotice({
				id: "skills-batch-update:partial",
				tone: "warning",
				title: t("skills.batchUpdatePartial", {
					updated: result.updated.length,
					failed: result.failed.length,
					defaultValue: `已更新 ${result.updated.length} 个技能，${result.failed.length} 个更新失败`,
				}),
				description: result.failed
					.map((item) => getFriendlySkillName(item.name, i18n.language, state.displayCopies[item.name]))
					.join(sep),
				duration: 5000,
			});
		} else if (result.failed.length > 0) {
			pushNotice({
				id: "skills-batch-update:error",
				tone: "danger",
				title: t("skills.batchUpdateFailed", "批量更新失败"),
				description: result.failed[0]?.error,
				duration: 5000,
			});
		}
	}, [i18n.language, state.displayCopies, t]);

	const handleRequestBatchUpdate = useCallback(() => {
		if (updatableItems.length === 0 || isBatchUpdating) return;
		if (updatableModifiedItems.length > 0) {
			setPendingBatchUpdateOpen(true);
			return;
		}
		void runBatchUpdate(updatableItems.map((item) => item.name));
	}, [updatableItems, updatableModifiedItems.length, isBatchUpdating, runBatchUpdate]);

	const uncategorizedLabel = t("skills.uncategorized");
	const activePack = useMemo(
		() => (tab === "library" && activePackId ? SKILL_PACKS.find((pack) => pack.id === activePackId) ?? null : null),
		[tab, activePackId],
	);

	const sourceItems = useMemo<(SkillInfo | SkillLibraryItem)[]>(() => {
		if (tab === "library") {
			const base = activePack ? resolvePackSkills(activePack, libraryByName) : state.library;
			return hideInstalled ? base.filter((item) => !item.installed) : base;
		}
		// Fall back to the library's category when an older local SKILL.md lacks frontmatter category.
		return state.skills.map((skill) => resolveSkillWithCategory(skill) ?? skill);
	}, [tab, activePack, libraryByName, state.skills, state.library, hideInstalled, resolveSkillWithCategory]);

	const matchedItems = useMemo(
		() => sourceItems.filter((s) => matchesQuery(
			{
				...s,
				name: `${s.name} ${getFriendlySkillName(s.name, i18n.language, state.displayCopies[s.name])}`,
				description: getFriendlySkillDescription(s.name, i18n.language, state.displayCopies[s.name]),
			},
			query,
			s.category ? t(`categories.${s.category}`, s.category) : undefined,
		)),
		[sourceItems, query, t, i18n.language, state.displayCopies],
	);

	const categoryEntries = useMemo<[string, number][]>(() => {
		const groups = groupByCategory(matchedItems, uncategorizedLabel);
		groups.sort(([a], [b]) => {
			if (a === uncategorizedLabel) return 1;
			if (b === uncategorizedLabel) return -1;
			const rankA = PREFERRED_CATEGORY_RANK.get(a) ?? Number.MAX_SAFE_INTEGER;
			const rankB = PREFERRED_CATEGORY_RANK.get(b) ?? Number.MAX_SAFE_INTEGER;
			if (rankA !== rankB) return rankA - rankB;
			return a.localeCompare(b, i18n.language);
		});
		return groups.map(([cat, items]) => [cat, items.length]);
	}, [matchedItems, uncategorizedLabel, i18n.language]);

	const visibleItems = useMemo<(SkillInfo | SkillLibraryItem)[]>(() => {
		const filtered = categoryFilter && !activePack
			? matchedItems.filter((item) => (item.category?.trim() || uncategorizedLabel) === categoryFilter)
			: matchedItems;
		if (librarySort === "name") {
			return [...filtered].sort((a, b) =>
				getFriendlySkillName(a.name, i18n.language, state.displayCopies[a.name]).localeCompare(
					getFriendlySkillName(b.name, i18n.language, state.displayCopies[b.name]),
					i18n.language,
				),
			);
		}
		if (activePack) return filtered;
		return [...filtered].sort((a, b) => getRecommendedRank(a.name) - getRecommendedRank(b.name));
	}, [matchedItems, categoryFilter, activePack, uncategorizedLabel, librarySort, i18n.language, state.displayCopies]);

	const totalMatched = matchedItems.length;

	// Precompute skill -> workspace usages once per workspaces/items change so
	// memoized SkillRow instances receive stable array references.
	const workspaceUsagesByName = useMemo(() => {
		const map = new Map<string, ReturnType<typeof getSkillWorkspaceUsages>>();
		for (const item of visibleItems) {
			if (!map.has(item.name)) {
				map.set(item.name, getSkillWorkspaceUsages(item.name, workspaces));
			}
		}
		return map;
	}, [visibleItems, workspaces]);

	const handleImportSkill = useCallback((name: string) => {
		void useSkillsStore.getState().importFromLibrary(name);
	}, []);
	const handleOpenInstalledSkill = useCallback((name: string) => {
		void useSkillsStore.getState().selectSkill(name);
	}, []);

	function switchTab(next: SkillsTab) {
		setTab(next);
		setCategoryFilter(null);
		setActivePackId(null);
	}

	function handleSelectPack(packId: SkillPackId) {
		setCategoryFilter(null);
		setQuery("");
		setActivePackId(packId);
	}

	const pageRef = useViewMotion(
		activeSkill?.name ?? activePack?.id ?? tab, "page", activeSkill ? 2 : activePack ? 1 : 0,
	);
	const resultsRef = useViewMotion(`${viewMode}:${categoryFilter ?? ""}:${librarySort}:${hideInstalled}`, "tab");

	const sharedDialogs = (
		<>
			<SkillScenarioModal
				skill={scenarioSkill}
				displayCopy={scenarioSkill ? state.displayCopies[scenarioSkill.name] : undefined}
				workspaces={assignableWorkspaces}
				defaultWorkspaceId={useWorkspaceStore.getState().activeWorkspaceId}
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

			<SkillOverwriteUpdateDialog
				skill={pendingUpdateSkill}
				displayCopy={pendingUpdateSkill ? state.displayCopies[pendingUpdateSkill.name] : undefined}
				onClose={() => setPendingUpdateSkillName(null)}
				onConfirm={(name) => {
					setPendingUpdateSkillName(null);
					void useSkillsStore.getState().importFromLibrary(name);
				}}
			/>

			<SkillBatchUpdateDialog
				open={pendingBatchUpdateOpen}
				allItems={updatableItems}
				safeItems={updatableSafeItems}
				modifiedItems={updatableModifiedItems}
				displayCopies={state.displayCopies}
				onClose={() => setPendingBatchUpdateOpen(false)}
				onConfirmSafeOnly={() => {
					setPendingBatchUpdateOpen(false);
					void runBatchUpdate(updatableSafeItems.map((item) => item.name));
				}}
				onConfirmAll={() => {
					setPendingBatchUpdateOpen(false);
					void runBatchUpdate(updatableItems.map((item) => item.name));
				}}
			/>

			<SkillDeleteConfirmDialog
				skill={pendingDeleteSkill}
				displayCopy={pendingDeleteSkill ? state.displayCopies[pendingDeleteSkill.name] : undefined}
				onClose={() => setPendingDeleteName(null)}
				onConfirm={(name) => {
					setPendingDeleteName(null);
					void useSkillsStore.getState().remove(name);
					if (activeSkill?.name === name) useSkillsStore.getState().deselectSkill();
				}}
			/>
		</>
	);

	// Dedicated editorial studio view when opened from modal ("文件与源码") or deep-linked via store
	if (activeSkill) {
		return (
			<div ref={pageRef} className="inno-skill-detail-canvas flex h-full w-full min-h-0 flex-col overflow-hidden">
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
						onBack={() => useSkillsStore.getState().deselectSkill()}
						onUse={() => setScenarioSkillName(activeSkill.name)}
						onRequestDelete={() => setPendingDeleteName(activeSkill.name)}
					/>
				</div>
				{sharedDialogs}
			</div>
		);
	}

	const isLibraryTab = tab === "library";
	const isTabLoading = isLibraryTab ? state.isLoadingLibrary : state.isLoading;
	const isEmptySource = isLibraryTab ? state.library.length === 0 : state.skills.length === 0;
	const shouldShowPacks = isLibraryTab && !activePack && categoryFilter === null && !query.trim() && !hideInstalled;
	const replaceChromeWithSkeleton = isTabLoading && isEmptySource;

	return (
		<div ref={pageRef} className={`skills-panel-scroll ${WORKBENCH_PAGE_SCROLL_CLASS}`}>
			<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`}>
				{activePack ? (
					<SkillPackHeader
						pack={activePack}
						count={totalMatched}
						query={query}
						searchOpen={searchOpen}
						searchInputRef={searchInputRef}
						onBack={() => {
							setActivePackId(null);
							setQuery("");
						}}
						onQueryChange={setQuery}
						onSearchOpenChange={setSearchOpen}
						actions={
							<SkillsToolbarActions
								isLibraryTab={isLibraryTab}
								hasInstalledInLibrary={hasInstalledInLibrary}
								updatableCount={updatableItems.length}
								isBatchUpdating={isBatchUpdating}
								hideInstalled={hideInstalled}
								librarySort={librarySort}
								viewMode={viewMode}
								onRequestBatchUpdate={handleRequestBatchUpdate}
								onToggleHideInstalled={() => setHideInstalled((prev) => !prev)}
								onLibrarySortChange={setLibrarySort}
								onToggleViewMode={() => setViewMode((prev) => (prev === "grid" ? "list" : "grid"))}
							/>
						}
					/>
				) : (
					/* Top Bar: Tabs + right actions (Search -> Refresh -> + Add menu) */
					<SkillsPanelTopBar
						tab={tab}
						skillsCount={state.skills.length}
						query={query}
						searchOpen={searchOpen}
						searchInputRef={searchInputRef}
						uploadRef={uploadRef}
						isStartingGenerator={isStartingGenerator}
						isUploading={state.isUploading}
						onSwitchTab={switchTab}
						onQueryChange={setQuery}
						onSearchOpenChange={setSearchOpen}
						onReload={() => void (isLibraryTab ? useSkillsStore.getState().loadLibrary(true) : useSkillsStore.getState().reload())}
						onUpload={handleUpload}
						onStartGenerator={() => void startSkillGenerator()}
					/>
				)}

				<TabPanel
					data-view-body=""
					id="skills-source-panel"
					labelledBy={activePack ? undefined : `skills-source-tab-${tab}`}
				>
					{!replaceChromeWithSkeleton && shouldShowPacks ? (
						<SkillPackShowcase
							libraryByName={libraryByName}
							batchIndex={packBatchIndex}
							onShuffle={() => setPackBatchIndex((prev) => prev + 1)}
							onSelectPack={handleSelectPack}
						/>
					) : null}

					{!replaceChromeWithSkeleton && !activePack ? (
						<SkillsPanelFilterBar
							categoryEntries={categoryEntries}
							totalMatched={totalMatched}
							categoryFilter={categoryFilter}
							uncategorizedLabel={uncategorizedLabel}
							isLibraryTab={isLibraryTab}
							hasInstalledInLibrary={hasInstalledInLibrary}
							updatableCount={updatableItems.length}
							isBatchUpdating={isBatchUpdating}
							hideInstalled={hideInstalled}
							librarySort={librarySort}
							viewMode={viewMode}
							onCategoryFilterChange={setCategoryFilter}
							onRequestBatchUpdate={handleRequestBatchUpdate}
							onToggleHideInstalled={() => setHideInstalled((prev) => !prev)}
							onLibrarySortChange={setLibrarySort}
							onToggleViewMode={() => setViewMode((prev) => (prev === "grid" ? "list" : "grid"))}
						/>
					) : null}

					{(isLibraryTab ? state.libraryError : state.error) ? (
						<div className="mb-3 rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{isLibraryTab ? state.libraryError : state.error}
						</div>
					) : null}

					{/* Body */}
					{isTabLoading ? (
						<SkillsBodySkeleton
							variant={isLibraryTab ? "library" : "mine"}
							showPacks={replaceChromeWithSkeleton && shouldShowPacks}
							showFilters={replaceChromeWithSkeleton && !activePack}
							viewMode={viewMode}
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
					) : visibleItems.length === 0 ? (
						<div className="py-16 text-center text-sm text-[var(--inno-text-muted)]">{t("skills.noResults")}</div>
					) : (
						<div
							ref={resultsRef}
							className={
								viewMode === "list"
									? "flex min-w-0 flex-col"
									: "grid min-w-0 grid-cols-1 gap-x-8 @[640px]:grid-cols-2 @[920px]:grid-cols-3"
							}
						>
							{isLibraryTab
								? (visibleItems as SkillLibraryItem[]).map((item) => {
										const category = item.category?.trim() || uncategorizedLabel;
										const isInstalled = installedNames.has(item.name);
										return (
											<LibrarySkillRow
												key={item.name}
												item={item}
												displayCopy={state.displayCopies[item.name]}
												category={category}
												viewMode={viewMode}
												isImporting={state.importing.has(item.name)}
												workspaceUsages={workspaceUsagesByName.get(item.name)}
												onManageWorkspaces={isInstalled ? setManagingWorkspacesSkillName : undefined}
												onOpen={setPreviewLibraryName}
												onImport={handleImportSkill}
												onUpdate={item.installed && (item.hasUpdate || state.importing.has(item.name)) ? requestSkillUpdate : undefined}
												onUse={isInstalled ? setScenarioSkillName : undefined}
											/>
										);
									})
								: (visibleItems as SkillInfo[]).map((skill) => {
										const category = skill.category?.trim() || uncategorizedLabel;
										const hasUpdate = Boolean(libraryByName.get(skill.name)?.hasUpdate);
										const isUpdating = state.importing.has(skill.name);
										return (
											<InstalledSkillRow
												key={skill.name}
												skill={skill}
												displayCopy={state.displayCopies[skill.name]}
												category={category}
												viewMode={viewMode}
												hasUpdate={hasUpdate}
												isUpdating={isUpdating}
												workspaceUsages={workspaceUsagesByName.get(skill.name)}
												onManageWorkspaces={setManagingWorkspacesSkillName}
												onOpen={handleOpenInstalledSkill}
												onUpdate={hasUpdate || isUpdating ? requestSkillUpdate : undefined}
												onUse={setScenarioSkillName}
												onRemove={setPendingDeleteName}
											/>
										);
									})}
						</div>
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
								useSkillsStore.getState().clearSkillPreview();
								setManagingWorkspacesSkillName(name);
							}
						: undefined
				}
				onClose={() => {
					setPreviewLibraryName(null);
					useSkillsStore.getState().clearSkillPreview();
				}}
				onToggleEnabled={
					previewInstalledSkill
						? (enabled) => void useSkillsStore.getState().setEnabled(previewInstalledSkill.name, enabled)
						: undefined
				}
				onUse={
					previewInstalledSkill
						? () => {
								const name = previewInstalledSkill.name;
								setPreviewLibraryName(null);
								useSkillsStore.getState().clearSkillPreview();
								setScenarioSkillName(name);
							}
						: undefined
				}
				onImport={
					previewLibraryItem
						? () => void useSkillsStore.getState().importFromLibrary(previewLibraryItem.name)
						: undefined
				}
				onOpenFiles={
					previewInstalledSkill
						? () => {
								const name = previewInstalledSkill.name;
								setPreviewLibraryName(null);
								useSkillsStore.getState().clearSkillPreview();
								void useSkillsStore.getState().selectSkill(name);
							}
						: undefined
				}
			/>

			{sharedDialogs}
		</div>
	);
}
