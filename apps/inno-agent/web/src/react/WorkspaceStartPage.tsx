import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowUp,
	Check,
	ChevronDown,
	ChevronUp,
	Code2,
	ExternalLink,
	Eye,
	FolderClosed,
	PanelLeftClose,
	PanelLeftOpen,
	Pin,
	RefreshCw,
	Search,
	X,
} from "lucide-react";
import { getWorkspaceFileExcerpt, workspaceFileUrl } from "../api/workspace.js";
import { appStore } from "../stores/app-store.js";
import { btwStore, resolveBtwSessionId } from "../stores/btw-store.js";
import { jobsStore } from "../stores/jobs-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { terminalStore } from "../stores/terminal-store.js";
import { workspaceStore, previewTabKey } from "../stores/workspace-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import type { WorkspaceTreeNode } from "../types/workspace.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { extensionOf, kindFromName } from "./chat/smart-input/kinds.js";
import { useStoreSnapshot } from "./hooks.js";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Input,
	MenuOption,
	pushNotice,
} from "./ui/index.js";

const COLLAPSED_COUNT = 6;
const EXCERPT_PREVIEW_EXTS = new Set([
	"md", "markdown", "txt", "json", "yaml", "yml", "toml", "xml", "csv", "tsv", "log", "env", "ini", "conf",
	"ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "rs", "go", "java", "kt", "c", "h", "cpp", "hpp", "cs",
	"rb", "php", "swift", "sh", "bash", "zsh", "sql", "html", "htm", "css", "scss", "less", "vue", "svelte",
	"docx", "pptx", "xlsx",
]);

function isExcerptPreviewable(name: string): boolean {
	// `extensionOf()` may include a leading dot (e.g. ".md"); normalize before lookup.
	return EXCERPT_PREVIEW_EXTS.has(extensionOf(name).replace(/^\./, "").toLowerCase());
}

interface QuickPreviewState {
	status: "loading" | "ready" | "error";
	excerpt?: string;
	meta?: string;
}

const FILE_FILTERS = ["all", "doc", "ppt", "xls", "image", "code"] as const;
type FileFilter = typeof FILE_FILTERS[number];
type FileEvent = "opened" | "modified" | "aiUpdated";

interface StartFile {
	name: string;
	path: string;
	workspaceId: string | null;
}

interface RecentFile extends StartFile {
	occurredAt: number;
	event: FileEvent;
	size?: number;
	sessionId?: string;
}

const CODE_EXTENSIONS = new Set([
	".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".yaml", ".yml",
	".toml", ".sh", ".bash", ".zsh", ".go", ".rs", ".java", ".c", ".cpp", ".h",
	".hpp", ".cs", ".rb", ".php", ".swift", ".kt", ".sql", ".html", ".css", ".scss", ".xml",
]);

function isCodeFile(name: string): boolean {
	return CODE_EXTENSIONS.has(extensionOf(name));
}

function collectFiles(nodes: WorkspaceTreeNode[]): WorkspaceTreeNode[] {
	return nodes.flatMap((node) => (node.type === "file" ? [node] : collectFiles(node.children ?? [])));
}

function formatFileSize(bytes?: number): string {
	if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function pinStorageKey(workspaceId: string | null): string {
	return `inno-start-pins:${workspaceId ?? "__temp__"}`;
}

function readPins(workspaceId: string | null): string[] {
	try {
		const raw = window.localStorage.getItem(pinStorageKey(workspaceId));
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

function writePins(workspaceId: string | null, pins: string[]): void {
	try {
		window.localStorage.setItem(pinStorageKey(workspaceId), JSON.stringify(pins));
	} catch {
		// Ignore storage quota or private-mode failures.
	}
}

/**
 * Redesigned workspace start page ("起始页"):
 * - Workspace switcher + plain inline utility actions (New / Upload / Terminal / Refresh)
 * - Global read-only "随便问问" entry that transitions seamlessly into the docked BtwDockedPanel tab
 * - Subdued unsaved drafts & pinned files/folders strip
 * - Search, scope, type (including code) & top-level folder quick-jump filters
 * - Recent files with source-session jump links, plus related sessions & terminal/jobs overview
 */
export function WorkspaceStartPage({ onToggleTree, treeOpen }: { onToggleTree?: () => void; treeOpen?: boolean } = {}) {
	const { t, i18n } = useTranslation();
	const listId = useId();
	const containerRef = useRef<HTMLDivElement | null>(null);
	const uploadInputRef = useRef<HTMLInputElement | null>(null);
	const [isWide, setIsWide] = useState(false);
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<"current" | "all">("current");
	const [kind, setKind] = useState<FileFilter>("all");
	const [folderFilter, setFolderFilter] = useState<string | null>(null);
	const [expanded, setExpanded] = useState(false);
	const [btwDraft, setBtwDraft] = useState("");
	const [btwInvestigate, setBtwInvestigate] = useState(true);
	const [dragOver, setDragOver] = useState(false);
	const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
	const [createDirOpen, setCreateDirOpen] = useState(false);
	const [newDirName, setNewDirName] = useState("");
	const [creatingDir, setCreatingDir] = useState(false);
	const [createDirError, setCreateDirError] = useState("");
	const [pins, setPins] = useState<string[]>(() => readPins(workspaceStore.activeWorkspaceId));
	const [inspectedKey, setInspectedKey] = useState<string | null>(null);
	const [previewCache, setPreviewCache] = useState<Record<string, QuickPreviewState>>({});
	const previewCacheRef = useRef<Record<string, QuickPreviewState>>({});
	previewCacheRef.current = previewCache;

	const state = useStoreSnapshot(workspaceStore, () => ({
		tree: workspaceStore.tree,
		tabs: workspaceStore.previewTabs,
		recent: workspaceStore.recentFiles,
		workspaceId: workspaceStore.activeWorkspaceId,
		loading: workspaceStore.isLoadingTree,
		error: workspaceStore.error,
		activity: workspaceStore.activity,
		activityError: workspaceStore.activityError,
	}));
	const workspaces = useStoreSnapshot(workspacesStore, () => workspacesStore.workspaces);
	const sessionSnapshot = useStoreSnapshot(sessionsStore, () => ({
		currentId: sessionsStore.currentSessionId,
		isWelcome: sessionsStore.isWelcomeView,
		sessions: sessionsStore.sessions,
	}));
	const btwSessionId = resolveBtwSessionId(sessionSnapshot.currentId, sessionSnapshot.isWelcome);
	const recentBtwTab = useStoreSnapshot(btwStore, () => {
		const tabs = btwStore.tabsFor(btwSessionId);
		return tabs.length > 0 ? tabs[tabs.length - 1] : null;
	});
	const terminalTabs = useStoreSnapshot(terminalStore, () => terminalStore.tabs);
	const jobs = useStoreSnapshot(jobsStore, () => jobsStore.jobs);

	useEffect(() => {
		const el = containerRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		// Use the panel's own width rather than viewport media queries: the window
		// can be >1200px while this split workspace pane is only ~520px wide.
		const update = () => setIsWide(el.clientWidth >= 780);
		update();
		const observer = new ResizeObserver(update);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	useEffect(() => {
		if (!workspaceStore.tree && !workspaceStore.isLoadingTree) {
			void workspaceStore.loadTree();
		}
	}, [state.workspaceId]);
	useEffect(() => {
		void workspaceStore.loadActivity();
	}, [state.workspaceId, state.tree]);
	useEffect(() => {
		setPins(readPins(state.workspaceId));
		setFolderFilter(null);
	}, [state.workspaceId]);
	useEffect(() => {
		setExpanded(false);
		setInspectedKey(null);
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
		const tabId = await btwStore.openGlobalQuestion(btwSessionId, question, {
			investigate: btwInvestigate,
			activeWorkspaceId: state.workspaceId,
		});
		if (tabId) {
			workspaceStore.setActiveSurface("btw");
		}
	};

	const openNewTerminalTab = () => {
		const created = terminalStore.createTab("docked");
		if (!created) terminalStore.openInWorkspace();
		workspaceStore.setActiveSurface("terminal");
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
			await workspaceStore.createItem(parentPath, name, "file");
			await workspaceStore.selectFile(targetPath, undefined, state.workspaceId, { replaceStartTab: true });
		} catch (err) {
			pushNotice({ id: "start-create-err", tone: "danger", title: "创建失败", description: err instanceof Error ? err.message : undefined, duration: 3200 });
		}
	};

	const handleConfirmCreateDir = async () => {
		const trimmed = newDirName.trim();
		if (!trimmed) {
			setCreateDirError("请输入文件夹名称");
			return;
		}
		if (trimmed.includes("/") || trimmed.includes("\\") || trimmed === "." || trimmed === "..") {
			setCreateDirError("文件夹名称不能包含斜杠或特殊路径符号");
			return;
		}
		setCreatingDir(true);
		setCreateDirError("");
		try {
			await workspaceStore.createItem("", trimmed, "directory");
			setCreateDirOpen(false);
			setNewDirName("");
			// Automatically open the newly created folder view below.
			setScope("current");
			setKind("all");
			setQuery("");
			setFolderFilter(trimmed);
			pushNotice({ id: "start-mkdir", tone: "success", title: `已创建文件夹 ${trimmed}`, duration: 2400 });
		} catch (err) {
			setCreateDirError(err instanceof Error ? err.message : "创建失败，请重试");
		} finally {
			setCreatingDir(false);
		}
	};

	const handleUploadFiles = async (fileList: FileList | File[], targetDir?: string) => {
		const list = Array.from(fileList);
		if (list.length === 0) return;
		const destination = targetDir !== undefined ? targetDir : (scope === "current" && folderFilter ? folderFilter : "");
		try {
			await workspaceStore.uploadFiles(destination, list);
			pushNotice({
				id: "start-upload",
				tone: "success",
				title: destination ? `已上传 ${list.length} 个文件到 ${destination}/` : `已上传 ${list.length} 个文件`,
				duration: 2400,
			});
		} catch (err) {
			pushNotice({ id: "start-upload-err", tone: "danger", title: "上传失败", description: err instanceof Error ? err.message : undefined, duration: 3200 });
		}
	};

	const handleDrop = (event: DragEvent<HTMLDivElement>) => {
		event.preventDefault();
		setDragOver(false);
		setDropTargetDir(null);
		const targetDir = scope === "current" && folderFilter ? folderFilter : "";
		if (event.dataTransfer.files?.length) {
			void handleUploadFiles(event.dataTransfer.files, targetDir);
			return;
		}
		const internalPath = event.dataTransfer.getData("application/x-inno-start-file");
		if (internalPath && targetDir && !internalPath.startsWith(`${targetDir}/`)) {
			void workspaceStore.moveItem(internalPath, targetDir).then(() => {
				pushNotice({ id: "start-move", tone: "success", title: `已移动到 ${targetDir}/`, duration: 2200 });
			});
		}
	};

	const handleDropOnFolder = (event: DragEvent<HTMLButtonElement>, dirPath: string) => {
		event.preventDefault();
		event.stopPropagation();
		setDragOver(false);
		setDropTargetDir(null);
		if (event.dataTransfer.files?.length) {
			void handleUploadFiles(event.dataTransfer.files, dirPath);
			return;
		}
		const internalPath = event.dataTransfer.getData("application/x-inno-start-file");
		if (internalPath && !internalPath.startsWith(`${dirPath}/`)) {
			void workspaceStore.moveItem(internalPath, dirPath).then(() => {
				pushNotice({ id: "start-move", tone: "success", title: `已移动到 ${dirPath}/`, duration: 2200 });
			});
		}
	};

	const relatedSessions = useMemo(() => {
		const activitySessionIds = new Set(
			state.activity.files.map((item) => item.sessionId).filter((id): id is string => Boolean(id)),
		);
		const active = sessionSnapshot.sessions.filter((item) => !item.archived);
		const prioritized = [
			...active.filter((item) => activitySessionIds.has(item.id)),
			...active.filter((item) => !activitySessionIds.has(item.id)),
		];
		return prioritized.slice(0, 4);
	}, [sessionSnapshot.sessions, state.activity.files]);

	const enabledJobs = useMemo(() => jobs.filter((job) => job.enabled !== false).slice(0, 3), [jobs]);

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
				className={`group relative flex items-center rounded-lg transition-colors ${
					isWide && activeInspectedKey === rowKey ? "bg-[var(--inno-surface-muted)]/65" : ""
				}`}
				onMouseEnter={() => {
					if (isWide) setInspectedKey(rowKey);
				}}
				onFocus={() => {
					if (isWide) setInspectedKey(rowKey);
				}}
			>
				<MenuOption
					onClick={() => void workspaceStore.selectFile(file.path, undefined, file.workspaceId, { replaceStartTab: true })}
					title={`${workspaceName(file.workspaceId)} / ${file.path}`}
					className="min-h-12 flex-1 gap-3 px-2.5 py-2"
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
											void sessionsStore.openSession(file.sessionId!);
										}}
										onKeyDown={(event) => {
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												event.stopPropagation();
												void sessionsStore.openSession(file.sessionId!);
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
						<button
							type="button"
							aria-label={isPinned ? "取消置顶" : "置顶"}
							title={isPinned ? "取消置顶" : "置顶"}
							className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
							onClick={(event) => {
								event.stopPropagation();
								togglePin(pinKey);
							}}
						>
							<Pin size={13} className={isPinned ? "fill-current" : ""} aria-hidden="true" />
						</button>
					</div>
				) : null}
			</div>
		);
	};

	const activeInspectedFile = useMemo(() => {
		if (!isWide || visible.length === 0) return null;
		if (inspectedKey) {
			const matched = visible.find((file) => previewTabKey(file) === inspectedKey);
			if (matched) return matched;
		}
		return visible[0] ?? null;
	}, [inspectedKey, isWide, visible]);
	const activeInspectedKey = activeInspectedFile ? previewTabKey(activeInspectedFile) : null;
	const activeInspectedFileRef = useRef<RecentFile | null>(null);
	activeInspectedFileRef.current = activeInspectedFile;

	// Fetch a lightweight opening excerpt (text/code + docx/pptx/xlsx) via the
	// bounded server endpoint. Depend only on primitive `[activeInspectedKey, isWide]`
	// so `setPreviewCache({ status: "loading" })` re-renders never cancel the in-flight fetch.
	useEffect(() => {
		const targetFile = activeInspectedFileRef.current;
		if (!isWide || !targetFile || !activeInspectedKey) return;
		if (!isExcerptPreviewable(targetFile.name)) return;
		const existing = previewCacheRef.current[activeInspectedKey];
		if (existing && (existing.status === "ready" || existing.status === "error")) return;

		let cancelled = false;
		const key = activeInspectedKey;
		const timer = window.setTimeout(() => {
			setPreviewCache((prev) => (prev[key] ? prev : { ...prev, [key]: { status: "loading" } }));
			void getWorkspaceFileExcerpt(targetFile.path, targetFile.workspaceId ?? undefined)
				.then((res) => {
					if (cancelled) return;
					setPreviewCache((prev) => ({
						...prev,
						[key]: { status: "ready", excerpt: res.excerpt, meta: res.meta },
					}));
				})
				.catch(() => {
					if (cancelled) return;
					setPreviewCache((prev) => ({ ...prev, [key]: { status: "error" } }));
				});
		}, 150);

		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [activeInspectedKey, isWide]);

	const renderInspector = () => {
		if (!activeInspectedFile || !activeInspectedKey) return null;
		const file = activeInspectedFile;
		const fileKind = kindFromName(file.name);
		const isCode = isCodeFile(file.name);
		const isImage = fileKind === "image";
		const canExcerptPreview = isExcerptPreviewable(file.name);
		const snippetState = previewCache[activeInspectedKey];
		const sizeText = formatFileSize(file.size);
		const directory = file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "";
		const extLabel = extensionOf(file.name).replace(/^\./, "").toUpperCase();
		const sessionName = file.sessionId ? sessionTitleById.get(file.sessionId) : undefined;
		const pinKey = `file:${file.path}`;
		const isPinned = file.workspaceId === state.workspaceId && pins.includes(pinKey);
		const fullTime = new Intl.DateTimeFormat(i18n.language || undefined, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		}).format(new Date(file.occurredAt));
		const metaSummary = [
			extLabel,
			sizeText,
			fullTime,
		].filter(Boolean).join(" · ");

		return (
			<section aria-label="文件速览" className="flex flex-col gap-3">
				{/* Title & single-line meta (avoid repeating filename when in root) */}
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0 flex-1">
						<div className="truncate text-sm font-semibold text-[var(--inno-text)]" title={file.name}>
							{file.name}
						</div>
						<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
							{directory ? `${directory}/ · ` : ""}{metaSummary}
						</div>
					</div>
					{file.workspaceId === state.workspaceId ? (
						<IconButton
							size="xs"
							aria-label={isPinned ? "取消置顶" : "置顶"}
							title={isPinned ? "取消置顶" : "置顶"}
							onClick={() => togglePin(pinKey)}
						>
							<Pin size={14} className={isPinned ? "fill-current text-[var(--inno-accent)]" : ""} aria-hidden="true" />
						</IconButton>
					) : null}
				</div>

				{/* Preview Surface: borderless soft tint for calm visual hierarchy */}
				{isImage ? (
					<div className="flex max-h-52 items-center justify-center overflow-hidden rounded-xl bg-[var(--inno-surface-muted)]/70 p-2">
						<img
							src={workspaceFileUrl(file.path, file.workspaceId ?? undefined)}
							alt={file.name}
							className="max-h-48 max-w-full rounded-lg object-contain"
							loading="lazy"
						/>
					</div>
				) : canExcerptPreview ? (
					<div className="relative max-h-52 overflow-hidden rounded-xl bg-[var(--inno-surface-muted)]/60 px-3 py-2.5">
						{!snippetState || snippetState.status === "loading" ? (
							<div className="space-y-2 py-1">
								<div className="h-2.5 w-3/4 animate-pulse rounded bg-[var(--inno-border)]" />
								<div className="h-2.5 w-full animate-pulse rounded bg-[var(--inno-border)]" />
								<div className="h-2.5 w-5/6 animate-pulse rounded bg-[var(--inno-border)]" />
								<div className="h-2.5 w-2/3 animate-pulse rounded bg-[var(--inno-border)]" />
							</div>
						) : snippetState.status === "error" ? (
							<p className="py-4 text-center text-xs text-[var(--inno-text-subtle)]">暂无法读取内容摘要</p>
						) : snippetState.excerpt || snippetState.meta ? (
							<>
								{snippetState.meta ? (
									<div className="mb-1.5 truncate text-xs font-medium text-[var(--inno-text-subtle)]">
										{snippetState.meta}
									</div>
								) : null}
								{snippetState.excerpt ? (
									<pre className={`whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--inno-text-muted)] ${isCode ? "font-mono" : "font-sans"}`}>
										{snippetState.excerpt}
									</pre>
								) : null}
								<div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--inno-surface-muted)] to-transparent" />
							</>
						) : (
							<p className="py-4 text-center text-xs text-[var(--inno-text-subtle)]">暂无可提取文本</p>
						)}
					</div>
				) : (
					<div className="flex flex-col items-center justify-center gap-2 rounded-xl bg-[var(--inno-surface-muted)]/60 px-4 py-6 text-center">
						<span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--inno-surface)] shadow-xs">
							{isCode
								? <Code2 size={22} className="text-[var(--inno-text-muted)]" aria-hidden="true" />
								: <FileTypeIcon kind={fileKind} size={22} />}
						</span>
						<span className="text-xs text-[var(--inno-text-subtle)]">
							{[extLabel ? `${extLabel} 文档` : "文件", sizeText].filter(Boolean).join(" · ")}
						</span>
					</div>
				)}

				{/* Actions + optional AI source session */}
				<div className="flex items-center justify-between gap-2">
					<Button
						size="xs"
						variant="secondary"
						onClick={() => void workspaceStore.selectFile(file.path, undefined, file.workspaceId, { replaceStartTab: true })}
					>
						<Eye size={13} aria-hidden="true" />
						打开预览
					</Button>
					{sessionName && file.sessionId ? (
						<button
							type="button"
							className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-[var(--inno-text-muted)] hover:text-[var(--inno-text)] hover:underline"
							title={sessionName}
							onClick={() => void sessionsStore.openSession(file.sessionId!)}
						>
							<span className="truncate">{sessionName}</span>
							<ExternalLink size={11} className="shrink-0" aria-hidden="true" />
						</button>
					) : null}
				</div>
			</section>
		);
	};

	const renderSideOverview = () => {
		if (relatedSessions.length === 0 && terminalTabs.length === 0 && enabledJobs.length === 0) return null;
		return (
			<div className="flex flex-col gap-5">
				{relatedSessions.length > 0 ? (
					<section aria-label="关联会话">
						<div className="mb-1.5 flex items-center justify-between px-1">
							<h3 className="text-xs font-medium text-[var(--inno-text-subtle)]">关联会话</h3>
							<button
								type="button"
								className="text-xs text-[var(--inno-text-muted)] hover:text-[var(--inno-text)] hover:underline"
								onClick={() => sessionsStore.beginNewSessionIn(state.workspaceId)}
							>
								+ 新对话
							</button>
						</div>
						<div className="flex flex-col">
							{relatedSessions.map((item) => (
								<button
									key={item.id}
									type="button"
									className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									onClick={() => void sessionsStore.openSession(item.id)}
								>
									<span className="truncate">{item.name || t("nav.newChat")}</span>
								</button>
							))}
						</div>
					</section>
				) : null}

				{terminalTabs.length > 0 || enabledJobs.length > 0 ? (
					<section aria-label="终端与任务">
						<div className="mb-1.5 flex items-center justify-between px-1">
							<h3 className="text-xs font-medium text-[var(--inno-text-subtle)]">终端与任务</h3>
							<button
								type="button"
								className="text-xs text-[var(--inno-text-muted)] hover:text-[var(--inno-text)] hover:underline"
								onClick={openNewTerminalTab}
							>
								+ 新建终端
							</button>
						</div>
						<div className="flex flex-col">
							{terminalTabs.map((tab) => (
								<button
									key={tab.id}
									type="button"
									className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									onClick={() => {
										terminalStore.selectTab(tab.id);
										workspaceStore.setActiveSurface("terminal");
									}}
								>
									<span className="flex min-w-0 items-center gap-2">
										<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-success)]" aria-hidden="true" />
										<span className="truncate">{t("terminal.tabLabel", { number: tab.number })}</span>
									</span>
									<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">终端</span>
								</button>
							))}
							{enabledJobs.map((job) => (
								<button
									key={job.id}
									type="button"
									className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									onClick={() => appStore.setPage("jobs")}
								>
									<span className="flex min-w-0 items-center gap-2">
										<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-border-strong)]" aria-hidden="true" />
										<span className="truncate">{job.name}</span>
									</span>
									<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">任务</span>
								</button>
							))}
						</div>
					</section>
				) : null}
			</div>
		);
	};

	const sideOverview = renderSideOverview();

	return (
		<div
			ref={containerRef}
			className="inno-centered-scroll relative h-full overflow-y-auto bg-[var(--inno-background)] text-[var(--inno-text)]"
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes("application/x-inno-start-file")) {
					event.preventDefault();
					setDragOver(true);
				}
			}}
			onDragLeave={(event) => {
				if (event.currentTarget === event.target) {
					setDragOver(false);
					setDropTargetDir(null);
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

			{dragOver && !dropTargetDir ? (
				<div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]/70 backdrop-blur-[1px]">
					<span className="rounded-lg bg-[var(--inno-surface)] px-4 py-2 text-sm font-medium text-[var(--inno-text)] shadow-sm">
						{scope === "current" && folderFilter
							? `松手放入当前文件夹「${folderFilter}/」`
							: `松手上传到「${workspaceName(state.workspaceId)}」`}
					</span>
				</div>
			) : null}

			{createDirOpen ? (
				<Dialog scoped label="新建文件夹" onClose={() => { if (!creatingDir) setCreateDirOpen(false); }}>
					<form
						className="flex w-full max-w-[360px] flex-col gap-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-4 text-[var(--inno-text)] shadow-lg"
						onSubmit={(event) => {
							event.preventDefault();
							void handleConfirmCreateDir();
						}}
					>
						<div className="flex items-center gap-2 text-sm font-medium">
							<FolderClosed size={16} className="text-[var(--inno-text-muted)]" aria-hidden="true" />
							<span>新建文件夹</span>
						</div>
						<Input
							data-autofocus
							value={newDirName}
							onChange={(event) => {
								setNewDirName(event.target.value);
								if (createDirError) setCreateDirError("");
							}}
							placeholder="输入文件夹名称…"
							aria-label="文件夹名称"
							disabled={creatingDir}
						/>
						{createDirError ? <p role="alert" className="text-xs text-[var(--inno-danger)]">{createDirError}</p> : null}
						<div className="flex items-center justify-end gap-2 pt-1">
							<Button type="button" size="sm" variant="secondary" disabled={creatingDir} onClick={() => setCreateDirOpen(false)}>
								取消
							</Button>
							<Button type="submit" size="sm" variant="primary" disabled={creatingDir || !newDirName.trim()}>
								{creatingDir ? "创建中…" : "创建并打开"}
							</Button>
						</div>
					</form>
				</Dialog>
			) : null}

			<div className={`mx-auto flex w-full flex-col gap-5 p-4 sm:p-6 ${isWide ? "max-w-5xl flex-row items-start gap-6" : "max-w-3xl"}`}>
				<div className="flex min-w-0 flex-1 flex-col gap-4">
					{/* Top Header: Workspace switcher + plain inline actions */}
					<header className="flex flex-wrap items-center justify-between gap-2">
						<div className="flex min-w-0 flex-1 items-baseline gap-2">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										className="-ml-1.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 py-0.5 text-base font-medium text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									>
										<span className="truncate">{workspaceName(state.workspaceId)}</span>
										<ChevronDown size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="start" sideOffset={4} className="min-w-[200px]">
									<DropdownMenuItem onSelect={() => void workspaceStore.setActiveWorkspace(null)}>
										<span className="flex-1 truncate">{t("workspace.tempWorkspaceLabel")}</span>
										{state.workspaceId === null ? <Check size={14} className="shrink-0" /> : null}
									</DropdownMenuItem>
									{workspaces.length > 0 ? <DropdownMenuSeparator /> : null}
									{workspaces.map((ws) => (
										<DropdownMenuItem key={ws.id} onSelect={() => void workspaceStore.setActiveWorkspace(ws.id)}>
											<span className="flex-1 truncate">{ws.name}</span>
											{state.workspaceId === ws.id ? <Check size={14} className="shrink-0" /> : null}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
							<span className="shrink-0 text-xs tabular-nums text-[var(--inno-text-subtle)]">
								{t("workspaceStart.fileCount", { count: recent.length })}
							</span>
						</div>

						<div className="flex shrink-0 items-center gap-0.5 text-xs">
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										className="inline-flex h-7 items-center gap-0.5 rounded-md px-2 font-medium text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
									>
										<span>新建</span>
										<ChevronDown size={12} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end" sideOffset={4} className="min-w-[152px]">
									<DropdownMenuItem onSelect={() => void handleCreateQuickItem("md")}>Markdown 文档</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => void handleCreateQuickItem("code")}>代码文件 (.py)</DropdownMenuItem>
									<DropdownMenuItem onSelect={() => void handleCreateQuickItem("dir")}>新建文件夹</DropdownMenuItem>
									<DropdownMenuSeparator />
									<DropdownMenuItem onSelect={openNewTerminalTab}>新建终端</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>

							<button
								type="button"
								className="h-7 rounded-md px-2 text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								onClick={() => uploadInputRef.current?.click()}
							>
								上传
							</button>

							<button
								type="button"
								className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								onClick={() => {
									terminalStore.openInWorkspace();
									workspaceStore.setActiveSurface("terminal");
								}}
							>
								{terminalTabs.length > 0 ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--inno-success)]" aria-hidden="true" /> : null}
								<span>终端</span>
							</button>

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
									void workspaceStore.loadTree();
									void workspaceStore.loadActivity();
								}}
							>
								<RefreshCw size={14} className={state.loading ? "animate-spin" : ""} />
							</IconButton>
						</div>
					</header>

					{/* Global "随便问问" Single-Row Entry (transitions seamlessly to BtwDockedPanel) */}
					<section aria-label={t("btw.title")} className="flex flex-col gap-1.5">
						<div className="flex items-center gap-2 rounded-xl border border-[var(--inno-border-strong)] bg-[var(--inno-surface)] px-3 py-1.5 transition-colors focus-within:border-[var(--inno-text-muted)]">
							<input
								type="text"
								value={btwDraft}
								onChange={(event) => setBtwDraft(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !event.shiftKey) {
										event.preventDefault();
										void submitStartBtw();
									}
								}}
								placeholder="随便问问，可查全局文件与历史对话…"
								aria-label="随便问问"
								className="min-w-0 flex-1 bg-transparent text-sm text-[var(--inno-text)] outline-none placeholder:text-[var(--inno-text-subtle)]"
							/>
							<button
								type="button"
								className="h-7 shrink-0 rounded-md px-2 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								title="开启后可只读检索全局工作区文件、历史会话与知识库，不会修改任何文件"
								onClick={() => setBtwInvestigate((prev) => !prev)}
							>
								{btwInvestigate ? "全局调查" : "纯快问"}
							</button>
							<button
								type="button"
								aria-label={t("btw.send")}
								disabled={!btwDraft.trim()}
								onClick={() => void submitStartBtw()}
								className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--inno-primary-bg)] text-[var(--inno-primary-fg)] transition-opacity disabled:opacity-25"
							>
								<ArrowUp size={14} strokeWidth={2} aria-hidden="true" />
							</button>
						</div>
						{recentBtwTab && recentBtwTab.exchanges[0]?.question ? (
							<div className="flex items-center gap-1.5 overflow-x-auto text-xs">
								<button
									type="button"
									className="max-w-[260px] truncate rounded-md px-2 py-0.5 text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
									onClick={() => {
										btwStore.selectTab(btwSessionId, recentBtwTab.id);
										btwStore.setDocked(true, btwSessionId);
										workspaceStore.setActiveSurface("btw");
									}}
								>
									继续：{recentBtwTab.exchanges[0].question}
								</button>
							</div>
						) : null}
					</section>

					{/* Subdued Unsaved Drafts + Pinned Strip */}
					{drafts.length > 0 || pinnedEntries.length > 0 ? (
						<section aria-label={t("workspaceStart.unsaved")} className="flex flex-wrap items-center gap-1.5">
							{drafts.map((file) => (
								<button
									key={previewTabKey(file)}
									type="button"
									title={`${workspaceName(file.workspaceId)} / ${file.path}`}
									className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md bg-[var(--inno-surface-muted)] px-2.5 text-xs text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-sidebar-active)]"
									onClick={() => workspaceStore.activatePreview(previewTabKey(file))}
								>
									<span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-warning)]" aria-hidden="true" />
									<span className="truncate">{file.name}</span>
									<span className="shrink-0 text-[var(--inno-text-subtle)]">{t("workspaceStart.unsavedBadge")}</span>
								</button>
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
												void workspaceStore.selectFile(entry.path, undefined, state.workspaceId, { replaceStartTab: true });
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
						</section>
					) : null}

					{/* Search + Scope + Inline Type & Folder Filter */}
					<div className="flex flex-col gap-2">
						<div className="flex items-center gap-2">
							<div className="flex h-8 flex-1 items-center gap-2 rounded-lg bg-[var(--inno-surface-muted)] px-2.5">
								<Search size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<input
									type="text"
									value={query}
									onChange={(event) => setQuery(event.target.value)}
									aria-label={t("workspaceStart.search")}
									placeholder={t("workspaceStart.search")}
									className="min-w-0 flex-1 bg-transparent text-sm text-[var(--inno-text)] outline-none placeholder:text-[var(--inno-text-subtle)]"
								/>
								{query ? (
									<button
										type="button"
										aria-label="清空搜索"
										className="text-xs text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
										onClick={() => setQuery("")}
									>
										<X size={13} aria-hidden="true" />
									</button>
								) : null}
							</div>
							<button
								type="button"
								aria-label={t("workspaceStart.scope")}
								className="h-8 shrink-0 rounded-lg px-2.5 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								onClick={() => {
									setScope((prev) => {
										const next = prev === "current" ? "all" : "current";
										if (next === "all") setFolderFilter(null);
										return next;
									});
								}}
							>
								{scope === "current" ? t("workspaceStart.scopeCurrent") : t("workspaceStart.scopeAll")}
							</button>
						</div>

						<div role="group" aria-label={t("workspaceStart.fileType")} className="flex flex-wrap items-center gap-1 text-xs">
							{FILE_FILTERS.map((value) => {
								const active = kind === value;
								return (
									<button
										key={value}
										type="button"
										aria-pressed={active}
										onClick={() => setKind(value)}
										className={`h-6 rounded-md px-2 transition-colors ${
											active
												? "bg-[var(--inno-surface-muted)] font-medium text-[var(--inno-text)]"
												: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
										}`}
									>
										{t(`workspaceStart.types.${value}`, value === "code" ? "代码" : value)}
									</button>
								);
							})}
						</div>

						{scope === "current" && topFolders.length > 0 ? (
							<div role="group" aria-label="工作区文件夹" className="flex flex-wrap items-center gap-1.5 text-xs">
								<span className="shrink-0 text-[var(--inno-text-subtle)]">目录</span>
								{topFolders.slice(0, 8).map((dir) => {
									const active = folderFilter === dir.path;
									const isDropTarget = dropTargetDir === dir.path;
									return (
										<button
											key={dir.path}
											type="button"
											aria-pressed={active}
											onClick={() => setFolderFilter((prev) => (prev === dir.path ? null : dir.path))}
											onDragOver={(event) => {
												if (event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes("application/x-inno-start-file")) {
													event.preventDefault();
													event.stopPropagation();
													setDropTargetDir(dir.path);
												}
											}}
											onDragLeave={() => {
												if (dropTargetDir === dir.path) setDropTargetDir(null);
											}}
											onDrop={(event) => handleDropOnFolder(event, dir.path)}
											className={`inline-flex h-6 items-center gap-1.5 rounded-md border px-2 transition-colors ${
												isDropTarget
													? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)]"
													: active
														? "border-[var(--inno-accent)]/40 bg-[var(--inno-accent-soft)] font-medium text-[var(--inno-accent)]"
														: "border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text-muted)] hover:border-[var(--inno-border-strong)] hover:text-[var(--inno-text)]"
											}`}
										>
											<FolderClosed size={12} className="shrink-0 opacity-75" aria-hidden="true" />
											<span className="max-w-[160px] truncate">{dir.name}</span>
										</button>
									);
								})}
							</div>
						) : null}
					</div>

					{state.error ? <p role="alert" className="text-sm text-[var(--inno-danger)]">{t("workspaceStart.loadFailed")}</p> : null}

					{/* Recent Files List */}
					<section aria-label={t("workspaceStart.recent")}>
						<div id={listId}>
							{(["today", "yesterday", "earlier"] as const).map((key) => {
								const entries = visible.filter((file) => group(file.occurredAt) === key);
								return entries.length ? (
									<div key={key} role="group" aria-label={t(`workspaceStart.${key}`)} className="mt-2 first:mt-0">
										<h4 className="px-2.5 py-1 text-xs text-[var(--inno-text-subtle)]">{t(`workspaceStart.${key}`)}</h4>
										{entries.map((file) => renderFileRow(file))}
									</div>
								) : null;
							})}
						</div>
						{recent.length > COLLAPSED_COUNT ? (
							<div className="mt-3 flex justify-center">
								<Button variant="ghost" size="sm" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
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
											? `文件夹「${folderFilter}/」暂无文件，可直接拖入文件到此页面或点击上方「上传」`
											: t(query.trim() || kind !== "all" || folderFilter ? "workspaceStart.noMatches" : "workspaceStart.empty")}
								</p>
							</div>
						) : null}
					</section>

					{state.activityError ? <p className="text-xs text-[var(--inno-text-subtle)]">{t("workspaceStart.activityFailed")}</p> : null}

					{/* Narrow-pane inline side overview */}
					{!isWide && sideOverview ? (
						<div className="border-t border-[var(--inno-border)] pt-4">
							{sideOverview}
						</div>
					) : null}
				</div>

				{/* Wide-pane right rail: File Quick Preview Inspector + Sessions & Tasks */}
				{isWide && (activeInspectedFile || sideOverview) ? (
					<aside className="sticky top-5 flex w-[310px] shrink-0 flex-col gap-6 self-start border-l border-[var(--inno-border)] pl-5">
						{renderInspector()}
						{activeInspectedFile && sideOverview ? (
							<div className="border-t border-[var(--inno-border)] pt-5">
								{sideOverview}
							</div>
						) : sideOverview}
					</aside>
				) : null}
			</div>
		</div>
	);
}
