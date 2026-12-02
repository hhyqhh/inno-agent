import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DragDropManager } from "dnd-core";
import { Tree, type NodeRendererProps } from "react-arborist";
import { RefreshCw, Upload, Trash2, ChevronLeft, ChevronRight, File, FileText, FileType, Folder, FolderOpen, Globe, Pencil, Save, X, PanelLeftClose, PanelLeftOpen, Check, FileCode2, Search, Puzzle, WandSparkles, ChevronDown, ArrowUpDown, Plus, MessageSquarePlus, EyeOff } from "lucide-react";
import { skillsStore } from "../stores/skills-store.js";
import { appStore } from "../stores/app-store.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { skillRawUrl } from '../api/skills.js';
import type { SkillDisplayCopy, SkillInfo, SkillLibraryItem } from "../types/skills.js";
import type { WorkspaceFileDetail, WorkspaceFileKind, WorkspaceTreeNode } from "../types/workspace.js";
import { type ArboristNode, toArboristNodes } from "../types/workspace.js";
import { normalizeMarkdownMath } from "../utils/markdown-math.js";
import { groupByCategory, matchesQuery } from "../utils/category-grouping.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../i18n/skill-descriptions.js";
import { useStoreSnapshot } from "./hooks.js";
import { Spinner } from "./ui/Spinner.js";
import { WorkingLogo } from "./chat/WorkingLogo.js";
import { LazyCodeEditor } from "./LazyCodeEditor.js";
import { LazyMarkdownEditor } from "./LazyMarkdownEditor.js";
import { FileName } from "./FileName.js";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	IconButton,
	Input,
	pushNotice,
	RollingLabel,
	Skeleton,
	Switch,
	TabPanel,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
	workbenchPageTabClass,
} from "./ui/index.js";
import { InstalledSkillRow, LibrarySkillRow } from "./skills/SkillRow.js";
import { SkillBadge } from "./skills/SkillGlyph.js";
import { FeaturedSkillsShowcase } from "./skills/FeaturedSkillsShowcase.js";
import { stripSkillFrontmatter } from "../utils/skill-markdown.js";
import { SkillDetailModal } from "./skills/SkillDetailModal.js";
import { SkillScenarioModal } from "./skills/SkillScenarioModal.js";
import "@earendil-works/pi-web-ui";

/* ---------- helpers (same as WorkspaceBrowser) ---------- */

function formatSize(size = 0): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function nodeIcon(name: string, isDir: boolean, isOpen: boolean) {
	if (isDir) return isOpen ? <FolderOpen size={14} /> : <Folder size={14} />;
	const lower = name.toLowerCase();
	if (lower.endsWith(".md")) return <FileText size={14} />;
	if (lower.endsWith(".pdf")) return <FileType size={14} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={14} />;
	return <File size={14} />;
}

function isEditable(kind: WorkspaceFileKind): boolean {
	return kind === "markdown" || kind === "text";
}

function findSkillReadme(nodes: WorkspaceTreeNode[]): WorkspaceTreeNode | null {
	for (const node of nodes) {
		if (node.type === "file" && node.name.toLowerCase() === "skill.md") return node;
		const nested = node.children ? findSkillReadme(node.children) : null;
		if (nested) return nested;
	}
	return null;
}

function langFromName(name: string): string {
	const ext = name.slice(name.lastIndexOf(".")).toLowerCase();
	const map: Record<string, string> = {
		".ts": "typescript", ".tsx": "tsx", ".js": "javascript", ".jsx": "jsx",
		".mjs": "javascript", ".cjs": "javascript",
		".py": "python", ".rb": "ruby", ".go": "go", ".rs": "rust",
		".java": "java", ".kt": "kotlin", ".swift": "swift", ".c": "c", ".cpp": "cpp", ".h": "c",
		".css": "css", ".scss": "scss", ".less": "less",
		".html": "html", ".htm": "html", ".xml": "xml", ".svg": "xml",
		".json": "json", ".jsonl": "json",
		".yaml": "yaml", ".yml": "yaml", ".toml": "toml",
		".sh": "bash", ".bash": "bash", ".zsh": "bash",
		".sql": "sql", ".graphql": "graphql",
		".md": "markdown", ".markdown": "markdown",
		".txt": "plaintext", ".log": "plaintext", ".csv": "plaintext",
	};
	return map[ext] ?? "plaintext";
}

function SkillHtmlPreview({ file }: { file: WorkspaceFileDetail }) {
  // Omit allow-same-origin so untrusted skill HTML cannot access window.top or app APIs.
  return <iframe className="h-full w-full border-0 bg-[var(--inno-surface)]" sandbox="allow-scripts" srcDoc={file.content ?? ""} title={file.name} />;
}

/* ---------- File Preview ---------- */

function FilePreview({ file, skillName, isLoading }: { file: WorkspaceFileDetail; skillName: string; isLoading: boolean }) {
	const { t } = useTranslation();
	if (isLoading) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-2.5 text-xs text-[var(--inno-text-muted)]">
				<WorkingLogo />
				<span>{t("preview.loadingFile", "Loading...")}</span>
			</div>
		);
	}
	if (file.kind === "markdown") {
		const raw = file.content ?? "";
		const displayContent = file.name.toLowerCase() === "skill.md" ? stripSkillFrontmatter(raw) : raw;
		return <div className="h-full overflow-y-auto px-6 py-5"><markdown-artifact content={normalizeMarkdownMath(displayContent)} /></div>;
	}
	if (file.kind === "html") return <SkillHtmlPreview file={file} />;
	if (file.kind === "pdf") return <iframe className="h-full w-full border-0 bg-[var(--inno-surface)]" src={file.url ?? skillRawUrl(skillName, file.path)} title={file.name} />;
	if (file.kind === "image") {
		return (
			<div className="flex h-full items-center justify-center overflow-auto bg-[var(--inno-surface-muted)] p-4">
				<img className="max-h-full max-w-full object-contain" src={file.url ?? skillRawUrl(skillName, file.path)} alt={file.name} />
			</div>
		);
	}
	if (file.kind === "binary") {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-[var(--inno-text-muted)]">
				<div className="text-lg font-medium text-[var(--inno-text)]">{file.name}</div>
				<div>{t("preview.binaryFile", "Binary file")} · {formatSize(file.size)}</div>
				<Button
					variant="secondary"
					size="xs"
					className="mt-2"
					onClick={() => skillsStore.openAsText()}
				>
					<FileCode2 size={14} />
					{t("preview.openAsText", "Open as Text")}
				</Button>
			</div>
		);
	}
	const lang = langFromName(file.name);
	return (
		<LazyCodeEditor
			value={file.content ?? ""}
			lang={lang}
			readOnly
		/>
	);
}

/* ---------- Tree Node ---------- */

function SkillFileNode({ node, style, dragHandle }: NodeRendererProps<ArboristNode>) {
	const selected = node.isSelected;
	const isDir = !node.isLeaf;
	return (
		<div
			ref={dragHandle}
			style={style}
			className={`group flex items-center gap-1.5 rounded-md px-2 py-1 text-xs cursor-pointer select-none ${
				selected
					? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
					: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
			}`}
			onClick={(e) => {
				e.stopPropagation();
				if (isDir) node.toggle();
				else {
					node.select();
					void skillsStore.selectFile(node.data.path);
				}
			}}
		>
			<span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--inno-text-subtle)]">
				{nodeIcon(node.data.name, isDir, node.isOpen)}
			</span>
			<FileName name={node.data.name} className="min-w-0 flex-1" />
			{node.isLeaf && <span className="text-[10px] opacity-50">{formatSize(node.data.size)}</span>}
		</div>
	);
}

/* ---------- Skill File Content Pane ---------- */

function SkillFilePane({ skillName, onToggleSidebar, sidebarOpen }: { skillName: string; onToggleSidebar: () => void; sidebarOpen: boolean }) {
	const { t } = useTranslation();
	const state = useStoreSnapshot(skillsStore, () => ({
		file: skillsStore.currentFile,
		isLoadingFile: skillsStore.isLoadingFile,
		isEditing: skillsStore.isEditing,
		editBuffer: skillsStore.editBuffer,
		isSaving: skillsStore.isSaving,
	}));

	const canEdit = state.file != null && isEditable(state.file.kind);

	if (state.isEditing && state.file) {
		const isMd = state.file.kind === "markdown";
		const lang = langFromName(state.file.name);
		return (
			<div className="flex h-full flex-col">
				<div className="flex h-10 items-center justify-between border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3">
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<IconButton
							size="xs"
							aria-label={sidebarOpen ? t("common.collapseSidebar", "折叠侧边栏") : t("common.expandSidebar", "展开侧边栏")}
							onClick={onToggleSidebar}
						>
							{sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
						</IconButton>
						<div className="min-w-0">
							<FileName name={state.file.name} className="text-sm font-medium" />
							<div className="truncate text-[10px] text-[var(--inno-text-muted)]">{t("files.editing", "Editing")} · {state.file.path}</div>
						</div>
					</div>
					<div className="flex items-center gap-1.5">
						<Button variant="primary" size="xs" disabled={state.isSaving} onClick={() => void skillsStore.saveFile()}>
							<Save size={12} /> {t("common.save", "Save")}
						</Button>
						<Button variant="ghost" size="xs" disabled={state.isSaving} onClick={() => skillsStore.cancelEditing()}>
							<X size={12} /> {t("common.cancel", "Cancel")}
						</Button>
					</div>
				</div>
				<div className="min-h-0 flex-1">
					{isMd ? (
						<LazyMarkdownEditor value={state.editBuffer} onChange={(v) => skillsStore.updateEditBuffer(v)} />
					) : (
						<LazyCodeEditor value={state.editBuffer} lang={lang} onChange={(v) => skillsStore.updateEditBuffer(v)} />
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex h-full flex-col">
			<div className="flex h-10 items-center justify-between border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3">
				<div className="flex min-w-0 flex-1 items-center gap-2">
					<IconButton size="xs" className="shrink-0" aria-label={sidebarOpen ? t("common.collapseSidebar", "折叠侧边栏") : t("common.expandSidebar", "展开侧边栏")} onClick={onToggleSidebar}>
						{sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
					</IconButton>
					<div className="min-w-0">
						{state.file ? <FileName name={state.file.name} className="text-sm font-medium" /> : <div className="text-sm font-medium">{t("preview.noFile", "No file selected")}</div>}
						<div className="truncate text-[10px] text-[var(--inno-text-muted)]">
							{state.file ? `${state.file.path} · ${formatSize(state.file.size)}` : t("preview.selectFile", "Select a file to preview")}
						</div>
					</div>
				</div>
				{canEdit && (
					<Button variant="secondary" size="xs" onClick={() => skillsStore.startEditing()}>
						<Pencil size={12} />
						{t("common.edit", "Edit")}
					</Button>
				)}
			</div>
			<div className="min-h-0 flex-1 overflow-auto">
				{state.file ? <FilePreview file={state.file} skillName={skillName} isLoading={state.isLoadingFile} /> : (
					<div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{t("preview.noPreview", "Nothing to preview")}</div>
				)}
			</div>
		</div>
	);
}

/* ---------- Skill Detail View ---------- */

function SkillDetail({
	skill,
	displayCopy,
	onBack,
	onUse,
	onRequestDelete,
	dndManager,
}: {
	skill: SkillInfo;
	displayCopy?: SkillDisplayCopy;
	onBack: () => void;
	onUse: () => void;
	onRequestDelete: () => void;
	dndManager: DragDropManager;
}) {
	const { t, i18n } = useTranslation();
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(skill.name, i18n.language, displayCopy) || t("skills.noDescription");
	const category = skill.category ?? "";
	const treeContainerRef = useRef<HTMLDivElement>(null);
	const [treeHeight, setTreeHeight] = useState(400);
	const [treeWidth, setTreeWidth] = useState(220);
	const [sidebarOpen, setSidebarOpen] = useState(
		() => typeof window === "undefined" || !window.matchMedia("(max-width: 767px)").matches,
	);

	useEffect(() => {
		const mq = window.matchMedia("(max-width: 767px)");
		const onChange = (e: MediaQueryListEvent) => {
			if (e.matches) setSidebarOpen(false);
		};
		mq.addEventListener("change", onChange);
		return () => mq.removeEventListener("change", onChange);
	}, []);

	const state = useStoreSnapshot(skillsStore, () => ({
		skillTree: skillsStore.skillTree,
		isLoadingTree: skillsStore.isLoadingTree,
	}));

	useLayoutEffect(() => {
		const el = treeContainerRef.current;
		if (!el) return;
		const ro = new ResizeObserver(([entry]) => {
			if (entry) {
				setTreeHeight(Math.max(1, Math.floor(entry.contentRect.height)));
				setTreeWidth(Math.max(1, Math.floor(entry.contentRect.width)));
			}
		});
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	useEffect(() => {
		let cancelled = false;
		void skillsStore.selectSkill(skill.name).then(async () => {
			if (cancelled || skillsStore.selectedSkill !== skill.name) return;
			const readme = findSkillReadme(skillsStore.skillTree ?? []);
			if (readme) await skillsStore.selectFile(readme.path);
		});
		return () => {
			cancelled = true;
		};
	}, [skill.name]);

	const arboristData = useMemo(() => {
		if (!state.skillTree) return [];
		return toArboristNodes(state.skillTree);
	}, [state.skillTree]);

	return (
		<div className="flex h-full min-h-0 flex-col gap-4">
			{/* Unified Top Header */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-1 items-center gap-3">
					<IconButton
						size="sm"
						shape="pill"
						className="shrink-0"
						aria-label={t("common.back", "返回")}
						title={t("common.back", "返回")}
						onClick={onBack}
					>
						<ChevronLeft size={16} />
					</IconButton>
					<SkillBadge name={skill.name} category={category} size="md" />
					<div className="min-w-0 flex-1">
						<div className="truncate text-base font-semibold text-[var(--inno-text)]" title={skill.name}>
							{friendlyName}
						</div>
						<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">{friendlyDescription}</p>
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-2">
					<label className="mr-1 flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
						<span>{skill.enabled ? t("common.enabled", "已启用") : t("common.disabled", "已禁用")}</span>
						<Switch
							checked={skill.enabled}
							onChange={(checked) => void skillsStore.setEnabled(skill.name, checked)}
							aria-label={t("skills.toggleEnable", "启用或禁用技能")}
						/>
					</label>
					<IconButton
						size="sm"
						shape="pill"
						aria-label={t("preview.refresh", "刷新")}
						title={t("preview.refresh", "刷新")}
						onClick={() => void skillsStore.refreshTree()}
					>
						<RefreshCw size={14} />
					</IconButton>
					<IconButton
						variant="danger"
						size="sm"
						shape="pill"
						aria-label={t("common.delete", "删除")}
						title={t("common.delete", "删除")}
						onClick={onRequestDelete}
					>
						<Trash2 size={14} />
					</IconButton>
					<Button variant="primary" size="sm" shape="pill" onClick={onUse}>
						<MessageSquarePlus size={14} />
						{t("skills.useSkill", "使用")}
					</Button>
				</div>
			</div>

			{/* Unified Split Workspace */}
			<div className={`relative grid min-h-0 flex-1 overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] transition-[grid-template-columns] duration-200 max-md:grid-cols-[minmax(0,1fr)] ${sidebarOpen ? "grid-cols-[220px_minmax(0,1fr)]" : "grid-cols-[0px_minmax(0,1fr)]"}`}>
				{/* File tree sidebar */}
				<aside className={`flex min-h-0 flex-col overflow-hidden border-r border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/60 transition-opacity duration-200 max-md:absolute max-md:inset-0 max-md:z-20 max-md:bg-[var(--inno-surface)] ${sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0 max-md:hidden"}`}>
					<div className="px-3.5 py-2.5 text-xs font-medium text-[var(--inno-text-subtle)]">
						{t("skills.filesTitle", "技能文件")}
					</div>
					<div ref={treeContainerRef} className="min-h-0 flex-1 overflow-hidden px-1">
						{state.isLoadingTree && !arboristData.length ? (
							<div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-[var(--inno-text-muted)]">
								<WorkingLogo />
							</div>
						) : !arboristData.length ? (
							<div className="px-3 py-4 text-xs text-[var(--inno-text-subtle)]">{t("preview.empty", "Empty")}</div>
						) : (
							<Tree<ArboristNode>
								data={arboristData}
								width={treeWidth}
								height={treeHeight}
								indent={16}
								rowHeight={30}
								openByDefault
								disableDrag
								disableDrop
							>
								{SkillFileNode}
							</Tree>
						)}
					</div>
				</aside>

				{/* File content & editor pane */}
				<section className="flex min-w-0 min-h-0 flex-col overflow-hidden bg-[var(--inno-surface)]">
					<SkillFilePane skillName={skill.name} onToggleSidebar={() => setSidebarOpen((v) => !v)} sidebarOpen={sidebarOpen} />
				</section>
			</div>
		</div>
	);
}

/* ---------- Skill cards ---------- */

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

export function SkillsPanel({ dndManager }: { dndManager: DragDropManager }) {
	const { t, i18n } = useTranslation();
	const uploadRef = useRef<HTMLInputElement | null>(null);
	const searchInputRef = useRef<HTMLInputElement | null>(null);
	const state = useStoreSnapshot(skillsStore, () => ({
		skills: skillsStore.skills,
		displayCopies: skillsStore.displayCopies,
		selectedSkill: skillsStore.selectedSkill,
		isLoading: skillsStore.isLoading,
		isUploading: skillsStore.isUploading,
		error: skillsStore.error,
		library: skillsStore.library,
		isLoadingLibrary: skillsStore.isLoadingLibrary,
		libraryError: skillsStore.libraryError,
		importing: skillsStore.importing,
		notice: skillsStore.notice,
	}));
	// Default to the first tab ("library") so opening the Skills Warehouse lands on the library instead of "My Skills".
	const [tab, setTab] = useState<SkillsTab>("library");
	const [query, setQuery] = useState("");
	const [searchOpen, setSearchOpen] = useState(false);
	const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
	const [librarySort, setLibrarySort] = useState<LibrarySort>("default");
	const [hideInstalled, setHideInstalled] = useState(false);
	const [featuredNames, setFeaturedNames] = useState<string[]>([]);
	const [isStartingGenerator, setIsStartingGenerator] = useState(false);
	const [previewInstalledName, setPreviewInstalledName] = useState<string | null>(null);
	const [previewLibraryName, setPreviewLibraryName] = useState<string | null>(null);
	const [scenarioSkillName, setScenarioSkillName] = useState<string | null>(null);
	const [pendingDeleteName, setPendingDeleteName] = useState<string | null>(null);

	useEffect(() => {
		void skillsStore.load();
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

	async function launchSkillInChat(skillName: string, prompt: string | null) {
		if (chatStore.isSending) return;
		if (!sessionsStore.currentSessionId) await sessionsStore.createSessionWith();
		if (!sessionsStore.currentSessionId) return;
		appStore.setPage("chat");
		if (prompt) {
			void chatStore.send(prompt);
		} else {
			void chatStore.send(`/${skillName}`);
		}
	}

	const activeSkill = state.selectedSkill ? state.skills.find((s) => s.name === state.selectedSkill) : null;
	const previewInstalledSkill = previewInstalledName ? state.skills.find((s) => s.name === previewInstalledName) ?? null : null;
	const previewLibraryItem = previewLibraryName ? state.library.find((s) => s.name === previewLibraryName) ?? null : null;
	const scenarioSkill = scenarioSkillName ? state.skills.find((s) => s.name === scenarioSkillName) ?? null : null;
	const pendingDeleteSkill = pendingDeleteName ? state.skills.find((s) => s.name === pendingDeleteName) ?? null : null;

	const installedNames = useMemo(() => new Set(state.skills.map((s) => s.name)), [state.skills]);
	const hasInstalledInLibrary = useMemo(() => state.library.some((item) => item.installed), [state.library]);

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

	// Full file-tree editor view when opened from modal ("文件与源码") or deep-linked via store
	if (activeSkill) {
		return (
			<div className="mx-auto flex h-full w-full max-w-[1120px] flex-col px-6 py-4">
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
					<SkillDetail
						skill={activeSkill}
						displayCopy={state.displayCopies[activeSkill.name]}
						onBack={() => skillsStore.deselectSkill()}
						onUse={() => setScenarioSkillName(activeSkill.name)}
						onRequestDelete={() => setPendingDeleteName(activeSkill.name)}
						dndManager={dndManager}
					/>
				</div>
				<SkillScenarioModal
					skill={scenarioSkill}
					displayCopy={scenarioSkill ? state.displayCopies[scenarioSkill.name] : undefined}
					onClose={() => setScenarioSkillName(null)}
					onConfirm={(prompt) => {
						if (!scenarioSkill) return;
						const name = scenarioSkill.name;
						setScenarioSkillName(null);
						void launchSkillInChat(name, prompt);
					}}
				/>
				{pendingDeleteSkill ? (
					<Dialog
						label={t("skills.deleteConfirmTitle", "删除技能")}
						onClose={() => setPendingDeleteName(null)}
						className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-soft)] backdrop:bg-black/30"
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
									className={`${workbenchPageTabClass(active)} inline-flex items-center gap-1.5`}
								>
									<span>{t(`skills.tabs.${key}`)}</span>
									{showMineCount ? (
										<RollingLabel
											label={String(state.skills.length)}
											className="text-sm font-medium text-[var(--inno-text-subtle)] tabular-nums"
										/>
									) : null}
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
						<div className="space-y-4" role="status" aria-busy="true">
							<Skeleton className="h-3.5 w-20" />
							<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
								{Array.from({ length: 6 }).map((_, index) => (
									<div key={index} className="flex items-start gap-3 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] p-3.5">
										<Skeleton className="mt-0.5 h-9 w-9 shrink-0 rounded-lg" />
										<div className="min-w-0 flex-1 space-y-2">
											<Skeleton className="h-4 w-32" />
											<Skeleton className="h-3 w-full" />
											<Skeleton className="h-3 w-2/3" />
										</div>
									</div>
								))}
							</div>
						</div>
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
															onOpen={() => setPreviewInstalledName(skill.name)}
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
				onClose={() => {
					setPreviewInstalledName(null);
					setPreviewLibraryName(null);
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
								setPreviewInstalledName(null);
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
								setPreviewInstalledName(null);
								void skillsStore.selectSkill(name);
							}
						: undefined
				}
			/>

			{/* Use Scenario Selection Modal */}
			<SkillScenarioModal
				skill={scenarioSkill}
				displayCopy={scenarioSkill ? state.displayCopies[scenarioSkill.name] : undefined}
				onClose={() => setScenarioSkillName(null)}
				onConfirm={(prompt) => {
					if (!scenarioSkill) return;
					const name = scenarioSkill.name;
					setScenarioSkillName(null);
					void launchSkillInChat(name, prompt);
				}}
			/>

			{/* Delete Confirmation Dialog */}
			{pendingDeleteSkill ? (
				<Dialog
					label={t("skills.deleteConfirmTitle", "删除技能")}
					onClose={() => setPendingDeleteName(null)}
					className="m-auto w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-[var(--inno-shadow-soft)] backdrop:bg-black/30"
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
