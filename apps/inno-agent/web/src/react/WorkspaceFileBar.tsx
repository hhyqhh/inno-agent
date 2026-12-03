import { createContext, useContext, useEffect, type ReactNode } from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "./ui/index.js";
import { FileName } from "./FileName.js";

type LeadingSetter = (node: ReactNode) => void;

export const WorkspaceFileBarLeadingContext = createContext<LeadingSetter | null>(null);

/**
 * Lets a preview pane (e.g. DocxPreview, PptxPreview, XlsxPreview) mount its
 * borderless view dropdown or metadata directly into the shared top file bar,
 * eliminating stacked double toolbars. Returns true when hosted inside a
 * WorkspaceFileBar provider so standalone previews can fall back gracefully.
 */
export function useWorkspaceFileBarLeading(node: ReactNode): boolean {
	const setLeading = useContext(WorkspaceFileBarLeadingContext);
	useEffect(() => {
		if (!setLeading) return;
		setLeading(node);
		return () => { setLeading(null); };
	}, [setLeading, node]);
	return setLeading !== null;
}

/**
 * Unified 44px document header bar shared across preview and edit modes.
 * Because the tab strip above already owns the filename, this bar omits the
 * duplicate filename & folder icon by default and keeps a clean single-row
 * rhythm: leading view/back slot on the left, primary pill CTA & actions on
 * the right.
 */
export function WorkspaceFileBar({ name, showName = false, leading, onToggleSidebar, sidebarOpen, children }: {
	name: string;
	path?: string;
	showName?: boolean;
	leading?: ReactNode;
	onToggleSidebar?: () => void;
	sidebarOpen?: boolean;
	children?: ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<div className="inno-workspace-content-toolbar inno-workspace-filebar flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5">
			<div className="flex min-w-0 flex-1 items-center gap-2">
				{onToggleSidebar ? <IconButton
					size="xs"
					shape="pill"
					className="inno-workspace-pane-toggle shrink-0"
					onClick={onToggleSidebar}
					title={sidebarOpen ? t("common.collapseSidebar", "收起侧栏") : t("common.expandSidebar", "展开侧栏")}
					aria-label={sidebarOpen ? t("common.collapseSidebar", "收起侧栏") : t("common.expandSidebar", "展开侧栏")}
				>
					{sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
				</IconButton> : null}
				{showName ? <FileName name={name} className="min-w-0 text-sm font-medium" title={name} /> : null}
				{leading ? <div className="flex min-w-0 items-center gap-1.5">{leading}</div> : null}
			</div>
			<div className="inno-workspace-filebar-actions flex shrink-0 items-center gap-1.5">{children}</div>
		</div>
	);
}
