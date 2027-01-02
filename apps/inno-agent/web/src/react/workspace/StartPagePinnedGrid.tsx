import { Check, ChevronDown, Pin, PinOff, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { kindFromName, extensionOf } from "../chat/smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { Button, Dialog, IconButton, Tooltip } from "../ui/index.js";
import { FileCoverArt } from "./FileCoverArt.js";
import { isCodeFile, type StartFile } from "./start-page-utils.js";

export interface StartPinnedFileItem extends StartFile {
	size?: number;
	updatedAt?: string;
	sourceSessionTitle?: string;
}

export function DraftsNoticeBar({
	drafts,
	workspaceName,
	onOpenDraft,
}: {
	drafts: StartFile[];
	workspaceName: (workspaceId: string | null) => string;
	onOpenDraft: (file: StartFile) => void;
}) {
	const { t } = useTranslation();
	if (drafts.length === 0) return null;

	return (
		<div
			className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[color-mix(in_srgb,var(--inno-warning)_32%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-warning)_8%,var(--inno-surface))] px-3 py-2 text-xs"
			role="region"
			aria-label={t("workspaceStart.unsavedDrafts", "未保存草稿")}
		>
			<span className="font-medium text-inno-warning">
				{t("workspaceStart.unsavedDraftsCount", {
					count: drafts.length,
					defaultValue: `${drafts.length} 个未保存草稿`,
				})}
			</span>
			<div className="flex flex-wrap items-center gap-1.5">
				{drafts.map((file) => (
					<button
						key={`${file.workspaceId ?? "temp"}:${file.path}`}
						type="button"
						onClick={() => onOpenDraft(file)}
						title={`${workspaceName(file.workspaceId)} / ${file.path}`}
						className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-inno-border bg-inno-surface px-2.5 py-1 text-xs font-medium text-inno-text transition-colors hover:border-inno-accent hover:text-inno-accent"
					>
						<span className="max-w-[160px] truncate">{file.name}</span>
					</button>
				))}
			</div>
		</div>
	);
}

export function StartPagePinnedGrid({
	pinnedFiles,
	manageCandidates,
	pinnedPathSet,
	previewTextByPath,
	expanded,
	onToggleExpanded,
	onOpenFile,
	onTogglePin,
}: {
	pinnedFiles: StartPinnedFileItem[];
	manageCandidates: StartPinnedFileItem[];
	pinnedPathSet: ReadonlySet<string>;
	previewTextByPath: ReadonlyMap<string, string>;
	expanded: boolean;
	onToggleExpanded: () => void;
	onOpenFile: (file: StartPinnedFileItem) => void;
	onTogglePin: (path: string) => void;
}) {
	const { t } = useTranslation();
	const [manageOpen, setManageOpen] = useState(false);

	if (pinnedFiles.length === 0) return null;

	return (
		<section aria-label={t("workspaceStart.pinnedFiles", "置顶文件")}>
			<div className="mb-[11px] flex items-center justify-between gap-2">
				<button
					type="button"
					aria-expanded={expanded}
					onClick={onToggleExpanded}
					className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-base font-semibold tracking-[0.01em] text-inno-text transition-colors hover:text-inno-accent"
				>
					<Pin size={14} className="text-inno-text-subtle" aria-hidden="true" />
					<span>{t("workspaceStart.pinnedFiles", "置顶文件")}</span>
					<ChevronDown
						size={14}
						className={`text-inno-text-subtle transition-transform ${expanded ? "" : "-rotate-90"}`}
						aria-hidden="true"
					/>
				</button>

				<Tooltip label={t("workspaceStart.managePins", "管理置顶")}>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("workspaceStart.managePins", "管理置顶")}
						onClick={() => setManageOpen(true)}
					>
						<SlidersHorizontal size={14} />
					</IconButton>
				</Tooltip>
			</div>

			{expanded ? (
				<div className="inno-ws-pin-grid grid grid-cols-2 gap-[13px]">
					{pinnedFiles.map((file) => {
						const ext = extensionOf(file.name);
						const stem = file.name.includes(".") ? file.name.slice(0, file.name.lastIndexOf(".")) : file.name;
						return (
							<article
								key={`${file.workspaceId ?? "temp"}:${file.path}`}
								className="inno-ws-file-card group/pin relative overflow-hidden rounded-[14px] border border-inno-border bg-inno-surface shadow-[0_2px_5px_rgba(73,90,126,0.04)] transition-[box-shadow,border-color] [contain:layout_style_paint] [content-visibility:auto] [contain-intrinsic-size:auto_180px] hover:border-[color-mix(in_srgb,var(--inno-accent)_35%,var(--inno-border))] hover:shadow-[0_5px_15px_rgba(64,94,153,0.09)]"
							>
								<button
									type="button"
									onClick={() => onOpenFile(file)}
									className="flex w-full cursor-pointer flex-col items-stretch border-0 bg-transparent p-0 text-left"
								>
									<FileCoverArt
										file={file}
										workspaceId={file.workspaceId}
										previewText={previewTextByPath.get(file.path)}
									/>
									<span className="inno-ws-pin-foot flex w-full min-w-0 items-center gap-2 px-3 py-2.5">
										<FileTypeIcon
											variant="badge"
											kind={kindFromName(file.name)}
											ext={ext}
											isCode={isCodeFile(file.name)}
											size={22}
										/>
										<b className="truncate text-inno-caption font-medium text-inno-text">
											{stem || file.name}
										</b>
									</span>
								</button>

								<Tooltip label={t("workspaceStart.unpinFile", "取消置顶")}>
									<IconButton
										size="xs"
										shape="pill"
										aria-label={t("workspaceStart.unpinFileAria", { name: file.name, defaultValue: `取消置顶 · ${file.name}` })}
										onClick={() => onTogglePin(file.path)}
										className="absolute top-[7px] right-[7px] border border-inno-border bg-inno-surface opacity-0 transition-opacity group-hover/pin:opacity-100 group-focus-within/pin:opacity-100"
									>
										<PinOff size={13} />
									</IconButton>
								</Tooltip>
							</article>
						);
					})}
				</div>
			) : null}

			{manageOpen ? (
				<ManagePinsDialog
					candidates={manageCandidates}
					pinnedPathSet={pinnedPathSet}
					onTogglePin={onTogglePin}
					onClose={() => setManageOpen(false)}
				/>
			) : null}
		</section>
	);
}

function ManagePinsDialog({
	candidates,
	pinnedPathSet,
	onTogglePin,
	onClose,
}: {
	candidates: StartPinnedFileItem[];
	pinnedPathSet: ReadonlySet<string>;
	onTogglePin: (path: string) => void;
	onClose: () => void;
}) {
	const { t } = useTranslation();

	return (
		<Dialog
			label={t("workspaceStart.managePins", "管理置顶")}
			onClose={onClose}
			className="w-[min(420px,92vw)] rounded-2xl border border-inno-border bg-inno-bg p-5 text-inno-text shadow-inno-panel"
		>
			<div className="flex max-h-[75dvh] flex-col gap-3">
				<header className="flex items-center justify-between gap-2">
					<h2 className="text-base font-semibold">{t("workspaceStart.pinnedFiles", "置顶文件")}</h2>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</header>

				<div className="inno-stable-scroll flex flex-col gap-1 overflow-y-auto pr-1">
					{candidates.map((file) => {
						const pinned = pinnedPathSet.has(file.path);
						return (
							<button
								key={file.path}
								type="button"
								aria-pressed={pinned}
								onClick={() => onTogglePin(file.path)}
								className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 text-start text-sm transition-colors ${
									pinned
										? "border-[color-mix(in_srgb,var(--inno-accent)_32%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-accent)_7%,var(--inno-surface))]"
										: "border-transparent bg-inno-surface hover:bg-inno-surface-muted"
								}`}
							>
								<FileTypeIcon
									variant="badge"
									kind={kindFromName(file.name)}
									ext={extensionOf(file.name)}
									isCode={isCodeFile(file.name)}
									size={22}
								/>
								<span className="min-w-0 flex-1 truncate text-inno-text">{file.name}</span>
								<span className={`inline-flex items-center gap-1 text-xs ${pinned ? "text-inno-accent" : "text-inno-text-subtle"}`}>
									{pinned ? (
										<>
											<Check size={13} aria-hidden="true" />
											<span>{t("workspaceStart.pinned", "已置顶")}</span>
										</>
									) : (
										<span>{t("workspaceStart.pinFile", "置顶")}</span>
									)}
								</span>
							</button>
						);
					})}
				</div>

				<div className="flex justify-end pt-1">
					<Button type="button" variant="primary" size="sm" shape="pill" onClick={onClose}>
						{t("common.done", "完成")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
