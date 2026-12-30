import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MessageCircleQuestion } from "lucide-react";
import { useAppStore } from "../../stores/app-store.js";
import { useBtwStore } from "../../stores/btw-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { IconButton, Tooltip } from "../ui/index.js";

/** Shared "ask on the side" trigger rendered in either the desktop toolbar slot or browser chat header. */
export const BtwHeaderControl = memo(function BtwHeaderControl({
	sessionId,
	terminalControl,
}: {
	sessionId: string;
	terminalControl?: ReactNode;
}) {
	const { t } = useTranslation();
	const btwPanelOpen = useBtwStore((s) => s.isVisible);
	return (
		<div className="flex items-center gap-2">
			<Tooltip label={t("btw.title")} side="bottom">
				<IconButton
					size="sm"
					data-inno-btw-trigger=""
					className={`inno-conversation-btw-control pointer-events-auto [-webkit-app-region:no-drag] h-8 w-8 shrink-0 rounded-lg text-[var(--inno-text-subtle)] enabled:hover:bg-[var(--inno-surface-muted)] enabled:hover:text-[var(--inno-text)] ${btwPanelOpen ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)] [&[aria-expanded=true]:not([aria-pressed=true])]:bg-[var(--inno-accent-soft)] [&[aria-expanded=true]:not([aria-pressed=true])]:text-[var(--inno-accent)]" : ""}`}
					aria-label={t("btw.title")}
					aria-expanded={btwPanelOpen}
					onClick={() => {
						if (useAppStore.getState().workspaceMode === "collapsed") {
							void useBtwStore.getState().openFloating(sessionId);
						} else {
							void useBtwStore.getState().openInWorkspace(sessionId).then(() => {
								useWorkspaceStore.getState().setActiveSurface("btw");
							});
						}
					}}
				>
					<MessageCircleQuestion size={16} />
				</IconButton>
			</Tooltip>
			{terminalControl}
		</div>
	);
});
