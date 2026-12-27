import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowLeft,
	ArrowUpCircle,
	Check,
	ChevronRight,
	Copy,
	File,
	FileCode2,
	FileText,
	FileType,
	Folder,
	FolderOpen,
	Globe,
	MoreHorizontal,
	PanelLeftClose,
	PanelLeftOpen,
	Pencil,
	RefreshCw,
	Save,
	Sparkles,
	Trash2,
	X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSkillsStore } from "../../stores/skills-store.js";
import { skillRawUrl } from "../../api/skills.js";
import type { SkillDisplayCopy, SkillInfo } from "../../types/skills.js";
import type { WorkspaceFileDetail, WorkspaceFileKind, WorkspaceTreeNode } from "../../types/workspace.js";
import { injectRestrictedHead, INTERACTIVE_PREVIEW_CSP, RESTRICTED_PREVIEW_CSP } from "../../utils/sanitize-markup.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { extractSkillVersion, resolveSkillRelativePath, stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import {
	formatSkillUpdateLabel,
	formatSkillWorkspaceUsageLabel,
	type SkillWorkspaceUsage,
} from "../../utils/workspace-skills.js";
import {
	cn,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Spinner,
	Switch,
	WorkingLogo,
} from "../ui/index.js";
import { LazyCodeEditor } from "../LazyCodeEditor.js";
import { LazyMarkdownEditor } from "../LazyMarkdownEditor.js";
import { FileName } from "../FileName.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import type { MarkdownRelativeLinkHandler } from "../markdown/EnhancedLink.js";
import { SkillGlyph } from "./SkillGlyph.js";

function formatSize(size = 0): string {
	if (size < 1024) return `${size} B`;
	if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
	return `${(size / 1024 / 1024).toFixed(1)} MB`;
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

function countSkillFiles(nodes: WorkspaceTreeNode[] | null | undefined): number {
	if (!nodes?.length) return 0;
	let total = 0;
	for (const node of nodes) {
		if (node.type === "file") total += 1;
		else if (node.children?.length) total += countSkillFiles(node.children);
	}
	return total;
}

function collectDirectoryPaths(nodes: WorkspaceTreeNode[] | null | undefined, acc: Set<string>) {
	if (!nodes?.length) return;
	for (const node of nodes) {
		if (node.type === "directory") {
			acc.add(node.path);
			if (node.children?.length) collectDirectoryPaths(node.children, acc);
		}
	}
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

function fileIcon(name: string, isDir: boolean, isOpen = false) {
	if (isDir) return isOpen ? <FolderOpen size={14} /> : <Folder size={14} />;
	const lower = name.toLowerCase();
	if (lower.endsWith(".md") || lower.endsWith(".markdown")) return <FileText size={14} />;
	if (lower.endsWith(".pdf")) return <FileType size={14} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={14} />;
	if (/\.(py|ts|tsx|js|jsx|mjs|cjs|sh|bash|json|yaml|yml|css)$/.test(lower)) return <FileCode2 size={14} />;
	return <File size={14} />;
}

const SkillPdfPreview = lazy(() => import("../office/PdfPreview.js"));
const SKILL_HTML_SCRIPT_HINT_RE = /<script\b|\bon[a-z]+\s*=|javascript:/i;

const SD_ICON_BTN =
	"sd-icon-btn inline-flex items-center justify-center w-8 h-8 border border-transparent rounded-full bg-transparent text-[var(--sd-ink-muted)] cursor-pointer transition-[background-color,color] duration-[140ms] ease-[ease] hover:bg-[var(--sd-control-hover-bg)] hover:text-[var(--sd-ink)] focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2";

const SD_SHEET_BTN =
	"sd-sheet-btn inline-flex items-center justify-center gap-[5px] h-7 px-3 rounded-full border border-transparent bg-transparent text-[var(--sd-ink-muted)] text-inno-caption font-medium cursor-pointer transition-[background-color,border-color,color] duration-[140ms] ease-[ease] hover:enabled:bg-[var(--sd-control-hover-bg)] hover:enabled:text-[var(--sd-ink)] disabled:opacity-50 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2";

const SD_SHEET_BTN_OUTLINED = cn(
	SD_SHEET_BTN,
	"sd-sheet-btn--outlined border-[var(--sd-control-border)] bg-[var(--sd-control-bg)] shadow-[var(--sd-control-shadow)] text-[var(--sd-ink-body)] hover:enabled:border-inno-border-strong hover:enabled:text-[var(--sd-ink)]",
);

const SD_SHEET_BTN_PRIMARY = cn(
	SD_SHEET_BTN,
	"sd-sheet-btn--primary bg-[var(--sd-cta-bg)] text-[var(--sd-cta-fg)] hover:enabled:bg-[var(--sd-cta-bg-hover)] hover:enabled:text-[var(--sd-cta-fg)]",
);

const SD_TOPBAR_OUTLINED_BTN =
	"inline-flex items-center justify-center gap-1.5 h-8 px-[15px] rounded-full border border-[var(--sd-control-border)] bg-[var(--sd-control-bg)] shadow-[var(--sd-control-shadow)] text-[var(--sd-ink-body)] text-inno-caption font-medium cursor-pointer transition-[background-color,border-color,color,opacity] duration-[140ms] ease-[ease] hover:enabled:border-inno-border-strong hover:enabled:bg-[var(--sd-control-hover-bg)] hover:enabled:text-[var(--sd-ink)] disabled:opacity-55 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2";

const SD_VIEWPORT = "sd-viewport h-[calc(100vh-280px)] min-h-[440px]";
const SD_LOADING = "sd-loading flex flex-col items-center justify-center gap-2.5 min-h-[280px] text-inno-caption text-[var(--sd-ink-subtle)]";

function SkillHtmlPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const raw = file.content ?? "";
	const hasScripts = useMemo(() => SKILL_HTML_SCRIPT_HINT_RE.test(raw), [raw]);
	const [interactivePath, setInteractivePath] = useState<string | null>(null);
	const currentKey = `${file.path}\0${raw.length}`;
	const interactive = interactivePath === currentKey;
	// Default to script-less `sandbox=""` + RESTRICTED_PREVIEW_CSP; require
	// explicit user opt-in before enabling `allow-scripts`.
	const html = useMemo(
		() => injectRestrictedHead(raw, interactive ? INTERACTIVE_PREVIEW_CSP : RESTRICTED_PREVIEW_CSP),
		[interactive, raw],
	);
	return (
		<div className="flex h-full min-h-0 flex-col">
			{hasScripts ? (
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-1.5 text-xs text-[var(--inno-text-muted)]">
					<span>
						{interactive
							? t("preview.htmlScriptsEnabled", "已在隔离沙盒中启用脚本（无网络/宿主访问权限）")
							: t("preview.htmlScriptsBlocked", "安全预览已默认禁用脚本，如需交互请手动启用")}
					</span>
					<button
						type="button"
						className={SD_SHEET_BTN_OUTLINED}
						onClick={() => setInteractivePath(interactive ? null : currentKey)}
					>
						{interactive
							? t("preview.disableScripts", "停用脚本")
							: t("preview.enableScripts", "启用脚本")}
					</button>
				</div>
			) : null}
			<iframe
				key={interactive ? "interactive" : "restricted"}
				className="min-h-0 w-full flex-1 border-0 bg-[var(--inno-surface)]"
				sandbox={interactive ? "allow-scripts" : ""}
				srcDoc={html}
				title={file.name}
			/>
		</div>
	);
}

function SkillTreeNodes({
	nodes,
	depth,
	activePath,
	openDirs,
	onToggleDir,
	onSelectFile,
}: {
	nodes: WorkspaceTreeNode[];
	depth: number;
	activePath: string | null;
	openDirs: Set<string>;
	onToggleDir: (path: string) => void;
	onSelectFile: (path: string) => void;
}) {
	return (
		<div className="sd-tree-group flex flex-col gap-0.5">
			{nodes.map((node) => {
				const isDir = node.type === "directory";
				const isOpen = isDir && openDirs.has(node.path);
				const isSelected = !isDir && activePath === node.path;
				const paddingLeft = 8 + depth * 14;
				return (
					<div key={node.path}>
						<button
							type="button"
							className={cn(
								"sd-tree-row flex items-center gap-[7px] w-full min-w-0 h-8 pr-[9px] border rounded-[9px] text-inno-caption font-normal text-left cursor-pointer select-none transition-[background-color,color,border-color,box-shadow] duration-[120ms] ease-[ease] focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2",
								isSelected
									? "border-[var(--sd-nav-active-border)] bg-[var(--sd-nav-active-bg)] shadow-[var(--sd-nav-active-shadow)] text-[var(--sd-ink)]"
									: "border-transparent bg-transparent text-[var(--sd-ink-muted)] hover:bg-[var(--sd-nav-hover-bg)] hover:text-[var(--sd-ink)]",
							)}
							data-selected={isSelected ? "true" : "false"}
							style={{ paddingLeft }}
							onClick={() => (isDir ? onToggleDir(node.path) : onSelectFile(node.path))}
						>
							{isDir ? (
								<span
									className={cn(
										"sd-tree-chevron inline-flex items-center justify-center w-[14px] h-[14px] shrink-0 text-[var(--sd-ink-subtle)] transition-transform duration-[150ms] ease-[ease]",
										isOpen && "[transform:rotate(90deg)]",
									)}
									data-open={isOpen ? "true" : "false"}
									aria-hidden="true"
								>
									<ChevronRight size={12} />
								</span>
							) : null}
							<span
								className={cn(
									"sd-tree-icon inline-flex items-center justify-center w-[15px] h-[15px] shrink-0",
									isSelected ? "text-[var(--sd-ink)]" : "text-[var(--sd-ink-subtle)]",
								)}
								aria-hidden="true"
							>
								{fileIcon(node.name, isDir, isOpen)}
							</span>
							<FileName name={node.name} title={node.name} className="min-w-0 flex-1" />
							{!isDir && node.size !== undefined ? (
								<span className="sd-tree-size shrink-0 whitespace-nowrap text-inno-micro text-[var(--sd-ink-subtle)]">{formatSize(node.size)}</span>
							) : null}
						</button>
						{isDir && isOpen && node.children?.length ? (
							<SkillTreeNodes
								nodes={node.children}
								depth={depth + 1}
								activePath={activePath}
								openDirs={openDirs}
								onToggleDir={onToggleDir}
								onSelectFile={onSelectFile}
							/>
						) : null}
					</div>
				);
			})}
		</div>
	);
}

function SkillFileBody({
	file,
	skillName,
	skillTree,
	isLoading,
}: {
	file: WorkspaceFileDetail;
	skillName: string;
	skillTree: WorkspaceTreeNode[] | null;
	isLoading: boolean;
}) {
	const { t } = useTranslation();
	const relativeLinks = useMemo<MarkdownRelativeLinkHandler | undefined>(() => {
		if (file.kind !== "markdown" || !skillTree?.length) return undefined;
		return {
			resolve: (href) => resolveSkillRelativePath(file.path, href, skillTree),
			onOpen: (resolvedPath) => {
				void useSkillsStore.getState().selectFile(resolvedPath);
			},
		};
	}, [file.kind, file.path, skillTree]);

	if (isLoading) {
		return (
			<div className={SD_LOADING}>
				<WorkingLogo />
				<span>{t("preview.loadingFile", "加载中…")}</span>
			</div>
		);
	}

	if (file.kind === "markdown") {
		const raw = file.content ?? "";
		const displayContent = file.name.toLowerCase() === "skill.md" ? stripSkillFrontmatter(raw) : raw;
		return (
			<div className="sd-prose px-6 pt-7 pb-10 min-h-[280px] max-[821px]:px-4 max-[821px]:pt-5 max-[821px]:pb-7">
				<MarkdownArtifact content={displayContent} relativeLinks={relativeLinks} />
			</div>
		);
	}

	if (file.kind === "html") {
		return (
			<div className={SD_VIEWPORT}>
				<SkillHtmlPreview file={file} />
			</div>
		);
	}

	if (file.kind === "pdf") {
		const pdfUrl = file.url ?? skillRawUrl(skillName, file.path);
		return (
			<div className={SD_VIEWPORT}>
				<Suspense fallback={<div className={SD_LOADING}>{t("preview.loadingFile", "正在加载文件…")}</div>}>
					<SkillPdfPreview url={pdfUrl} name={file.name} />
				</Suspense>
			</div>
		);
	}

	if (file.kind === "image") {
		return (
			<div className={cn(SD_VIEWPORT, "flex items-center justify-center bg-[var(--inno-surface-muted)] p-6")}>
				<img className="max-h-full max-w-full rounded-lg object-contain" src={file.url ?? skillRawUrl(skillName, file.path)} alt={file.name} />
			</div>
		);
	}

	if (file.kind === "binary") {
		return (
			<div className={SD_LOADING}>
				<div className="text-sm font-medium text-[var(--sd-ink)]">{file.name}</div>
				<div>{t("preview.binaryFile", "二进制文件")} · {formatSize(file.size)}</div>
				<button type="button" className={cn(SD_SHEET_BTN_OUTLINED, "mt-1")} onClick={() => void useSkillsStore.getState().openAsText()}>
					<FileCode2 size={13} />
					{t("preview.openAsText", "以文本打开")}
				</button>
			</div>
		);
	}

	return (
		<div className={SD_VIEWPORT}>
			<LazyCodeEditor value={file.content ?? ""} lang={langFromName(file.name)} readOnly />
		</div>
	);
}

export function SkillDetailView({
	skill,
	displayCopy,
	hasUpdate,
	remoteVersion,
	isUpdating,
	workspaceUsages = [],
	onManageWorkspaces,
	onUpdate,
	onBack,
	onUse,
	onRequestDelete,
}: {
	skill: SkillInfo;
	displayCopy?: SkillDisplayCopy;
	hasUpdate?: boolean;
	remoteVersion?: string;
	isUpdating?: boolean;
	workspaceUsages?: SkillWorkspaceUsage[];
	onManageWorkspaces?: () => void;
	onUpdate?: () => void;
	onBack: () => void;
	onUse: () => void;
	onRequestDelete: () => void;
}) {
	const { t, i18n } = useTranslation();
	const friendlyName = getFriendlySkillName(skill.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(skill.name, i18n.language, displayCopy) || t("skills.noDescription");
	const category = skill.category ?? "";

	const state = useSkillsStore(
		useShallow((s) => ({
			skillTree: s.skillTree,
			isLoadingTree: s.isLoadingTree,
			file: s.currentFile,
			isLoadingFile: s.isLoadingFile,
			isEditing: s.isEditing,
			editBuffer: s.editBuffer,
			isSaving: s.isSaving,
		})),
	);

	const [navOverride, setNavOverride] = useState<boolean | null>(null);
	const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set());
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		setNavOverride(null);
	}, [skill.name]);

	useEffect(() => {
		let cancelled = false;
		void useSkillsStore.getState().selectSkill(skill.name).then(async () => {
			if (cancelled || useSkillsStore.getState().selectedSkill !== skill.name) return;
			const readme = findSkillReadme(useSkillsStore.getState().skillTree ?? []);
			if (readme) await useSkillsStore.getState().selectFile(readme.path);
		});
		return () => {
			cancelled = true;
		};
	}, [skill.name]);

	// Expand all folders by default when a skill's tree loads, and ensure ancestor
	// folders open whenever the user navigates via a relative Markdown link.
	useEffect(() => {
		if (!state.skillTree?.length) return;
		const dirs = new Set<string>();
		collectDirectoryPaths(state.skillTree, dirs);
		setOpenDirs(dirs);
	}, [state.skillTree]);

	useEffect(() => {
		const path = state.file?.path;
		if (!path || !path.includes("/")) return;
		const parts = path.split("/").slice(0, -1);
		setOpenDirs((prev) => {
			let changed = false;
			const next = new Set(prev);
			let acc = "";
			for (const seg of parts) {
				acc = acc ? `${acc}/${seg}` : seg;
				if (!next.has(acc)) {
					next.add(acc);
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [state.file?.path]);

	useEffect(() => {
		if (!state.isEditing) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				if (!useSkillsStore.getState().isSaving) void useSkillsStore.getState().saveFile();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [state.isEditing]);

	const fileCount = useMemo(() => countSkillFiles(state.skillTree), [state.skillTree]);
	const isMultiFile = fileCount > 1;
	const showNav = navOverride !== null ? navOverride : isMultiFile;

	const version = useMemo(() => {
		if (state.file?.name.toLowerCase() === "skill.md" && state.file.content) {
			return extractSkillVersion(state.file.content);
		}
		return null;
	}, [state.file?.name, state.file?.content]);

	const updatedLabel = useMemo(() => {
		if (!skill.updatedAt) return null;
		const d = new Date(skill.updatedAt);
		return Number.isNaN(d.getTime())
			? null
			: d.toLocaleDateString(i18n.language, { year: "numeric", month: "2-digit", day: "2-digit" });
	}, [skill.updatedAt, i18n.language]);

	const canEdit = state.file != null && isEditable(state.file.kind);
	const canCopy = Boolean(state.file?.content);

	function handleCopy() {
		const text = state.isEditing ? state.editBuffer : state.file?.content;
		if (!text) return;
		void navigator.clipboard?.writeText(text).then(() => {
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1400);
		});
	}

	function toggleDir(dirPath: string) {
		setOpenDirs((prev) => {
			const next = new Set(prev);
			if (next.has(dirPath)) next.delete(dirPath);
			else next.add(dirPath);
			return next;
		});
	}

	const breadcrumbSegments = state.file ? state.file.path.split("/").filter(Boolean) : [];
	const breadcrumbDir = breadcrumbSegments.length > 1 ? breadcrumbSegments.slice(0, -1).join(" / ") : "";

	return (
		<div className="inno-skill-detail-canvas sd-canvas inno-stable-scroll relative h-full w-full overflow-y-auto bg-[var(--sd-bg)] text-[var(--sd-ink)]">
			{/* Sticky minimal navigation bar */}
			<header className="sd-topbar sticky top-0 z-20 bg-[var(--sd-topbar-bg)] backdrop-blur-[12px]">
				<div className="sd-topbar-inner flex items-center justify-between gap-3 h-[52px] max-w-[1080px] mx-auto px-6 max-[821px]:px-4">
					<button
						type="button"
						className="sd-back-btn inline-flex items-center gap-1.5 h-8 -ml-2 pl-2 pr-3 border-0 rounded-full bg-transparent text-[var(--sd-ink-muted)] text-inno-caption font-medium cursor-pointer transition-[background-color,color] duration-[140ms] ease-[ease] hover:bg-[var(--sd-control-hover-bg)] hover:text-[var(--sd-ink)] focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2"
						onClick={onBack}
					>
						<ArrowLeft size={15} />
						<span>{t("skills.backToWarehouse", "技能仓库")}</span>
					</button>

					<div className="sd-topbar-actions flex items-center gap-2.5">
						<label className="sd-switch-label inline-flex items-center gap-2 mr-0.5 text-inno-caption text-[var(--sd-ink-muted)] cursor-pointer select-none">
							<span>{skill.enabled ? t("common.enabled", "已启用") : t("common.disabled", "已停用")}</span>
							<Switch
								checked={skill.enabled}
								onChange={(checked) => void useSkillsStore.getState().setEnabled(skill.name, checked)}
								aria-label={t("skills.toggleEnable", "启用或停用技能")}
							/>
						</label>

						{hasUpdate && onUpdate ? (
							<button
								type="button"
								className={SD_TOPBAR_OUTLINED_BTN}
								disabled={isUpdating}
								onClick={onUpdate}
							>
								{isUpdating ? <Spinner size={13} /> : <ArrowUpCircle size={13} />}
								<span>{formatSkillUpdateLabel(isUpdating, remoteVersion, t)}</span>
							</button>
						) : null}

						<button
							type="button"
							className="sd-primary-btn inline-flex items-center justify-center gap-1.5 h-8 px-[15px] border border-transparent rounded-full bg-[var(--sd-cta-bg)] text-[var(--sd-cta-fg)] text-inno-caption font-medium shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_1px_2px_rgba(0,0,0,0.12)] cursor-pointer transition-[background-color,transform,opacity] duration-[140ms] ease-[ease] hover:enabled:bg-[var(--sd-cta-bg-hover)] active:enabled:[transform:translateY(0.5px)] disabled:opacity-55 disabled:cursor-default focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2"
							onClick={onUse}
						>
							<Sparkles size={13} />
							<span>{t("skills.useSkill", "使用")}</span>
						</button>

						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<button
									type="button"
									className={SD_ICON_BTN}
									aria-label={t("common.more", "更多")}
								>
									<MoreHorizontal size={16} />
								</button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-[152px]">
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} />}
									label={t("preview.refresh", "刷新")}
									onSelect={() => void useSkillsStore.getState().refreshTree()}
								/>
								<DropdownMenuSeparator />
								<DropdownMenuActionItem
									variant="danger"
									icon={<Trash2 size={14} />}
									label={t("common.delete", "删除")}
									onSelect={onRequestDelete}
								/>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
			</header>

			{/* Centered Editorial Content Shell */}
			<div className="sd-container max-w-[1080px] mx-auto px-6 pt-2 pb-12 max-[821px]:px-4">
				{/* Hero Skill Identity */}
				<section className="sd-hero flex items-start gap-4 pt-2 pb-6">
					<div className="sd-hero-icon flex items-center justify-center w-[52px] h-[52px] shrink-0 rounded-[14px] border border-[var(--sd-hero-icon-border)] [background:var(--sd-hero-icon-bg)] shadow-[var(--sd-hero-icon-shadow)] max-[821px]:w-11 max-[821px]:h-11 max-[821px]:rounded-xl" aria-hidden="true">
						<SkillGlyph name={skill.name} category={category} size={26} />
					</div>
					<div className="sd-hero-body min-w-0 flex-1">
						<div className="sd-hero-title-row flex flex-wrap items-center gap-2">
							<h1 className="sd-hero-title m-0 text-[length:calc(var(--inno-ui-font-size)+8px)] font-semibold leading-[1.28] tracking-[-0.02em] text-[var(--sd-ink)] max-[821px]:text-[length:calc(var(--inno-ui-font-size)+5px)]" title={skill.name}>{friendlyName}</h1>
							{category ? (
								<span className="sd-hero-chip inline-flex items-center h-[22px] px-2 rounded-full bg-[var(--sd-chip-bg)] text-[var(--sd-ink-muted)] text-[length:var(--inno-font-size-body-xs)] font-medium">{t(`categories.${category}`, category)}</span>
							) : null}
							{version ? (
								<span className="sd-hero-chip inline-flex items-center h-[22px] px-2 rounded-full bg-[var(--sd-chip-bg)] text-[var(--sd-ink-muted)] text-[length:var(--inno-font-size-body-xs)] font-medium">{version.startsWith("v") ? version : `v${version}`}</span>
							) : null}
						</div>
						<p className="sd-hero-desc mt-1.5 mb-0 max-w-[66ch] text-[length:var(--inno-font-size-body-sm)] leading-[1.62] text-[var(--sd-ink-muted)]">{friendlyDescription}</p>
						<div className="sd-hero-meta flex flex-wrap items-center gap-2 mt-2.5 text-[length:var(--inno-font-size-body-xs)] text-[var(--sd-ink-subtle)]">
							{fileCount > 0 ? (
								<span>{t("skills.fileCount", { count: fileCount, defaultValue: `${fileCount} 个文件` })}</span>
							) : null}
							{fileCount > 0 && updatedLabel ? <span className="sd-hero-meta-dot opacity-55" aria-hidden="true">·</span> : null}
							{updatedLabel ? (
								<span>{t("skills.updatedAtLabel", { date: updatedLabel, defaultValue: `更新于 ${updatedLabel}` })}</span>
							) : null}
							{onManageWorkspaces ? (
								<>
									{fileCount > 0 || updatedLabel ? <span className="sd-hero-meta-dot opacity-55" aria-hidden="true">·</span> : null}
									<button
										type="button"
										onClick={onManageWorkspaces}
										className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--inno-text-muted)] transition-colors duration-[var(--inno-dur-fast)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
									>
										<Folder size={12} className="shrink-0" aria-hidden="true" />
										<span>{formatSkillWorkspaceUsageLabel(workspaceUsages, i18n.language, t)}</span>
									</button>
								</>
							) : null}
						</div>
					</div>
				</section>

				{/* Adaptive Document Workspace */}
				<div
					className={cn(
						"sd-body grid items-start",
						!isMultiFile && "grid-cols-[minmax(0,1fr)] gap-0",
						isMultiFile && "sd-body--multi transition-[grid-template-columns,gap] duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
						isMultiFile && showNav && "grid-cols-[236px_minmax(0,1fr)] gap-6 max-[821px]:grid-cols-[minmax(0,1fr)] max-[821px]:gap-[14px]",
						isMultiFile && !showNav && "grid-cols-[0px_minmax(0,1fr)] gap-0 max-[821px]:grid-cols-[minmax(0,1fr)] max-[821px]:gap-0",
					)}
					data-nav-open={showNav ? "true" : "false"}
				>
					{isMultiFile ? (
						<aside
							className={cn(
								"sd-nav sticky top-[66px] max-h-[calc(100vh-110px)] min-w-0 overflow-hidden max-[821px]:static max-[821px]:rounded-xl max-[821px]:bg-[var(--sd-sheet-bg)] max-[821px]:transition-[max-height,opacity] max-[821px]:duration-[220ms] max-[821px]:ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
								showNav
									? "max-[821px]:max-h-[240px] max-[821px]:border max-[821px]:border-[var(--sd-sheet-border)] max-[821px]:p-1.5 max-[821px]:opacity-100"
									: "max-[821px]:max-h-0 max-[821px]:border-0 max-[821px]:px-1.5 max-[821px]:py-0 max-[821px]:opacity-0",
							)}
							aria-label={t("skills.filesTitle", "技能文件")}
							aria-hidden={!showNav}
						>
							<div
								className={cn(
									"sd-nav-inner flex flex-col w-[236px] max-h-[calc(100vh-110px)] transition-[opacity,transform] duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none max-[821px]:w-full max-[821px]:max-h-[226px]",
									showNav ? "opacity-100 [transform:translateX(0)]" : "opacity-0 [transform:translateX(-10px)] pointer-events-none",
								)}
							>
								<div className="sd-nav-head flex items-center justify-between gap-2 px-2 pt-1 pb-2.5">
									<span className="sd-nav-title inline-flex items-center gap-1.5 text-[length:var(--inno-font-size-body-xs)] font-medium tracking-[0.01em] text-[var(--sd-ink-subtle)]">
										<span>{t("skills.filesTitle", "技能文件")}</span>
										{fileCount > 0 ? <span className="sd-nav-count inline-flex items-center justify-center min-w-[18px] h-[18px] px-[5px] rounded-full bg-[var(--sd-chip-bg)] text-inno-micro font-medium text-[var(--sd-ink-muted)]">{fileCount}</span> : null}
									</span>
									<button
										type="button"
										className={cn(SD_ICON_BTN, "h-7 w-7")}
										tabIndex={showNav ? 0 : -1}
										aria-label={t("common.collapseSidebar", "折叠侧边栏")}
										onClick={() => setNavOverride(false)}
									>
										<PanelLeftClose size={14} />
									</button>
								</div>
								<div className="sd-nav-list inno-stable-scroll overflow-y-auto overflow-x-hidden px-0.5 pb-3">
									{state.isLoadingTree && !state.skillTree?.length ? (
										<div className={cn(SD_LOADING, "min-h-[140px]")}>
											<WorkingLogo />
										</div>
									) : !state.skillTree?.length ? (
										<div className="px-2 py-4 text-xs text-[var(--sd-ink-subtle)]">{t("preview.empty", "Empty")}</div>
									) : (
										<SkillTreeNodes
											nodes={state.skillTree}
											depth={0}
											activePath={state.file?.path ?? null}
											openDirs={openDirs}
											onToggleDir={toggleDir}
											onSelectFile={(path) => void useSkillsStore.getState().selectFile(path)}
										/>
									)}
								</div>
							</div>
						</aside>
					) : null}

					{/* Elevated White Document Sheet */}
					<section className="sd-sheet min-w-0 border border-[var(--sd-sheet-border)] rounded-[16px] bg-[var(--sd-sheet-bg)] shadow-[var(--sd-sheet-shadow)] overflow-hidden">
						<div className="sd-sheet-head flex items-center justify-between gap-3 min-h-[48px] px-6 py-2.5 border-b border-[var(--sd-hairline)] max-[821px]:px-4 max-[821px]:py-2">
							<div className="sd-sheet-head-left flex min-w-0 flex-1 items-center gap-2">
								{isMultiFile && !showNav ? (
									<button
										type="button"
										className={cn(SD_SHEET_BTN_OUTLINED, "h-7 px-2.5")}
										aria-label={t("common.expandSidebar", "展开侧边栏")}
										onClick={() => setNavOverride(true)}
									>
										<PanelLeftOpen size={13} />
										<span>{fileCount}</span>
									</button>
								) : null}
								{state.file ? (
									<div className="sd-breadcrumb flex min-w-0 items-center gap-1.5 text-inno-caption">
										<span className="sd-tree-icon inline-flex items-center justify-center w-[15px] h-[15px] shrink-0 text-[var(--sd-ink-subtle)]" aria-hidden="true">
											{fileIcon(state.file.name, false)}
										</span>
										{breadcrumbDir ? (
											<span className="sd-breadcrumb-dir overflow-hidden text-ellipsis whitespace-nowrap text-[var(--sd-ink-subtle)]">{breadcrumbDir} /</span>
										) : null}
										<FileName name={state.file.name} title={state.file.path} className="sd-breadcrumb-name min-w-0 font-medium text-[var(--sd-ink)]" />
										<span className="sd-breadcrumb-size shrink-0 whitespace-nowrap text-[length:var(--inno-font-size-body-xs)] text-[var(--sd-ink-subtle)]">· {formatSize(state.file.size)}</span>
									</div>
								) : (
									<span className="text-xs text-[var(--sd-ink-subtle)]">
										{t("preview.selectFile", "选择文件以预览")}
									</span>
								)}
								{state.isEditing ? (
									<span className="sd-editing-pill inline-flex items-center h-5 px-2 rounded-full bg-[var(--sd-chip-bg)] text-inno-micro font-medium text-[var(--sd-ink-muted)] shrink-0">{t("files.editing", "编辑中")}</span>
								) : null}
							</div>

							<div className="sd-sheet-head-actions flex shrink-0 items-center gap-1.5">
								{state.isEditing && state.file ? (
									<>
										<button
											type="button"
											className={SD_SHEET_BTN}
											disabled={state.isSaving}
											onClick={() => useSkillsStore.getState().cancelEditing()}
										>
											<X size={13} />
											<span>{t("common.cancel", "取消")}</span>
										</button>
										<button
											type="button"
											className={SD_SHEET_BTN_PRIMARY}
											disabled={state.isSaving}
											onClick={() => void useSkillsStore.getState().saveFile()}
										>
											<Save size={13} />
											<span>{t("common.save", "保存")}</span>
										</button>
									</>
								) : (
									<>
										{canCopy ? (
											<button type="button" className={SD_SHEET_BTN} onClick={handleCopy}>
												{copied ? <Check size={13} className="text-[var(--sd-dot-on)]" /> : <Copy size={13} />}
												<span>{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}</span>
											</button>
										) : null}
										{canEdit ? (
											<button
												type="button"
												className={SD_SHEET_BTN_OUTLINED}
												onClick={() => useSkillsStore.getState().startEditing()}
											>
												<Pencil size={12} />
												<span>{t("common.edit", "编辑")}</span>
											</button>
										) : null}
									</>
								)}
							</div>
						</div>

						{state.isEditing && state.file ? (
							<div className={SD_VIEWPORT}>
								{state.file.kind === "markdown" ? (
									<LazyMarkdownEditor value={state.editBuffer} onChange={(v) => useSkillsStore.getState().updateEditBuffer(v)} />
								) : (
									<LazyCodeEditor
										value={state.editBuffer}
										lang={langFromName(state.file.name)}
										onChange={(v) => useSkillsStore.getState().updateEditBuffer(v)}
									/>
								)}
							</div>
						) : state.file ? (
							<SkillFileBody
								file={state.file}
								skillName={skill.name}
								skillTree={state.skillTree}
								isLoading={state.isLoadingFile}
							/>
						) : (
							<div className={SD_LOADING}>
								{state.isLoadingTree ? <WorkingLogo /> : <span>{t("preview.noPreview", "暂无可预览内容")}</span>}
							</div>
						)}
					</section>
				</div>
			</div>
		</div>
	);
}
