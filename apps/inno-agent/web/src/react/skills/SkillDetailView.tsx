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
import { skillsStore } from "../../stores/skills-store.js";
import { skillRawUrl } from "../../api/skills.js";
import type { SkillDisplayCopy, SkillInfo } from "../../types/skills.js";
import type { WorkspaceFileDetail, WorkspaceFileKind, WorkspaceTreeNode } from "../../types/workspace.js";
import { injectRestrictedHead, INTERACTIVE_PREVIEW_CSP, RESTRICTED_PREVIEW_CSP } from "../../utils/sanitize-markup.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { extractSkillVersion, resolveSkillRelativePath, stripSkillFrontmatter } from "../../utils/skill-markdown.js";
import type { SkillWorkspaceUsage } from "../../utils/workspace-skills.js";
import { useStoreSnapshot } from "../hooks.js";
import {
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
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
						className="sd-sheet-btn sd-sheet-btn--outlined"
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
		<div className="sd-tree-group">
			{nodes.map((node) => {
				const isDir = node.type === "directory";
				const isOpen = isDir && openDirs.has(node.path);
				const isSelected = !isDir && activePath === node.path;
				const paddingLeft = 8 + depth * 14;
				return (
					<div key={node.path}>
						<button
							type="button"
							className="sd-tree-row"
							data-selected={isSelected ? "true" : "false"}
							style={{ paddingLeft }}
							onClick={() => (isDir ? onToggleDir(node.path) : onSelectFile(node.path))}
						>
							{isDir ? (
								<span className="sd-tree-chevron" data-open={isOpen ? "true" : "false"} aria-hidden="true">
									<ChevronRight size={12} />
								</span>
							) : null}
							<span className="sd-tree-icon" aria-hidden="true">
								{fileIcon(node.name, isDir, isOpen)}
							</span>
							<FileName name={node.name} title={node.name} className="min-w-0 flex-1" />
							{!isDir && node.size !== undefined ? (
								<span className="sd-tree-size">{formatSize(node.size)}</span>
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
				void skillsStore.selectFile(resolvedPath);
			},
		};
	}, [file.kind, file.path, skillTree]);

	if (isLoading) {
		return (
			<div className="sd-loading">
				<WorkingLogo />
				<span>{t("preview.loadingFile", "加载中…")}</span>
			</div>
		);
	}

	if (file.kind === "markdown") {
		const raw = file.content ?? "";
		const displayContent = file.name.toLowerCase() === "skill.md" ? stripSkillFrontmatter(raw) : raw;
		return (
			<div className="sd-prose">
				<MarkdownArtifact content={displayContent} relativeLinks={relativeLinks} />
			</div>
		);
	}

	if (file.kind === "html") {
		return (
			<div className="sd-viewport">
				<SkillHtmlPreview file={file} />
			</div>
		);
	}

	if (file.kind === "pdf") {
		const pdfUrl = file.url ?? skillRawUrl(skillName, file.path);
		return (
			<div className="sd-viewport">
				<Suspense fallback={<div className="sd-loading">{t("preview.loadingFile", "正在加载文件…")}</div>}>
					<SkillPdfPreview url={pdfUrl} name={file.name} />
				</Suspense>
			</div>
		);
	}

	if (file.kind === "image") {
		return (
			<div className="sd-viewport flex items-center justify-center bg-[var(--inno-surface-muted)] p-6">
				<img className="max-h-full max-w-full rounded-lg object-contain" src={file.url ?? skillRawUrl(skillName, file.path)} alt={file.name} />
			</div>
		);
	}

	if (file.kind === "binary") {
		return (
			<div className="sd-loading">
				<div className="text-sm font-medium text-[var(--sd-ink)]">{file.name}</div>
				<div>{t("preview.binaryFile", "二进制文件")} · {formatSize(file.size)}</div>
				<button type="button" className="sd-sheet-btn sd-sheet-btn--outlined mt-1" onClick={() => void skillsStore.openAsText()}>
					<FileCode2 size={13} />
					{t("preview.openAsText", "以文本打开")}
				</button>
			</div>
		);
	}

	return (
		<div className="sd-viewport">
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

	const state = useStoreSnapshot(skillsStore, () => ({
		skillTree: skillsStore.skillTree,
		isLoadingTree: skillsStore.isLoadingTree,
		file: skillsStore.currentFile,
		isLoadingFile: skillsStore.isLoadingFile,
		isEditing: skillsStore.isEditing,
		editBuffer: skillsStore.editBuffer,
		isSaving: skillsStore.isSaving,
	}));

	const [navOverride, setNavOverride] = useState<boolean | null>(null);
	const [openDirs, setOpenDirs] = useState<Set<string>>(() => new Set());
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		setNavOverride(null);
	}, [skill.name]);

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
				if (!skillsStore.isSaving) void skillsStore.saveFile();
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
		<div className="inno-skill-detail-canvas sd-canvas inno-stable-scroll">
			{/* Sticky minimal navigation bar */}
			<header className="sd-topbar">
				<div className="sd-topbar-inner">
					<button type="button" className="sd-back-btn" onClick={onBack}>
						<ArrowLeft size={15} />
						<span>{t("skills.backToWarehouse", "技能仓库")}</span>
					</button>

					<div className="sd-topbar-actions">
						<label className="sd-switch-label">
							<span>{skill.enabled ? t("common.enabled", "已启用") : t("common.disabled", "已停用")}</span>
							<Switch
								checked={skill.enabled}
								onChange={(checked) => void skillsStore.setEnabled(skill.name, checked)}
								aria-label={t("skills.toggleEnable", "启用或停用技能")}
							/>
						</label>

						{hasUpdate && onUpdate ? (
							<button
								type="button"
								className="sd-sheet-btn sd-sheet-btn--outlined"
								disabled={isUpdating}
								onClick={onUpdate}
							>
								<ArrowUpCircle size={13} />
								<span>
									{isUpdating
										? t("skills.updating", "更新中…")
										: remoteVersion
											? t("skills.updateToVersion", {
													version: remoteVersion.startsWith("v") ? remoteVersion : `v${remoteVersion}`,
													defaultValue: `更新到 ${remoteVersion.startsWith("v") ? remoteVersion : `v${remoteVersion}`}`,
												})
											: t("skills.updateSkill", "更新")}
								</span>
							</button>
						) : null}

						<button type="button" className="sd-primary-btn" onClick={onUse}>
							<Sparkles size={13} />
							<span>{t("skills.useSkill", "使用")}</span>
						</button>

						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<button
									type="button"
									className="sd-icon-btn"
									aria-label={t("common.more", "更多")}
								>
									<MoreHorizontal size={16} />
								</button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-[152px]">
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} />}
									label={t("preview.refresh", "刷新")}
									onSelect={() => void skillsStore.refreshTree()}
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
			<div className="sd-container">
				{/* Hero Skill Identity */}
				<section className="sd-hero">
					<div className="sd-hero-icon" aria-hidden="true">
						<SkillGlyph name={skill.name} category={category} size={26} />
					</div>
					<div className="sd-hero-body">
						<div className="sd-hero-title-row">
							<h1 className="sd-hero-title" title={skill.name}>{friendlyName}</h1>
							{category ? (
								<span className="sd-hero-chip">{t(`categories.${category}`, category)}</span>
							) : null}
							{version ? (
								<span className="sd-hero-chip">{version.startsWith("v") ? version : `v${version}`}</span>
							) : null}
						</div>
						<p className="sd-hero-desc">{friendlyDescription}</p>
						<div className="sd-hero-meta">
							{fileCount > 0 ? (
								<span>{t("skills.fileCount", { count: fileCount, defaultValue: `${fileCount} 个文件` })}</span>
							) : null}
							{fileCount > 0 && updatedLabel ? <span className="sd-hero-meta-dot" aria-hidden="true">·</span> : null}
							{updatedLabel ? (
								<span>{t("skills.updatedAtLabel", { date: updatedLabel, defaultValue: `更新于 ${updatedLabel}` })}</span>
							) : null}
							{onManageWorkspaces ? (
								<>
									{fileCount > 0 || updatedLabel ? <span className="sd-hero-meta-dot" aria-hidden="true">·</span> : null}
									<button
										type="button"
										onClick={onManageWorkspaces}
										className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--inno-text-muted)] transition-colors duration-[var(--inno-dur-fast)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
									>
										<Folder size={12} className="shrink-0" aria-hidden="true" />
										<span>
											{workspaceUsages.length > 0
												? (() => {
														const sep = i18n.language.toLowerCase().startsWith("zh") ? "、" : ", ";
														return workspaceUsages.length <= 2
															? t("skills.usedInWorkspaceNames", {
																	names: workspaceUsages.map((u) => u.name).join(sep),
																	defaultValue: `已用于 ${workspaceUsages.map((u) => u.name).join(sep)}`,
																})
															: t("skills.usedInWorkspaceNamesMore", {
																	names: workspaceUsages.slice(0, 2).map((u) => u.name).join(sep),
																	count: workspaceUsages.length,
																	defaultValue: `已用于 ${workspaceUsages.slice(0, 2).map((u) => u.name).join(sep)} 等 ${workspaceUsages.length} 个工作区`,
																});
													})()
												: t("skills.assignWorkspaces", "分配到工作区")}
										</span>
									</button>
								</>
							) : null}
						</div>
					</div>
				</section>

				{/* Adaptive Document Workspace */}
				<div
					className={`sd-body${isMultiFile ? " sd-body--multi" : ""}`}
					data-nav-open={showNav ? "true" : "false"}
				>
					{isMultiFile ? (
						<aside
							className="sd-nav"
							aria-label={t("skills.filesTitle", "技能文件")}
							aria-hidden={!showNav}
						>
							<div className="sd-nav-inner">
								<div className="sd-nav-head">
									<span className="sd-nav-title">
										<span>{t("skills.filesTitle", "技能文件")}</span>
										{fileCount > 0 ? <span className="sd-nav-count">{fileCount}</span> : null}
									</span>
									<button
										type="button"
										className="sd-icon-btn !h-7 !w-7"
										tabIndex={showNav ? 0 : -1}
										aria-label={t("common.collapseSidebar", "折叠侧边栏")}
										onClick={() => setNavOverride(false)}
									>
										<PanelLeftClose size={14} />
									</button>
								</div>
								<div className="sd-nav-list inno-stable-scroll">
									{state.isLoadingTree && !state.skillTree?.length ? (
										<div className="sd-loading !min-h-[140px]">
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
											onSelectFile={(path) => void skillsStore.selectFile(path)}
										/>
									)}
								</div>
							</div>
						</aside>
					) : null}

					{/* Elevated White Document Sheet */}
					<section className="sd-sheet">
						<div className="sd-sheet-head">
							<div className="sd-sheet-head-left">
								{isMultiFile && !showNav ? (
									<button
										type="button"
										className="sd-sheet-btn sd-sheet-btn--outlined !h-7 !px-2.5"
										aria-label={t("common.expandSidebar", "展开侧边栏")}
										onClick={() => setNavOverride(true)}
									>
										<PanelLeftOpen size={13} />
										<span>{fileCount}</span>
									</button>
								) : null}
								{state.file ? (
									<div className="sd-breadcrumb">
										<span className="sd-tree-icon" aria-hidden="true">
											{fileIcon(state.file.name, false)}
										</span>
										{breadcrumbDir ? (
											<span className="sd-breadcrumb-dir">{breadcrumbDir} /</span>
										) : null}
										<FileName name={state.file.name} title={state.file.path} className="sd-breadcrumb-name" />
										<span className="sd-breadcrumb-size">· {formatSize(state.file.size)}</span>
									</div>
								) : (
									<span className="text-xs text-[var(--sd-ink-subtle)]">
										{t("preview.selectFile", "选择文件以预览")}
									</span>
								)}
								{state.isEditing ? (
									<span className="sd-editing-pill">{t("files.editing", "编辑中")}</span>
								) : null}
							</div>

							<div className="sd-sheet-head-actions">
								{state.isEditing && state.file ? (
									<>
										<button
											type="button"
											className="sd-sheet-btn"
											disabled={state.isSaving}
											onClick={() => skillsStore.cancelEditing()}
										>
											<X size={13} />
											<span>{t("common.cancel", "取消")}</span>
										</button>
										<button
											type="button"
											className="sd-sheet-btn sd-sheet-btn--primary"
											disabled={state.isSaving}
											onClick={() => void skillsStore.saveFile()}
										>
											<Save size={13} />
											<span>{t("common.save", "保存")}</span>
										</button>
									</>
								) : (
									<>
										{canCopy ? (
											<button type="button" className="sd-sheet-btn" onClick={handleCopy}>
												{copied ? <Check size={13} className="text-[var(--sd-dot-on)]" /> : <Copy size={13} />}
												<span>{copied ? t("common.copied", "已复制") : t("common.copy", "复制")}</span>
											</button>
										) : null}
										{canEdit ? (
											<button
												type="button"
												className="sd-sheet-btn sd-sheet-btn--outlined"
												onClick={() => skillsStore.startEditing()}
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
							<div className="sd-viewport">
								{state.file.kind === "markdown" ? (
									<LazyMarkdownEditor value={state.editBuffer} onChange={(v) => skillsStore.updateEditBuffer(v)} />
								) : (
									<LazyCodeEditor
										value={state.editBuffer}
										lang={langFromName(state.file.name)}
										onChange={(v) => skillsStore.updateEditBuffer(v)}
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
							<div className="sd-loading">
								{state.isLoadingTree ? <WorkingLogo /> : <span>{t("preview.noPreview", "暂无可预览内容")}</span>}
							</div>
						)}
					</section>
				</div>
			</div>
		</div>
	);
}
