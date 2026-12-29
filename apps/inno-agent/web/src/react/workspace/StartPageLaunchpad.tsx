import {
	ArrowUp,
	ChevronDown,
	Code2,
	Compass,
	FilePlus,
	Folder,
	FolderPlus,
	MessageSquare,
	PanelLeft,
	Plus,
	RefreshCw,
	Sparkles,
	Terminal,
	Upload,
	X,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { WorkspaceFolderIcon } from "../home/WorkspaceFolderIcon.js";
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
	Tooltip,
} from "../ui/index.js";

export function StartPageHeader({
	currentWorkspace,
	activeWorkspaceId,
	visibleWorkspaces,
	workspaceLabel,
	loading,
	treeOpen,
	onToggleTree,
	onSelectWorkspace,
	onRefresh,
	onUploadClick,
	onCreateQuickItem,
	onOpenBtw,
	onOpenTerminal,
}: {
	currentWorkspace: WorkspaceMeta | null;
	activeWorkspaceId: string | null;
	visibleWorkspaces: WorkspaceMeta[];
	workspaceLabel: string;
	loading: boolean;
	treeOpen?: boolean;
	onToggleTree?: () => void;
	onSelectWorkspace: (workspaceId: string | null) => void;
	onRefresh: () => void;
	onUploadClick: () => void;
	onCreateQuickItem: (mode: "md" | "code" | "dir") => void;
	onOpenBtw: () => void;
	onOpenTerminal: () => void;
}) {
	const { t } = useTranslation();

	return (
		<header className="flex min-w-0 items-center gap-2">
			<DropdownMenu>
				<Tooltip label={t("workspaceStart.switchWorkspace", "切换工作区")}>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							className="-ml-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-full border-0 bg-transparent px-1.5 py-0.5 text-left transition-colors hover:bg-inno-surface-muted"
						>
							<WorkspaceFolderIcon
								variant="layered"
								size={26}
								icon={currentWorkspace?.icon}
								isTemp={!currentWorkspace || currentWorkspace.isTemp}
								toneKey={currentWorkspace?.id ?? "temp"}
								label={workspaceLabel}
								skills={[...(currentWorkspace?.skillNames ?? []), ...(currentWorkspace?.privateSkillNames ?? [])]}
							/>
							<b className="truncate text-[clamp(14px,3.2cqw,16px)] font-semibold tracking-[0.01em] text-inno-text">
								{currentWorkspace?.name ?? t("workspaceStart.workspaceFallback", "工作区")}
							</b>
							<ChevronDown size={14} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
						</button>
					</DropdownMenuTrigger>
				</Tooltip>
				<DropdownMenuContent align="start" sideOffset={6} className="max-h-72 min-w-[200px] overflow-y-auto">
					{visibleWorkspaces.map((ws) => (
						<DropdownMenuItem key={ws.id} onSelect={() => onSelectWorkspace(ws.id)}>
							<Folder size={14} aria-hidden="true" />
							<span className="flex-1 truncate">{ws.name}</span>
							{ws.id === activeWorkspaceId ? <span className="text-xs text-inno-accent">✓</span> : null}
						</DropdownMenuItem>
					))}
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => onSelectWorkspace(null)}>
						<Folder size={14} aria-hidden="true" />
						<span className="flex-1 truncate">{t("workspace.tempWorkspaceLabel")}</span>
						{activeWorkspaceId === null ? <span className="text-xs text-inno-accent">✓</span> : null}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>

			<div className="ml-auto flex shrink-0 items-center gap-1.5">
				{onToggleTree ? (
					<Tooltip label={t("nav.files")}>
						<IconButton size="xs" shape="pill" aria-label={t("nav.files")} aria-expanded={treeOpen} onClick={onToggleTree}>
							<PanelLeft size={15} />
						</IconButton>
					</Tooltip>
				) : null}

				<Tooltip label={t("workspaceStart.refresh", "刷新")}>
					<IconButton
						size="xs"
						shape="pill"
						className="inno-ws-refresh-btn"
						aria-label={t("workspaceStart.refresh", "刷新")}
						onClick={onRefresh}
					>
						<RefreshCw size={15} className={loading ? "animate-spin" : undefined} />
					</IconButton>
				</Tooltip>

				<Button
					type="button"
					variant="secondary"
					size="sm"
					shape="pill"
					onClick={onUploadClick}
				>
					<Upload size={14} aria-hidden="true" />
					<span className="inno-ws-outline-label">{t("workspaceStart.uploadAction", "上传")}</span>
				</Button>

				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button type="button" variant="primary" size="sm" shape="pill">
							<Plus size={15} aria-hidden="true" />
							<span>{t("workspaceStart.newAction", "新建")}</span>
							<ChevronDown size={13} aria-hidden="true" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" sideOffset={6} className="min-w-[172px]">
						<DropdownMenuItem onSelect={() => onCreateQuickItem("md")}>
							<FilePlus size={14} aria-hidden="true" />
							<span>{t("workspaceStart.createMarkdown", "Markdown 文档")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => onCreateQuickItem("code")}>
							<Code2 size={14} aria-hidden="true" />
							<span>{t("workspaceStart.createCodeFile", "代码 / 文本文件")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => onCreateQuickItem("dir")}>
							<FolderPlus size={14} aria-hidden="true" />
							<span>{t("workspaceStart.newFolder")}</span>
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={onOpenBtw}>
							<MessageSquare size={14} aria-hidden="true" />
							<span>{t("workspaceStart.askBtwMenuItem", "辅助对话")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={onOpenTerminal}>
							<Terminal size={14} aria-hidden="true" />
							<span>{t("workspaceStart.terminalAction", "终端")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</header>
	);
}

export interface StartPageLaunchpadProps {
	btwDraft: string;
	onBtwDraftChange: (value: string) => void;
	btwSubmitting: boolean;
	btwInvestigate: boolean;
	onBtwInvestigateChange: (investigate: boolean) => void;
	recentBtwTitle: string | null;
	onOpenRecentBtw: () => void;
	onSubmitBtw: () => void;
}

/** Compact v2 47px gradient "随便问问" inline bar preserving read-only investigation toggle & recent resume. */
export function StartPageLaunchpad({
	btwDraft,
	onBtwDraftChange,
	btwSubmitting,
	btwInvestigate,
	onBtwInvestigateChange,
	recentBtwTitle,
	onOpenRecentBtw,
	onSubmitBtw,
}: StartPageLaunchpadProps) {
	const { t } = useTranslation();

	return (
		<div className="flex flex-col gap-1.5">
			<form
				className="inno-ws-ask-line flex h-[47px] items-center gap-[9px] rounded-full border border-transparent pr-[9px] pl-4 shadow-[0_3px_8px_rgba(81,130,223,0.05)]"
				onSubmit={(event) => {
					event.preventDefault();
					if (!btwSubmitting && btwDraft.trim()) onSubmitBtw();
				}}
			>
				<Sparkles size={18} className="shrink-0 text-[var(--inno-brand-2)]" aria-hidden="true" />
				<input
					type="text"
					value={btwDraft}
					onChange={(event) => onBtwDraftChange(event.target.value)}
					placeholder={t("workspaceStart.askPlaceholder", "随便问问，查找文件或梳理内容…")}
					aria-label={t("workspaceStart.askTitle")}
					className="min-w-0 flex-1 bg-transparent text-inno-caption text-inno-text outline-none placeholder:text-inno-text-subtle"
				/>
				<Tooltip
					label={
						btwInvestigate
							? t("workspaceStart.investigateTooltip", "仅只读检索工作区，不修改文件")
							: t("workspaceStart.quickAskTooltip", "纯对话快速提问，不读取工作区文件")
					}
				>
					<button
						type="button"
						aria-pressed={btwInvestigate}
						onClick={() => onBtwInvestigateChange(!btwInvestigate)}
						className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2.5 py-1 text-inno-micro font-medium transition-colors ${
							btwInvestigate
								? "bg-[color-mix(in_srgb,var(--inno-accent)_12%,transparent)] text-inno-accent"
								: "bg-transparent text-inno-text-subtle hover:bg-inno-surface-muted hover:text-inno-text"
						}`}
					>
						<Compass size={13} aria-hidden="true" />
						<span>
							{btwInvestigate
								? t("workspaceStart.investigateBadge", "只读检索")
								: t("workspaceStart.quickAskBadge", "纯快问")}
						</span>
					</button>
				</Tooltip>
				<Tooltip label={t("workspaceStart.sendAsk", "发送提问")}>
					<button
						type="submit"
						aria-label={t("workspaceStart.sendAsk", "发送提问")}
						disabled={btwSubmitting || !btwDraft.trim()}
						className="inline-flex h-[27px] w-[27px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[var(--inno-welcome-send-bg)] text-[var(--inno-welcome-send-fg)] transition-colors hover:enabled:bg-[var(--inno-welcome-send-bg-hover)] disabled:cursor-default disabled:bg-[color-mix(in_srgb,var(--inno-accent)_14%,var(--inno-surface))] disabled:text-inno-accent"
					>
						<ArrowUp size={15} aria-hidden="true" />
					</button>
				</Tooltip>
			</form>

			{recentBtwTitle ? (
				<div className="flex justify-end px-1">
					<button
						type="button"
						onClick={onOpenRecentBtw}
						className="inline-flex max-w-full cursor-pointer items-center gap-1 border-0 bg-transparent text-xs text-inno-text-subtle transition-colors hover:text-inno-accent"
					>
						<MessageSquare size={12} className="shrink-0" aria-hidden="true" />
						<span className="truncate">{t("workspaceStart.resumeAskPrefix", "继续")}: {recentBtwTitle}</span>
					</button>
				</div>
			) : null}
		</div>
	);
}

export function CreateFolderDialog({
	open,
	folderName,
	error,
	creating,
	onFolderNameChange,
	onClose,
	onSubmit,
}: {
	open: boolean;
	folderName: string;
	error: string;
	creating: boolean;
	onFolderNameChange: (value: string) => void;
	onClose: () => void;
	onSubmit: () => void;
}) {
	const { t } = useTranslation();
	if (!open) return null;

	return (
		<Dialog
			scoped
			label={t("workspaceStart.newFolder")}
			onClose={onClose}
		>
			<form
				className="flex w-[min(360px,92%)] flex-col gap-3 rounded-2xl border border-inno-border bg-inno-bg p-4 text-inno-text shadow-inno-panel"
				onSubmit={(event) => {
					event.preventDefault();
					void onSubmit();
				}}
			>
				<div className="flex items-center justify-between gap-2">
					<div className="text-sm font-medium text-[var(--inno-text)]">{t("workspaceStart.newFolder")}</div>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</div>
				<Input
					data-autofocus
					autoFocus
					value={folderName}
					onChange={(event) => onFolderNameChange(event.target.value)}
					placeholder={t("workspaceStart.folderNamePlaceholder")}
					aria-label={t("workspaceStart.folderNamePlaceholder")}
				/>
				{error ? <p className="text-xs text-[var(--inno-danger)]">{error}</p> : null}
				<div className="flex justify-end gap-2">
					<Button type="button" variant="secondary" size="sm" shape="pill" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" size="sm" shape="pill" disabled={creating || !folderName.trim()}>
						{t("common.create", "创建")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
