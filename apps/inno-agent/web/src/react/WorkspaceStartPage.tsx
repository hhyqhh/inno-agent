import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
	Check,
	ChevronDown,
	ChevronUp,
	Code2,
	FolderClosed,
	PanelLeftClose,
	PanelLeftOpen,
	Pin,
	RefreshCw,
	X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { resolveBtwSessionId, useBtwStore } from "../stores/btw-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { kindFromName } from "./chat/smart-input/kinds.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	MenuOption,
	Tooltip,
	pushNotice,
} from "./ui/index.js";
import { StartPageFilterBar } from "./workspace/StartPageFilterBar.js";
import { CreateFolderDialog, StartPageLaunchpad } from "./workspace/StartPageLaunchpad.js";
import {
	COLLAPSED_COUNT,
	collectFiles,
	formatFileSize,
	isCodeFile,
	readPins,
	writePins,
	type FileEvent,
	type FileFilter,
	type RecentFile,
	type StartFile,
} from "./workspace/start-page-utils.js";

/**
 * Workspace start page ("起始页"):
 * - Minimal workspace switcher + refresh header
 * - Standalone "随便问问" composer card
 * - "打开" launchpad rows (Terminal / Auxiliary Chat / Upload / New)
 * - "最近文件" with subdued drafts/pins, search, directory dropdown & single-row type filters
 */
export function WorkspaceStartPage({ onToggleTree, treeOpen }: { onToggleTree?: () => void; treeOpen?: boolean } = {}) {
	const { t, i18n } = useTranslation();
	const listId = useId();
	const uploadInputRef = useRef<HTMLInputElement | null>(null);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<"current" | "all">("current");
	const [kind, setKind] = useState<FileFilter>("all");
	const [folderFilter, setFolderFilter] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [btwDraft, setBtwDraft] = useState("");
	const [btwInvestigate, setBtwInvestigate] = useState(true);
	const [dragOver, setDragOver] = useState(false);
	const [createDirOpen, setCreateDirOpen] = useState(false);
	const [newDirName, setNewDirName] = useState("");
	const [creatingDir, setCreatingDir] = useState(false);
	const [createDirError, setCreateDirError] = useState("");
	const [pins, setPins] = useState<string[]>(() => readPins(useWorkspaceStore.getState().activeWorkspaceId));

	const state = useWorkspaceStore(
		useShallow((s) => ({
			tree: s.tree,
			tabs: s.previewTabs,
			recent: s.recentFiles,
			workspaceId: s.activeWorkspaceId,
			loading: s.isLoadingTree,
			error: s.error,
			activity: s.activity,
			activityError: s.activityError,
		})),
	);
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
		return tabs.length > 0 ? tabs[tabs.length - 1] : null;
	});
	const terminalTabs = useTerminalStore((s) => s.tabs);

	useEffect(() => {
		const workspace = useWorkspaceStore.getState();
		if (!workspace.tree && !workspace.isLoadingTree) {
			void workspace.loadTree();
		}
	}, [state.workspaceId]);
	useEffect(() => {
		void useWorkspaceStore.getState().loadActivity();
	}, [state.workspaceId, state.tree]);
	useEffect(() => {
		setPins(readPins(state.workspaceId));
		setFolderFilter(null);
	}, [state.workspaceId]);
	useEffect(() => {
		setExpanded(false);
	}, [state.workspaceId, query, scope, kind, folderFilter]);

	const workspaceName = (id: string | null) =>
		id === null
			? t("workspace.tempWorkspaceLabel")
			: workspaces.find((item) => item.id === id)?.name
				|| (id === state.workspaceId ? state.tree?.name : null)
				|| t("workspaceStart.currentWorkspace");

	const sessionTitleById = useMemo(
		() => new Map(sessionSnapshot.sessions.map((item) => [item.id, item.name])),
		[sessionSnapshot.sessions],
	);

	const topFolders = useMemo(
		() => (state.tree?.children ?? []).filter(
			// Exclude hidden dot-folders (.skills, .inno-previews, .chat-images, etc.)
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

	const matches = (file: StartFile) => {
		const fileKind = kindFromName(file.name);
		const isCode = isCodeFile(file.name);
		const normalizedQuery = query.trim().toLocaleLowerCase();
		const activityEntry = file.workspaceId === state.workspaceId ? aiByPath.get(file.path) : undefined;
		const sessionLabel = activityEntry?.sessionId ? (sessionTitleById.get(activityEntry.sessionId) ?? "") : "";
		return !file.path.split("/").includes(".office-backups")
			&& !/\.backup-\d{13}-[a-f0-9-]{36}\.(xlsx|pptx)$/i.test(file.name)
			&& (scope === "all" || file.workspaceId === state.workspaceId)
			&& (!folderFilter || file.path.startsWith(`${folderFilter}/`))
			&& (
				kind === "all"
				|| (kind === "code" ? isCode : fileKind === kind || (kind === "doc" && fileKind === "pdf"))
			)
			&& `${file.name} ${file.path} ${workspaceName(file.workspaceId)} ${sessionLabel}`
				.toLocaleLowerCase()
				.includes(normalizedQuery);
	};

	const allDrafts = state.tabs
		.filter((tab) => tab.file && tab.isEditing && tab.editBuffer !== (tab.file.content ?? ""))
		.map((tab) => ({ ...tab, workspaceId: tab.workspaceId ?? null }));
	const drafts = allDrafts.filter(matches);
	const draftKeys = new Set(allDrafts.map(previewTabKey));

	const files = new Map<string, RecentFile>();
	const add = (file: StartFile, value: string | number, event: FileEvent, extra?: { size?: number; sessionId?: string }) => {
		const occurredAt = typeof value === "number" ? value : Date.parse(value);
		if (!Number.isFinite(new Date(occurredAt).getTime())) return;
		const key = previewTabKey(file);
		const previous = files.get(key);
		if (!previous || occurredAt > previous.occurredAt) {
			files.set(key, {
				...file,
				occurredAt,
				event,
				size: extra?.size ?? previous?.size,
				sessionId: extra?.sessionId ?? previous?.sessionId,
			});
		} else if (extra?.sessionId && !previous.sessionId) {
			files.set(key, { ...previous, sessionId: extra.sessionId });
		}
	};

	for (const file of state.recent) {
		if (
			!file.workspaceId?.startsWith("channel-")
			&& (file.workspaceId === state.workspaceId || file.workspaceId === null || workspaces.some((ws) => ws.id === file.workspaceId))
		) {
			const node = file.workspaceId === state.workspaceId ? treeByPath.get(file.path) : undefined;
			const act = file.workspaceId === state.workspaceId ? aiByPath.get(file.path) : undefined;
			add(file, file.openedAt, "opened", { size: node?.size, sessionId: act?.sessionId });
		}
	}
	for (const file of treeFiles) {
		const owned = { name: file.name, path: file.path, workspaceId: state.workspaceId };
		const act = aiByPath.get(file.path);
		if (file.updatedAt) add(owned, file.updatedAt, "modified", { size: file.size, sessionId: act?.sessionId });
		if (act?.lastSeenAt) add(owned, act.lastSeenAt, "aiUpdated", { size: file.size, sessionId: act.sessionId });
	}

	const recent = [...files.values()]
		.filter((file) => !draftKeys.has(previewTabKey(file)) && matches(file))
		.sort((a, b) => b.occurredAt - a.occurredAt || previewTabKey(a).localeCompare(previewTabKey(b)));
	const visible = expanded ? recent : recent.slice(0, COLLAPSED_COUNT);

	const now = new Date();
	const yesterday = new Date(now);
	yesterday.setDate(yesterday.getDate() - 1);
	const group = (value: number) => {
		const day = new Date(value).toDateString();
		return day === now.toDateString() ? "today" : day === yesterday.toDateString() ? "yesterday" : "earlier";
	};
	const formatDate = (value: number) => {
		const parsed = new Date(value);
		const text = new Intl.DateTimeFormat(
			i18n?.language || "zh-CN",
			group(value) === "today"
				? { hour: "2-digit", minute: "2-digit" }
				: { year: parsed.getFullYear() === now.getFullYear() ? undefined : "numeric", month: "short", day: "numeric" },
		).format(parsed);
		return <time dateTime={parsed.toISOString()}>{text}</time>;
	};

	const togglePin = (pinKey: string) => {
		setPins((prev) => {
			const next = prev.includes(pinKey) ? prev.filter((item) => item !== pinKey) : [pinKey, ...prev].slice(0, 12);
			writePins(state.workspaceId, next);
			return next;
		});
	};

	const submitStartBtw = async (overrideQuestion?: string) => {
		const question = (overrideQuestion ?? btwDraft).trim();
		if (!question) return;
		if (overrideQuestion === undefined) setBtwDraft("");
		const tabId = await useBtwStore.getState().openGlobalQuestion(btwSessionId, question, {
			investigate: btwInvestigate,
			activeWorkspaceId: state.workspaceId,
		});
		if (tabId) {
			useWorkspaceStore.getState().setActiveSurface("btw");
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
		useTerminalStore.getState().openInWorkspace();
		useWorkspaceStore.getState().setActiveSurface("terminal");
	};

	const openNewTerminalTab = () => {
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
		const suffix = Date.now().toString().slice(-4);
		const name = mode === "md" ? `笔记-${suffix}.md` : `script_${suffix}.py`;
		const parentPath = scope === "current" && folderFilter ? folderFilter : "";
		const targetPath = parentPath ? `${parentPath}/${name}` : name;
		try {
			await useWorkspaceStore.getState().createItem(parentPath, name, "file");
			await useWorkspaceStore.getState().selectFile(targetPath, undefined, state.workspaceId, { replaceStartTab: true });
		} catch (err) {
			pushNotice({ id: "start-create-err", scope: "workspace", tone: "danger", title: t("workspaceStart.createFailed", "创建失败"), description: err instanceof Error ? err.message : undefined, duration: 3200 });
		}
	};

	const handleConfirmCreateDir = async () => {
		const trimmed = newDirName.trim();
		if (!trimmed) {
			setCreateDirError(t("workspaceStart.folderNameRequired", "请输入文件夹名称"));
			return;
		}
		if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
			setCreateDirError(t("workspaceStart.folderNameInvalid", "文件夹名称不能包含斜杠或特殊路径符号"));
			return;
		}
		setCreatingDir(true);
		setCreateDirError("");
		try {
			await useWorkspaceStore.getState().createItem("", trimmed, "directory");
			setCreateDirOpen(false);
			setNewDirName("");
			// Automatically open the newly created folder view below.
			setScope("current");
			setKind("all");
			setQuery("");
			setFolderFilter(trimmed);
			pushNotice({ id: "start-mkdir", scope: "workspace", tone: "success", title: t("workspaceStart.folderCreated", "已创建文件夹 {{name}}", { name: trimmed }), duration: 2400 });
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
			pushNotice({ id: "start-upload-err", scope: "workspace", tone: "danger", title: t("workspaceStart.uploadFailed", "上传失败"), description: err instanceof Error ? err.message : undefined, duration: 3200 });
		}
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
				pushNotice({ id: "start-move", scope: "workspace", tone: "success", title: t("workspaceStart.movedToDir", "已移动到 {{dir}}/", { dir: targetDir }), duration: 2200 });
			});
		}
	};

	const pinnedEntries = useMemo(() => {
		const result: Array<{ key: string; type: "dir" | "file"; label: string; path: string }> = [];
		for (const key of pins) {
			if (key.startsWith("dir:")) {
				const path = key.slice(4);
				if (topFolders.some((dir) => dir.path === path)) {
					result.push({ key, type: "dir", label: `${path}/`, path });
				}
			} else if (key.startsWith("file:")) {
				const path = key.slice(5);
				const node = treeByPath.get(path);
				const label = node?.name ?? path.split("/").pop() ?? path;
				if (label) result.push({ key, type: "file", label, path });
			}
		}
		return result;
	}, [pins, topFolders, treeByPath]);

	const renderFileRow = (file: RecentFile) => {
		const rowKey = previewTabKey(file);
		const directory = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
		const location = [scope === "all" ? workspaceName(file.workspaceId) : "", directory].filter(Boolean).join(" / ");
		const sizeText = formatFileSize(file.size);
		const sessionName = file.sessionId ? sessionTitleById.get(file.sessionId) : undefined;
		const pinKey = `file:${file.path}`;
		const isPinned = file.workspaceId === state.workspaceId && pins.includes(pinKey);
		const isCode = isCodeFile(file.name);

		return (
			<div
				key={rowKey}
				draggable={file.workspaceId === state.workspaceId}
				onDragStart={(event) => {
					if (file.workspaceId !== state.workspaceId) return;
					event.dataTransfer.setData("application/x-inno-start-file", file.path);
					event.dataTransfer.effectAllowed = "move";
				}}
				className="group relative -mx-2 flex items-center rounded-lg transition-colors"
			>
				<MenuOption
					onClick={() => void useWorkspaceStore.getState().selectFile(file.path, undefined, file.workspaceId, { replaceStartTab: true })}
					title={`${workspaceName(file.workspaceId)} / ${file.path}`}
					className="min-h-12 flex-1 gap-3 px-2 py-2"
				>
					<span className="flex h-5 w-5 shrink-0 items-center justify-center">
						{isCode ? <Code2 size={16} className="text-[var(--inno-text-muted)]" aria-hidden="true" /> : <FileTypeIcon kind={kindFromName(file.name)} size={16} />}
					</span>
					<span className="min-w-0 flex-1">
						<span className="flex items-baseline gap-2 min-w-0">
							<span className="truncate text-sm font-medium text-[var(--inno-text)]">{file.name}</span>
							{location ? <span className="truncate text-xs text-[var(--inno-text-subtle)]">{location}</span> : null}
						</span>
						{sizeText || sessionName ? (
							<span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
								{sizeText ? <span className="shrink-0 tabular-nums">{sizeText}</span> : null}
								{sizeText && sessionName ? <span aria-hidden="true">·</span> : null}
								{sessionName && file.sessionId ? (
									<span
										role="link"
										tabIndex={0}
										className="truncate text-[var(--inno-text-muted)] hover:underline"
										onClick={(event) => {
											event.stopPropagation();
											void useSessionsStore.getState().openSession(file.sessionId!);
										}}
										onKeyDown={(event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												event.stopPropagation();
												void useSessionsStore.getState().openSession(file.sessionId!);
											}
										}}
									>
										{sessionName} ↗
									</span>
								) : null}
							</span>
						) : null}
					</span>
					<span className="shrink-0 text-right text-xs tabular-nums text-[var(--inno-text-subtle)] transition-opacity group-hover:opacity-0">
						{formatDate(file.occurredAt)}
					</span>
				</MenuOption>
				{file.workspaceId === state.workspaceId ? (
					<div className="pointer-events-none absolute right-2 flex items-center gap-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
						<IconButton
							size="compact"
							variant="ghost"
							aria-label={isPinned ? "取消置顶" : "置顶"}
							title={isPinned ? "取消置顶" : "置顶"}
							className="h-7 w-7"
							onClick={(event) => {
								event.stopPropagation();
								togglePin(pinKey);
							}}
						>
							<Pin size={13} className={isPinned ? "fill-current" : ""} aria-hidden="true" />
						</IconButton>
					</div>
				) : null}
			</div>
		);
	};

	return (
		<div
			className="inno-workspace-start inno-centered-scroll relative h-full overflow-y-auto bg-[var(--inno-background)] text-[var(--inno-text)]"
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes("application/x-inno-start-file")) {
					event.preventDefault();
					setDragOver(true);
				}
			}}
			onDragLeave={(event) => {
				if (event.currentTarget === event.target) {
					setDragOver(false);
				}
			}}
			onDrop={handleDrop}
		>
			<input
				ref={uploadInputRef}
				type="file"
				multiple
				className="hidden"
				onChange={(event) => {
					if (event.target.files?.length) void handleUploadFiles(event.target.files);
					event.target.value = "";
				}}
			/>

			{dragOver ? (
				<div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]/70 backdrop-blur-[1px]">
					<span className="rounded-lg bg-[var(--inno-surface)] px-4 py-2 text-sm font-medium text-[var(--inno-text)] shadow-sm">
						{scope === "current" && folderFilter
							? t("workspaceStart.dropIntoFolder", "松手放入当前文件夹「{{folder}}/」", { folder: folderFilter })
							: t("workspaceStart.dropIntoWorkspace", "松手上传到「{{workspace}}」", { workspace: workspaceName(state.workspaceId) })}
					</span>
				</div>
			) : null}

			<CreateFolderDialog
				open={createDirOpen}
				name={newDirName}
				error={createDirError}
				creating={creatingDir}
				onNameChange={(value) => {
					setNewDirName(value);
					if (createDirError) setCreateDirError("");
				}}
				onClose={() => setCreateDirOpen(false)}
				onConfirm={() => { void handleConfirmCreateDir(); }}
			/>

			{/* Fixed padding avoids a 4px vertical/horizontal jump when expanding a narrow desktop window across the 640px (sm:) viewport breakpoint. */}
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-6">
				<div className="flex min-w-0 flex-1 flex-col gap-6">
					{/* Top Header: Workspace switcher + minimal icon actions */}
					<header className="flex items-center justify-between gap-2">
						<div className="min-w-0 flex-1">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										className="inno-workspace-start-title -ml-2 inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-[length:var(--inno-font-size-body-lg)] font-semibold leading-[1.3] tracking-tight text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									>
										<span className="truncate">{workspaceName(state.workspaceId)}</span>
										<ChevronDown size={18} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" sideOffset={4} className="min-w-[200px]">
									<DropdownMenuItem onSelect={() => void useWorkspaceStore.getState().setActiveWorkspace(null)}>
										<span className="flex-1 truncate">{t("workspace.tempWorkspaceLabel")}</span>
										{state.workspaceId === null ? <Check size={14} className="shrink-0" /> : null}
									</DropdownMenuItem>
									{workspaces.length > 0 ? <DropdownMenuSeparator /> : null}
									{workspaces.map((ws) => (
										<DropdownMenuItem key={ws.id} onSelect={() => void useWorkspaceStore.getState().setActiveWorkspace(ws.id)}>
											<span className="flex-1 truncate">{ws.name}</span>
											{state.workspaceId === ws.id ? <Check size={14} className="shrink-0" /> : null}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						</div>

						<div className="flex shrink-0 items-center gap-1">
							{onToggleTree ? (
								<IconButton size="xs" aria-label={t("nav.files")} title={t("nav.files")} aria-expanded={treeOpen} onClick={onToggleTree}>
									{treeOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
								</IconButton>
							) : null}

							<IconButton
								size="xs"
								aria-label={t("workspaceStart.refresh")}
								title={t("workspaceStart.refresh")}
								disabled={state.loading}
								onClick={() => {
									void useWorkspaceStore.getState().loadTree();
									void useWorkspaceStore.getState().loadActivity();
								}}
							>
								<RefreshCw size={14} className={state.loading ? "animate-spin" : ""} />
							</IconButton>
						</div>
					</header>

					<StartPageLaunchpad
						btwDraft={btwDraft}
						onBtwDraftChange={setBtwDraft}
						btwInvestigate={btwInvestigate}
						onToggleBtwInvestigate={() => setBtwInvestigate((prev) => !prev)}
						recentBtwQuestion={recentBtwTab?.exchanges[0]?.question}
						onSubmitBtw={() => { void submitStartBtw(); }}
						onOpenDockedBtw={openDockedBtw}
						terminalCount={terminalTabs.length}
						onOpenTerminal={openWorkspaceTerminal}
						onTriggerUpload={() => uploadInputRef.current?.click()}
						onCreateQuickItem={(mode) => { void handleCreateQuickItem(mode); }}
						onOpenNewTerminalTab={openNewTerminalTab}
					/>

					{/* Section 2: "最近文件" — Minimal search + single unified filter dropdown */}
					<div className="flex flex-col gap-3 border-t border-[var(--inno-border)] pt-5">
						<div className="flex items-baseline gap-2">
							<h3 className="text-sm font-semibold text-[var(--inno-text)]">最近文件</h3>
							<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
								{t("workspaceStart.fileCount", { count: recent.length })}
							</span>
						</div>

						{drafts.length > 0 || pinnedEntries.length > 0 ? (
							<div role="region" aria-label={t("workspaceStart.unsaved")} className="flex flex-wrap items-center gap-1.5">
								{drafts.map((file) => (
									<Tooltip key={previewTabKey(file)} label={`${workspaceName(file.workspaceId)} / ${file.path}`} tier="info">
										<button
											type="button"
											className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md bg-[var(--inno-surface-muted)] px-2.5 text-xs text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-sidebar-active)]"
											onClick={() => useWorkspaceStore.getState().activatePreview(previewTabKey(file))}
										>
											<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-warning)]" aria-hidden="true" />
											<span className="truncate">{file.name}</span>
											<span className="shrink-0 text-[var(--inno-text-subtle)]">{t("workspaceStart.unsavedBadge")}</span>
										</button>
									</Tooltip>
								))}
								{pinnedEntries.map((entry) => (
									<span
										key={entry.key}
										className="group inline-flex h-7 max-w-full items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] pl-2.5 pr-1.5 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-sidebar-active)] hover:text-[var(--inno-text)]"
									>
										<button
											type="button"
											className="truncate"
											onClick={() => {
												if (entry.type === "dir") {
													setFolderFilter((prev) => (prev === entry.path ? null : entry.path));
												} else {
													void useWorkspaceStore.getState().selectFile(entry.path, undefined, state.workspaceId, { replaceStartTab: true });
												}
											}}
										>
											{entry.label}
										</button>
										<button
											type="button"
											aria-label={`取消置顶 ${entry.label}`}
											className="flex h-4 w-4 items-center justify-center rounded opacity-50 transition-opacity hover:opacity-100"
											onClick={() => togglePin(entry.key)}
										>
											<X size={11} aria-hidden="true" />
										</button>
									</span>
								))}
							</div>
						) : null}

						<StartPageFilterBar
							query={query}
							onQueryChange={setQuery}
							scope={scope}
							onScopeChange={setScope}
							kind={kind}
							onKindChange={setKind}
							folderFilter={folderFilter}
							onFolderFilterChange={setFolderFilter}
							topFolders={topFolders}
						/>

						{state.error ? <p role="alert" className="text-sm text-[var(--inno-danger)]">{t("workspaceStart.loadFailed")}</p> : null}

						<section aria-label={t("workspaceStart.recent")}>
							<div id={listId}>
								{(["today", "yesterday", "earlier"] as const).map((key) => {
									const entries = visible.filter((file) => group(file.occurredAt) === key);
									return entries.length ? (
										<div key={key} role="group" aria-label={t(`workspaceStart.${key}`)} className="mt-2 first:mt-0">
											<h4 className="py-1 text-xs text-[var(--inno-text-subtle)]">{t(`workspaceStart.${key}`)}</h4>
											{entries.map((file) => renderFileRow(file))}
										</div>
									) : null;
								})}
							</div>
							{recent.length > COLLAPSED_COUNT ? (
								<div className="mt-2 flex justify-center">
									<Button variant="ghost" size="sm" shape="pill" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
										{expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
										{t(expanded ? "workspaceStart.showLess" : "workspaceStart.showMore", { count: recent.length - COLLAPSED_COUNT })}
									</Button>
								</div>
							) : null}
							{!recent.length && !drafts.length ? (
								<div className="flex flex-col items-center gap-3 py-10 text-center text-sm text-[var(--inno-text-muted)]">
									<FolderClosed size={26} strokeWidth={1.5} className="text-[var(--inno-text-subtle)]" />
									<p role="status">
										{state.loading
											? t("workspaceStart.loading")
											: folderFilter && !query.trim() && kind === "all"
												? `文件夹「${folderFilter}/」暂无文件，可直接拖入文件到此页面或点击上方「上传文件」`
												: t(query.trim() || kind !== "all" || folderFilter ? "workspaceStart.noMatches" : "workspaceStart.empty")}
									</p>
								</div>
							) : null}
						</section>
					</div>

					{state.activityError ? <p className="text-xs text-[var(--inno-text-subtle)]">{t("workspaceStart.activityFailed")}</p> : null}
				</div>
			</div>
		</div>
	);
}
