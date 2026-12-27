import { useTranslation } from "react-i18next";
import {
	ArrowUp,
	ChevronDown,
	FilePlus2,
	FolderClosed,
	Sparkles,
	TerminalSquare,
	Upload,
} from "lucide-react";
import {
	Button,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Input,
	Tooltip,
} from "../ui/index.js";

export interface StartPageLaunchpadProps {
	btwDraft: string;
	onBtwDraftChange: (value: string) => void;
	btwInvestigate: boolean;
	onToggleBtwInvestigate: () => void;
	recentBtwQuestion?: string;
	onSubmitBtw: () => void;
	onOpenDockedBtw: () => void;
	terminalCount: number;
	onOpenTerminal: () => void;
	onTriggerUpload: () => void;
	onCreateQuickItem: (mode: "md" | "code" | "dir") => void;
	onOpenNewTerminalTab: () => void;
}

export function StartPageLaunchpad({
	btwDraft,
	onBtwDraftChange,
	btwInvestigate,
	onToggleBtwInvestigate,
	recentBtwQuestion,
	onSubmitBtw,
	onOpenDockedBtw,
	terminalCount,
	onOpenTerminal,
	onTriggerUpload,
	onCreateQuickItem,
	onOpenNewTerminalTab,
}: StartPageLaunchpadProps) {
	const { t } = useTranslation();

	return (
		<>
			{/* Standalone "随便问问" Composer Card (lightweight, border-only) */}
			<section aria-label={t("btw.title")}>
				<div className="flex flex-col gap-2.5 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-2.5 transition-colors focus-within:border-[var(--inno-border-strong)]">
					<input
						type="text"
						value={btwDraft}
						onChange={(event) => onBtwDraftChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								onSubmitBtw();
							}
						}}
						placeholder="随便问问，检索全局文件与历史对话…"
						aria-label="随便问问"
						className="w-full min-w-0 bg-transparent text-sm text-[var(--inno-text)] outline-none placeholder:text-[var(--inno-text-subtle)]"
					/>
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-2">
							<Tooltip label="开启后可只读检索全局工作区文件、历史会话与知识库，不会修改任何文件" tier="info">
								<button
									type="button"
									aria-pressed={btwInvestigate}
									className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 -ml-1.5 text-xs transition-colors hover:bg-[var(--inno-surface-muted)] ${
										btwInvestigate
											? "font-medium text-[var(--inno-text-muted)] hover:text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									}`}
									onClick={onToggleBtwInvestigate}
								>
									<Sparkles size={12} aria-hidden="true" />
									<span>{btwInvestigate ? "全局调查" : "纯快问"}</span>
								</button>
							</Tooltip>
							{recentBtwQuestion ? (
								<button
									type="button"
									className="min-w-0 truncate text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)] hover:underline"
									onClick={onOpenDockedBtw}
								>
									继续：{recentBtwQuestion}
								</button>
							) : null}
						</div>
						<button
							type="button"
							aria-label={t("btw.send")}
							disabled={!btwDraft.trim()}
							onClick={onSubmitBtw}
							className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--inno-primary-bg)] text-[var(--inno-primary-fg)] transition-opacity disabled:opacity-25"
						>
							<ArrowUp size={14} strokeWidth={2} aria-hidden="true" />
						</button>
					</div>
				</div>
			</section>

			{/* Section 1: "打开" — 3 Clean Launchpad Rows (borderless soft-pill actions) */}
			<section aria-label="打开" className="flex flex-col gap-2">
				<h3 className="text-sm font-semibold text-[var(--inno-text)]">打开</h3>
				<div className="flex flex-col gap-0.5">
					<div className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--inno-surface-muted)]/60">
						<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]">
							<TerminalSquare size={18} strokeWidth={1.75} aria-hidden="true" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="flex items-center gap-1.5">
								<span className="truncate text-sm font-medium text-[var(--inno-text)]">终端</span>
								{terminalCount > 0 ? (
									<span className="inline-flex items-center gap-1 text-xs text-[var(--inno-text-subtle)]">
										<span className="h-1.5 w-1.5 rounded-full bg-[var(--inno-success)]" aria-hidden="true" />
										{terminalCount}
									</span>
								) : null}
							</div>
							<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">运行命令和查看输出。</p>
						</div>
						<Button
							size="xs"
							variant="ghost"
							shape="pill"
							aria-label="打开终端"
							className="min-w-[64px] shrink-0 bg-[var(--inno-surface-muted)] px-3 text-[var(--inno-text)] hover:bg-[var(--inno-sidebar-active)]"
							onClick={onOpenTerminal}
						>
							打开
						</Button>
					</div>

					<div className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--inno-surface-muted)]/60">
						<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]">
							<Upload size={18} strokeWidth={1.75} aria-hidden="true" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm font-medium text-[var(--inno-text)]">上传文件</div>
							<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">从本机选择文件添加到当前工作区。</p>
						</div>
						<Button
							size="xs"
							variant="ghost"
							shape="pill"
							aria-label="上传文件"
							className="min-w-[64px] shrink-0 bg-[var(--inno-surface-muted)] px-3 text-[var(--inno-text)] hover:bg-[var(--inno-sidebar-active)]"
							onClick={onTriggerUpload}
						>
							上传
						</Button>
					</div>

					<div className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--inno-surface-muted)]/60">
						<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]">
							<FilePlus2 size={18} strokeWidth={1.75} aria-hidden="true" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm font-medium text-[var(--inno-text)]">新建</div>
							<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">创建文档、代码文件或文件夹。</p>
						</div>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									size="xs"
									variant="ghost"
									shape="pill"
									className="min-w-[64px] shrink-0 gap-0.5 bg-[var(--inno-surface-muted)] px-3 text-[var(--inno-text)] hover:bg-[var(--inno-sidebar-active)]"
								>
									<span>新建</span>
									<ChevronDown size={12} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" sideOffset={4} className="min-w-[152px]">
								<DropdownMenuItem onSelect={() => onCreateQuickItem("md")}>Markdown 文档</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => onCreateQuickItem("code")}>代码文件 (.py)</DropdownMenuItem>
								<DropdownMenuItem onSelect={() => onCreateQuickItem("dir")}>新建文件夹</DropdownMenuItem>
								<DropdownMenuSeparator />
								<DropdownMenuItem onSelect={onOpenNewTerminalTab}>新建终端</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
			</section>
		</>
	);
}

export interface CreateFolderDialogProps {
	open: boolean;
	name: string;
	error: string;
	creating: boolean;
	onNameChange: (value: string) => void;
	onClose: () => void;
	onConfirm: () => void;
}

export function CreateFolderDialog({
	open,
	name,
	error,
	creating,
	onNameChange,
	onClose,
	onConfirm,
}: CreateFolderDialogProps) {
	const { t } = useTranslation();
	if (!open) return null;

	return (
		<Dialog scoped label={t("workspaceStart.newFolder", "新建文件夹")} onClose={() => { if (!creating) onClose(); }}>
			<form
				className="flex w-full max-w-[360px] flex-col gap-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-4 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
				onSubmit={(event) => {
					event.preventDefault();
					onConfirm();
				}}
			>
				<div className="flex items-center gap-2 text-sm font-medium">
					<FolderClosed size={16} className="text-[var(--inno-text-muted)]" aria-hidden="true" />
					<span>{t("workspaceStart.newFolder", "新建文件夹")}</span>
				</div>
				<Input
					data-autofocus
					value={name}
					onChange={(event) => onNameChange(event.target.value)}
					placeholder={t("workspaceStart.folderNamePlaceholder", "输入文件夹名称…")}
					aria-label={t("workspaceStart.folderNameLabel", "文件夹名称")}
					disabled={creating}
				/>
				{error ? <p role="alert" className="text-xs text-[var(--inno-danger)]">{error}</p> : null}
				<div className="flex items-center justify-end gap-2 pt-1">
					<Button type="button" size="sm" shape="pill" variant="secondary" disabled={creating} onClick={onClose}>
						{t("common.cancel", "取消")}
					</Button>
					<Button type="submit" size="sm" shape="pill" variant="primary" disabled={creating || !name.trim()}>
						{creating ? t("workspaceStart.creating", "创建中…") : t("workspaceStart.createAndOpen", "创建并打开")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
