import { Folder } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { resolveBtwSessionId, useBtwStore } from "../stores/btw-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { previewTabKey, useWorkspaceStore, workspacePinBucketKey } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { Button, pushNotice, WorkspaceStartFilesSkeleton } from "./ui/index.js";
import {
	RenameWorkspaceFileDialog,
	StartPageFileGridCard,
	StartPageFileRow,
} from "./workspace/StartPageFileItems.js";
import { StartPageFilterBar } from "./workspace/StartPageFilterBar.js";
import { CreateFolderDialog, StartPageHeader, StartPageLaunchpad } from "./workspace/StartPageLaunchpad.js";
import {
	DraftsNoticeBar,
	StartPagePinnedGrid,
	type StartPinnedFileItem,
} from "./workspace/StartPagePinnedGrid.js";
import {
	COLLAPSED_COUNT,
	collectFiles,
	formatStartPageDate,
	groupRecentFilesByDay,
	isBackupFile,
	matchesStartFileFilter,
	mergeRecentWorkspaceFiles,
	type FileFilter,
	type RecentFile,
	type StartFile,
} from "./workspace/start-page-utils.js";

const VIEW_MODE_KEY = "inno.workspaceStartViewMode";
const EMPTY_PINS: readonly string[] = [];

function readInitialViewMode(): "list" | "grid" {
	try {
		return window.localStorage.getItem(VIEW_MODE_KEY) === "grid" ? "grid" : "list";
	} catch {
		return "list";
	}
}

function writeViewMode(mode: "list" | "grid"): void {
	try {
		window.localStorage.setItem(VIEW_MODE_KEY, mode);
	} catch {
		// Preference stays in memory when storage is blocked.
	}
}

/**
 * Workspace start page ("起始页" v2):
 * - Top header with layered WorkspaceFolderIcon switcher, refresh, upload & `+ 新建 ▾` menu
 * - Compact gradient 47px "随便问问" inline launchpad with read-only investigation toggle
 * - Subdued unsaved drafts bar & collapsible 2-col "置顶文件" real-data cover grid
 * - "最近文件" with toggleable search, scope/folder/drafts filter popover, list/grid toggle & single-row type pills
 */
export const WorkspaceStartPage = memo(function WorkspaceStartPage({ onToggleTree, treeOpen }: { onToggleTree?: () => void; treeOpen?: boolean } = {}) {
	const { t, i18n } = useTranslation();
	const uploadInputRef = useRef<HTMLInputElement | null>(null);
	const pageRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const page = pageRef.current;
		const panel = page?.closest<HTMLElement>(".workspace-panel");
		if (!page || !panel) return;
		// Keep the scrollport and grids at the panel's actual width. Only drop
		// expensive decoration while the edge moves, including rapid reversals.
		const onSlide = (event: TransitionEvent) => {
			if (event.target !== panel || event.propertyName !== "width") return;
			page.toggleAttribute("data-panel-sliding", event.type === "transitionrun");
		};
		panel.addEventListener("transitionrun", onSlide);
		panel.addEventListener("transitionend", onSlide);
		panel.addEventListener("transitioncancel", onSlide);
		return () => {
			panel.removeEventListener("transitionrun", onSlide);
			panel.removeEventListener("transitionend", onSlide);
			panel.removeEventListener("transitioncancel", onSlide);
			page.removeAttribute("data-panel-sliding");
		};
	}, []);
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [scope, setScope] = useState<"current" | "all">("current");
	const [kind, setKind] = useState<FileFilter>("all");
	const [folderFilter, setFolderFilter] = useState<string | null>(null);
	const [draftsOnly, setDraftsOnly] = useState(false);
	const [aiOnly, setAiOnly] = useState(false);
	const [viewMode, setViewMode] = useState<"list" | "grid">(readInitialViewMode);
	const [pinsExpanded, setPinsExpanded] = useState(true);
	const [expanded, setExpanded] = useState(false);
	const [btwDraft, setBtwDraft] = useState("");
	const [btwSubmitting, setBtwSubmitting] = useState(false);
	const [btwInvestigate, setBtwInvestigate] = useState(true);
	const [dragOver, setDragOver] = useState(false);
	const [createDirOpen, setCreateDirOpen] = useState(false);
	const [newDirName, setNewDirName] = useState("");
	const [createDirError, setCreateDirError] = useState("");
	const [creatingDir, setCreatingDir] = useState(false);
	const [renameTarget, setRenameTarget] = useState<RecentFile | null>(null);

	const state = useWorkspaceStore(
		useShallow((s) => ({
			tree: s.tree,
			recent: s.recentFiles,
			workspaceId: s.activeWorkspaceId,
			loading: s.isLoadingTree,
			error: s.error,
			activity: s.activity,
			activityError: s.activityError,
		})),
	);
	// Creating a start tab doesn't change any draft or cover. Reuse the
	// prepared cards until a tab with actual file contents changes.
	const previewTabs = useWorkspaceStore((s) => s.previewTabs);
	const filteredTabs = useMemo(() => previewTabs.filter((tab) => tab.file), [previewTabs]);
	const fileTabs = useShallow((tabs: typeof filteredTabs) => tabs)(filteredTabs);
	const workspaces = useWorkspacesStore((s) => s.workspaces);
	const sessionSnapshot = useSessionsStore(
		useShallow((s) => ({
			currentId: s.currentSessionId,
			isWelcome: s.isWelcomeView(),
			sessions: s.sessions,
		})),
	);
	const btwSessionId = resolveBtwSessionId(sessionSnapshot.currentId, sessionSnapshot.isWelcome);
	const recentBtwTab = useBtwStore((s) => {
		const tabs = s.tabsFor(btwSessionId);
		for (let i = tabs.length - 1; i >= 0; i -= 1) {
			if (tabs[i].exchanges.length > 0) return tabs[i];
		}
		return tabs[tabs.length - 1] ?? null;
	});

	const pinBucket = workspacePinBucketKey(state.workspaceId);
	const pins = useWorkspaceStore((s) => s.pinnedKeysByWorkspace[pinBucket]) ?? EMPTY_PINS;
	// Track auto-load attempts per workspace bucket so a failed /api/workspace/tree
	// call (even with an empty error message) never retries in an infinite loop.
	const autoLoadBucketRef = useRef<string | null>(null);

	useEffect(() => {
		useWorkspaceStore.getState().ensurePinsLoaded(state.workspaceId);
	}, [state.workspaceId]);

	useEffect(() => {
		if (state.tree || state.loading || state.error) return;
		if (autoLoadBucketRef.current === pinBucket) return;
		autoLoadBucketRef.current = pinBucket;
		void useWorkspaceStore.getState().loadTree();
	}, [pinBucket, state.error, state.loading, state.tree]);

	useEffect(() => {
		void useWorkspaceStore.getState().loadActivity();
	}, [state.workspaceId]);

	useEffect(() => {
		setFolderFilter(null);
		setExpanded(false);
	}, [state.workspaceId]);

	useEffect(() => {
		setExpanded(false);
	}, [query, scope, kind, folderFilter, draftsOnly, aiOnly]);

	const workspaceName = useCallback(
		(id: string | null) =>
			id === null
				? t("workspace.tempWorkspaceLabel")
				: workspaces.find((item) => item.id === id)?.name
					|| (id === state.workspaceId ? state.tree?.name : null)
					|| t("workspaceStart.currentWorkspace"),
		[state.tree?.name, state.workspaceId, t, workspaces],
	);

	const sessionTitleById = useMemo(
		() => new Map(sessionSnapshot.sessions.map((item) => [item.id, item.name])),
		[sessionSnapshot.sessions],
	);

	const topFolders = useMemo(
		() => (state.tree?.children ?? []).filter(
			// Exclude hidden dot-folders (.skills, .inno-previews, .chat-images)
			// and internal synthetic tree nodes such as __REACT_ARBORIST_INTERNAL_ROOT__.
			(node) => node.type === "directory" && !node.name.startsWith(".") && !node.name.startsWith("__"),
		),
		[state.tree],
	);

	const treeFiles = useMemo(() => collectFiles(state.tree?.children ?? []), [state.tree]);
	const treeByPath = useMemo(() => new Map(treeFiles.map((file) => [file.path, file])), [treeFiles]);
	const aiByPath = useMemo(
		() => new Map(
			state.activity.files
				.filter((file) => treeByPath.has(file.path))
				.map((file) => [file.path, file]),
		),
		[state.activity.files, treeByPath],
	);

	const matches = useCallback((file: StartFile) => {
		const activityEntry = file.workspaceId === state.workspaceId ? aiByPath.get(file.path) : undefined;
		if (aiOnly && !activityEntry) return false;
		const sessionLabel = activityEntry?.sessionId ? (sessionTitleById.get(activityEntry.sessionId) ?? "") : "";
		return matchesStartFileFilter(file, {
			query,
			scope,
			currentWorkspaceId: state.workspaceId,
			folderFilter,
			kind,
			workspaceLabel: workspaceName(file.workspaceId),
			sessionLabel,
		});
	}, [aiByPath, aiOnly, folderFilter, kind, query, scope, sessionTitleById, state.workspaceId, workspaceName]);

	const allDrafts = useMemo(
		() => fileTabs
			.filter((tab) => tab.file && tab.isEditing && tab.editBuffer !== (tab.file.content ?? ""))
			.map((tab) => ({ ...tab, workspaceId: tab.workspaceId ?? null })),
		[fileTabs],
	);
	const drafts = useMemo(() => allDrafts.filter(matches), [allDrafts, matches]);
	const draftKeys = useMemo(() => new Set(allDrafts.map(previewTabKey)), [allDrafts]);

	const previewTextByPath = useMemo(() => {
		const map = new Map<string, string>();
		for (const tab of fileTabs) {
			if ((tab.workspaceId ?? null) !== state.workspaceId) continue;
			const content = tab.isEditing ? tab.editBuffer : tab.file?.content;
			if (content) map.set(tab.path, content);
		}
		return map;
	}, [fileTabs, state.workspaceId]);

	const files = useMemo(
		() => mergeRecentWorkspaceFiles({
			recentEntries: state.recent,
			treeFiles,
			currentWorkspaceId: state.workspaceId,
			treeByPath,
			aiByPath,
			knownWorkspaceIds: new Set(workspaces.map((ws) => ws.id)),
			keyFor: previewTabKey,
		}),
		[aiByPath, state.recent, state.workspaceId, treeByPath, treeFiles, workspaces],
	);

	const pinnedPathSet = useMemo(() => {
		const set = new Set<string>();
		for (const key of pins) {
			if (key.startsWith("file:")) set.add(key.slice(5));
		}
		return set;
	}, [pins]);

	const pinnedFiles = useMemo<StartPinnedFileItem[]>(() => {
		const list: StartPinnedFileItem[] = [];
		for (const path of pinnedPathSet) {
			const node = treeByPath.get(path);
			if (!node || isBackupFile({ name: node.name, path: node.path })) continue;
			const act = aiByPath.get(path);
			const sessionTitle = act?.sessionId ? (sessionTitleById.get(act.sessionId) ?? undefined) : undefined;
			list.push({
				name: node.name,
				path: node.path,
				workspaceId: state.workspaceId,
				size: node.size,
				updatedAt: node.updatedAt,
				sourceSessionTitle: sessionTitle,
			});
		}
		return list;
	}, [aiByPath, pinnedPathSet, sessionTitleById, state.workspaceId, treeByPath]);

	const managePinCandidates = useMemo<StartPinnedFileItem[]>(() => {
		const result: StartPinnedFileItem[] = [];
		for (const node of treeFiles) {
			if (isBackupFile({ name: node.name, path: node.path })) continue;
			if (draftKeys.has(previewTabKey({ path: node.path, workspaceId: state.workspaceId }))) continue;
			const act = aiByPath.get(node.path);
			result.push({
				name: node.name,
				path: node.path,
				workspaceId: state.workspaceId,
				size: node.size,
				updatedAt: node.updatedAt,
				sourceSessionTitle: act?.sessionId ? (sessionTitleById.get(act.sessionId) ?? undefined) : undefined,
			});
		}
		return result;
	}, [aiByPath, draftKeys, sessionTitleById, state.workspaceId, treeFiles]);

	const hasActiveFilter = scope === "all" || Boolean(folderFilter) || draftsOnly || aiOnly || kind !== "all" || Boolean(query.trim());

	const recent = useMemo(() => {
		if (draftsOnly) {
			return drafts
				.map<RecentFile>((tab) => ({
					name: tab.name,
					path: tab.path,
					workspaceId: tab.workspaceId,
					occurredAt: Date.now(),
					event: "modified",
					size: tab.file?.size,
					updatedAt: tab.file?.updatedAt,
				}))
				.sort((a, b) => a.name.localeCompare(b.name));
		}
		return [...files.values()]
			.filter((file) => {
				if (draftKeys.has(previewTabKey(file)) || !matches(file)) return false;
				if (!hasActiveFilter && pinsExpanded && pinnedFiles.length > 0 && file.workspaceId === state.workspaceId && pinnedPathSet.has(file.path)) {
					return false;
				}
				return true;
			})
			.sort((a, b) => b.occurredAt - a.occurredAt || previewTabKey(a).localeCompare(previewTabKey(b)));
	}, [draftKeys, drafts, draftsOnly, files, hasActiveFilter, matches, pinnedFiles.length, pinnedPathSet, pinsExpanded, state.workspaceId]);

	const visible = expanded ? recent : recent.slice(0, COLLAPSED_COUNT);
	const grouped = groupRecentFilesByDay(visible);
	const formatDate = (value: number) => formatStartPageDate(
		value,
		i18n?.language || "zh-CN",
		(time) => t("workspaceStart.yesterdayAt", { time, defaultValue: `昨天 ${time}` }),
	);

	const togglePin = (path: string) => {
		const pinned = useWorkspaceStore.getState().togglePinnedFile(state.workspaceId, path);
		pushNotice({
			id: "start-pin",
			scope: "workspace",
			tone: "neutral",
			title: pinned
				? t("workspaceStart.pinnedNotice", { name: path.split("/").pop() ?? path, defaultValue: "已置顶到起始页" })
				: t("workspaceStart.unpinnedNotice", { name: path.split("/").pop() ?? path, defaultValue: "已取消置顶" }),
			duration: 2000,
		});
	};

	const resetFilters = () => {
		setQuery("");
		setSearchOpen(false);
		setScope("current");
		setFolderFilter(null);
		setDraftsOnly(false);
		setAiOnly(false);
		setKind("all");
	};

	const openWorkspaceFile = (file: StartFile) => {
		void useWorkspaceStore.getState().selectFile(file.path, undefined, file.workspaceId, { replaceStartTab: true });
	};

	const submitStartBtw = async () => {
		const question = btwDraft.trim();
		if (!question || btwSubmitting) return;
		setBtwSubmitting(true);
		try {
			setBtwDraft("");
			const tabId = await useBtwStore.getState().openGlobalQuestion(btwSessionId, question, {
				investigate: btwInvestigate,
				activeWorkspaceId: state.workspaceId,
			});
			if (tabId) useWorkspaceStore.getState().setActiveSurface("btw");
		} finally {
			setBtwSubmitting(false);
		}
	};

	const openDockedBtw = () => {
		if (recentBtwTab) {
			useBtwStore.getState().selectTab(btwSessionId, recentBtwTab.id);
			useBtwStore.getState().setDocked(true, btwSessionId);
			useWorkspaceStore.getState().setActiveSurface("btw");
			return;
		}
		void useBtwStore.getState().openInWorkspace(btwSessionId).then(() => {
			useWorkspaceStore.getState().setActiveSurface("btw");
		});
	};

	const openWorkspaceTerminal = () => {
		const created = useTerminalStore.getState().createTab("docked");
		if (!created) useTerminalStore.getState().openInWorkspace();
		useWorkspaceStore.getState().setActiveSurface("terminal");
	};

	const handleCreateQuickItem = async (mode: "md" | "code" | "dir") => {
		if (mode === "dir") {
			setNewDirName("");
			setCreateDirError("");
			setCreateDirOpen(true);
			return;
		}
		const suffix = new Date().toISOString().slice(11, 19).replace(/:/g, "");
		const name = mode === "md" ? `笔记-${suffix}.md` : `script_${suffix}.py`;
		const parentPath = scope === "current" && folderFilter ? folderFilter : "";
		const targetPath = parentPath ? `${parentPath}/${name}` : name;
		try {
			await useWorkspaceStore.getState().createItem(parentPath, name, "file");
			await useWorkspaceStore.getState().selectFile(targetPath, undefined, state.workspaceId, { replaceStartTab: true });
		} catch (err) {
			pushNotice({
				id: "start-create-err",
				scope: "workspace",
				tone: "danger",
				title: t("workspaceStart.createFailed", "创建失败"),
				description: err instanceof Error ? err.message : undefined,
				duration: 3200,
			});
		}
	};

	const submitCreateDir = async () => {
		const trimmed = newDirName.trim();
		if (!trimmed || creatingDir) return;
		if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
			setCreateDirError(t("workspaceStart.invalidFolderName", "文件夹名称不能包含路径分隔符"));
			return;
		}
		setCreatingDir(true);
		setCreateDirError("");
		try {
			await useWorkspaceStore.getState().createItem("", trimmed, "directory");
			setCreateDirOpen(false);
			setQuery("");
			setFolderFilter(trimmed);
			pushNotice({
				id: "start-mkdir",
				scope: "workspace",
				tone: "success",
				title: t("workspaceStart.folderCreated", "已创建文件夹 {{name}}", { name: trimmed }),
				duration: 2400,
			});
		} catch (err) {
			setCreateDirError(err instanceof Error ? err.message : t("workspaceStart.createRetry", "创建失败，请重试"));
		} finally {
			setCreatingDir(false);
		}
	};

	const handleUploadFiles = async (fileList: FileList | File[], targetDir?: string) => {
		const list = Array.from(fileList);
		if (list.length === 0) return;
		const destination = targetDir !== undefined ? targetDir : (scope === "current" && folderFilter ? folderFilter : "");
		try {
			await useWorkspaceStore.getState().uploadFiles(destination, list);
			pushNotice({
				id: "start-upload",
				scope: "workspace",
				tone: "success",
				title: destination
					? t("workspaceStart.uploadedToDir", "已上传 {{count}} 个文件到 {{dir}}/", { count: list.length, dir: destination })
					: t("workspaceStart.uploadedCount", "已上传 {{count}} 个文件", { count: list.length }),
				duration: 2400,
			});
		} catch (err) {
			pushNotice({
				id: "start-upload-err",
				scope: "workspace",
				tone: "danger",
				title: t("workspaceStart.uploadFailed", "上传失败"),
				description: err instanceof Error ? err.message : undefined,
				duration: 3200,
			});
		}
	};

	const handleUploadInput = (event: ChangeEvent<HTMLInputElement>) => {
		if (event.target.files?.length) void handleUploadFiles(event.target.files);
		event.target.value = "";
	};

	const handleDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragOver(false);
		const targetDir = scope === "current" && folderFilter ? folderFilter : "";
		if (event.dataTransfer.files?.length) {
			void handleUploadFiles(event.dataTransfer.files, targetDir);
			return;
		}
		const internalPath = event.dataTransfer.getData("application/x-inno-start-file");
		if (internalPath && targetDir && !internalPath.startsWith(`${targetDir}/`)) {
			void useWorkspaceStore.getState().moveItem(internalPath, targetDir).then(() => {
				pushNotice({
					id: "start-move",
					scope: "workspace",
					tone: "success",
					title: t("workspaceStart.movedToDir", "已移动到 {{dir}}/", { dir: targetDir }),
					duration: 2200,
				});
			});
		}
	};

	const fileItemProps = (file: RecentFile) => {
		const rowKey = previewTabKey(file);
		return {
			file,
			currentWorkspaceId: state.workspaceId,
			isPinned: file.workspaceId === state.workspaceId && pins.includes(`file:${file.path}`),
			isDraft: draftKeys.has(rowKey),
			sessionName: file.sessionId ? (sessionTitleById.get(file.sessionId) || t("sidebar.untitled")) : undefined,
			onOpenFile: openWorkspaceFile,
			onTogglePin: togglePin,
			onRequestRename: setRenameTarget,
		};
	};

	const sectionGroups = [
		["today", t("workspaceStart.groupToday", "今天")],
		["yesterday", t("workspaceStart.groupYesterday", "昨天")],
		["earlier", t("workspaceStart.groupEarlier", "更早")],
	] as const;

	return (
		<div
			ref={pageRef}
			className="inno-workspace-start inno-ws-start-page inno-centered-scroll relative h-full overflow-x-hidden overflow-y-auto bg-[var(--inno-background)] text-[var(--inno-text)]"
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes("application/x-inno-start-file")) {
					event.preventDefault();
					setDragOver(true);
				}
			}}
			onDragLeave={(event) => {
				if (event.currentTarget === event.target || !event.currentTarget.contains(event.relatedTarget as Node | null)) {
					setDragOver(false);
				}
			}}
			onDrop={handleDrop}
		>
			<input ref={uploadInputRef} type="file" multiple className="hidden" onChange={handleUploadInput} />

			{dragOver ? (
				<div className="pointer-events-none absolute inset-2.5 z-10 grid place-items-center rounded-[14px] border border-dashed border-inno-accent bg-inno-accent-soft text-inno-caption font-medium text-inno-accent">
					<span>
						{folderFilter
							? t("workspaceStart.dropToUploadDir", "释放鼠标即可上传到 {{dir}}/", { dir: folderFilter })
							: t("workspaceStart.dropToUploadRoot", "释放鼠标即可上传文件到当前工作区")}
					</span>
				</div>
			) : null}

			<div className="mx-auto max-w-[960px] px-[clamp(16px,4.65cqw,32px)] pt-6 pb-7">
				<div className="flex flex-col gap-5">
					<StartPageHeader
						activeWorkspaceId={state.workspaceId}
						workspaces={workspaces}
						loading={state.loading}
						treeOpen={treeOpen}
						onToggleTree={onToggleTree}
						onSelectWorkspace={(wsId) => { void useWorkspaceStore.getState().setActiveWorkspace(wsId); }}
						onRefresh={() => {
							void useWorkspaceStore.getState().loadTree();
							void useWorkspaceStore.getState().loadActivity();
						}}
						onUploadClick={() => uploadInputRef.current?.click()}
						onCreateQuickItem={(mode) => { void handleCreateQuickItem(mode); }}
						onOpenBtw={openDockedBtw}
						onOpenTerminal={openWorkspaceTerminal}
					/>

					<StartPageLaunchpad
						btwDraft={btwDraft}
						onBtwDraftChange={setBtwDraft}
						btwSubmitting={btwSubmitting}
						btwInvestigate={btwInvestigate}
						onBtwInvestigateChange={setBtwInvestigate}
						recentBtwTitle={recentBtwTab?.exchanges[0]?.question ?? (recentBtwTab ? t("workspaceStart.openRecentAsk", "继续辅助对话") : null)}
						onOpenRecentBtw={openDockedBtw}
						onSubmitBtw={() => { void submitStartBtw(); }}
					/>

					{state.error ? (
						<div role="alert" className="rounded-lg bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
							{t("workspaceStart.loadFailed")}
						</div>
					) : null}

					<DraftsNoticeBar
						drafts={drafts}
						workspaceName={workspaceName}
						onOpenDraft={(file) => {
							void useWorkspaceStore.getState().selectFile(file.path, undefined, file.workspaceId);
						}}
					/>

					{!hasActiveFilter ? (
						<StartPagePinnedGrid
							pinnedFiles={pinnedFiles}
							manageCandidates={managePinCandidates}
							pinnedPathSet={pinnedPathSet}
							previewTextByPath={previewTextByPath}
							expanded={pinsExpanded}
							onToggleExpanded={() => setPinsExpanded((prev) => !prev)}
							onOpenFile={openWorkspaceFile}
							onTogglePin={togglePin}
						/>
					) : null}

					<section aria-label={t("workspaceStart.recent")} className="flex flex-col gap-3 pt-0.5">
						<StartPageFilterBar
							scope={scope}
							onScopeChange={setScope}
							folderFilter={folderFilter}
							folders={topFolders.map((dir) => dir.name)}
							onFolderFilterChange={setFolderFilter}
							draftsOnly={draftsOnly}
							onDraftsOnlyChange={setDraftsOnly}
							aiOnly={aiOnly}
							onAiOnlyChange={setAiOnly}
							searchOpen={searchOpen}
							onSearchOpenChange={setSearchOpen}
							query={query}
							onQueryChange={setQuery}
							kind={kind}
							onKindChange={setKind}
							viewMode={viewMode}
							onViewModeChange={(mode) => {
								setViewMode(mode);
								writeViewMode(mode);
							}}
							onReset={resetFilters}
						/>

						{state.loading && !state.tree && recent.length === 0 ? (
							<WorkspaceStartFilesSkeleton viewMode={viewMode} />
						) : recent.length > 0 ? (
							viewMode === "grid" ? (
								<div className="inno-ws-recent-grid grid grid-cols-2 gap-[13px]">
									{visible.map((file) => (
										<StartPageFileGridCard
											key={previewTabKey(file)}
											{...fileItemProps(file)}
											previewText={file.workspaceId === state.workspaceId ? previewTextByPath.get(file.path) : undefined}
										/>
									))}
								</div>
							) : (
								<div className="flex flex-col">
									{sectionGroups.map(([bucket, label]) => {
										const list = grouped[bucket];
										if (list.length === 0) return null;
										return (
											<section key={bucket} className="mt-2 first:mt-0">
												<h3 className="mt-3 mb-1 text-xs font-medium text-inno-text-subtle">{label}</h3>
												<div className="flex flex-col">
													{list.map((file) => (
														<StartPageFileRow
															key={previewTabKey(file)}
															{...fileItemProps(file)}
															scope={scope}
															workspaceName={workspaceName(file.workspaceId)}
															timeText={formatDate(file.occurredAt)}
														/>
													))}
												</div>
											</section>
										);
									})}
								</div>
							)
						) : hasActiveFilter ? (
							<div role="status" className="py-10 text-center text-inno-caption text-inno-text-subtle">
								{t("workspaceStart.noMatches")}
							</div>
						) : drafts.length === 0 ? (
							<div className="flex flex-col items-center justify-center gap-2.5 py-12 text-center text-inno-text-subtle">
								<Folder size={28} strokeWidth={1.5} className="text-inno-accent" aria-hidden="true" />
								<p className="text-inno-caption">{t("workspaceStart.emptyWorkspaceHint", "这个工作区还没有文件")}</p>
								<div className="flex items-center gap-2">
									<Button type="button" variant="secondary" size="sm" shape="pill" onClick={() => { void handleCreateQuickItem("md"); }}>
										{t("workspaceStart.createMarkdown", "Markdown 文档")}
									</Button>
									<Button type="button" variant="secondary" size="sm" shape="pill" onClick={() => uploadInputRef.current?.click()}>
										{t("workspaceStart.uploadAction", "上传")}
									</Button>
								</div>
							</div>
						) : null}

						{recent.length > COLLAPSED_COUNT ? (
							<Button
								type="button"
								variant="link"
								size="sm"
								aria-expanded={expanded}
								onClick={() => setExpanded((prev) => !prev)}
								className="mx-auto my-2"
							>
								{expanded
									? t("workspaceStart.showLess")
									: t("workspaceStart.showMore", { count: recent.length - COLLAPSED_COUNT })}
							</Button>
						) : null}
					</section>

					{state.activityError ? (
						<p className="text-xs text-inno-text-subtle">{t("workspaceStart.activityFailed")}</p>
					) : null}
				</div>
			</div>

			<CreateFolderDialog
				open={createDirOpen}
				folderName={newDirName}
				error={createDirError}
				creating={creatingDir}
				onFolderNameChange={setNewDirName}
				onClose={() => setCreateDirOpen(false)}
				onSubmit={() => { void submitCreateDir(); }}
			/>

			{renameTarget ? (
				<RenameWorkspaceFileDialog
					key={renameTarget.path}
					file={renameTarget}
					onClose={() => setRenameTarget(null)}
					onRenamed={(oldPath, nextName) => {
						const slash = oldPath.lastIndexOf("/");
						const nextPath = slash >= 0 ? `${oldPath.slice(0, slash + 1)}${nextName}` : nextName;
						useWorkspaceStore.getState().renamePinnedFile(state.workspaceId, oldPath, nextPath);
					}}
				/>
			) : null}
		</div>
	);
});
