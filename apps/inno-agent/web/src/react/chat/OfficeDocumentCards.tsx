import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { OfficeDeliverable } from "../../utils/office-deliverables.js";
import { rememberFileOpenPreference } from "../../utils/file-open-preference.js";
import { extensionOf } from "./smart-input/kinds.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { WorkspaceOpenWithMenu } from "../WorkspaceOpenWithMenu.js";
import { Button } from "../ui/index.js";

const DEFAULT_VISIBLE_FILES = 3;

function splitFilePath(path: string): { name: string; dir: string } {
	const slash = path.lastIndexOf("/");
	if (slash === -1) return { name: path, dir: "" };
	return { name: path.slice(slash + 1), dir: path.slice(0, slash) };
}

/** Final deliverables stay in the conversation; opening is always a user action. */
export function OfficeDocumentCards({ files, onOpen }: { files: OfficeDeliverable[]; onOpen: (file: OfficeDeliverable) => void }) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);
	if (!files.length) return null;
	const hiddenCount = Math.max(0, files.length - DEFAULT_VISIBLE_FILES);
	const visibleFiles = expanded || hiddenCount === 0 ? files : files.slice(0, DEFAULT_VISIBLE_FILES);
	// The bubble's action row overlaps its bottom by 6px; reserve space so it
	// does not sit against the final file card's border.
	return (
		<div className="mt-3 flex min-w-0 flex-col gap-2 pb-3">
			{visibleFiles.map((file) => {
				const { name, dir } = splitFilePath(file.path);
				return (
					<div
						key={JSON.stringify([file.workspaceId, file.path])}
						className="flex min-w-0 items-center gap-3 rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-2.5 shadow-[0_2px_8px_color-mix(in_srgb,var(--inno-text)_3%,transparent)]"
					>
						<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-surface-muted)]">
							<FileTypeIcon variant="badge" kind={file.kind} ext={extensionOf(file.path)} size={28} />
						</div>
						<div className="min-w-0 flex-1">
							<Button
								variant="ghost"
								size="xs"
								shape="pill"
								className="h-auto max-w-full justify-start px-0 py-0.5 text-[var(--inno-text)] enabled:hover:bg-transparent enabled:hover:text-[var(--inno-accent)]"
								title={file.path}
								onClick={() => {
									onOpen(file);
									rememberFileOpenPreference(file.path, { kind: "preview" });
								}}
							>
								<span className="truncate text-sm font-medium">{name}</span>
							</Button>
							<div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--inno-text-muted)]">
								<span className="shrink-0">{file.type}</span>
								{dir ? <span className="truncate text-[var(--inno-text-subtle)]">{dir}</span> : null}
							</div>
						</div>
						<div className="shrink-0">
							<WorkspaceOpenWithMenu path={file.path} workspaceId={file.workspaceId} compact onOpenPreview={() => onOpen(file)} />
						</div>
					</div>
				);
			})}
			{hiddenCount > 0 ? (
				<div className="flex justify-start pt-0.5">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						shape="pill"
						aria-expanded={expanded}
						className="gap-1 px-3 text-xs text-[var(--inno-text-muted)] enabled:hover:text-[var(--inno-accent)]"
						onClick={() => setExpanded((prev) => !prev)}
					>
						{expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
						<span>
							{expanded
								? t("preview.collapseMoreFiles", "收起多余文件")
								: t("preview.expandMoreFiles", "展开其余 {{count}} 个文件", { count: hiddenCount })}
						</span>
					</Button>
				</div>
			) : null}
		</div>
	);
}
