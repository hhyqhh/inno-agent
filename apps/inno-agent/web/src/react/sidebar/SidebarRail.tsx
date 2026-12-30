import type { FocusEvent, RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
	CircleUserRound,
	Clock,
	Folder,
	Home,
	MessageSquareText,
	NotebookText,
	Puzzle,
	WandSparkles,
} from "lucide-react";
import { useAppStore, type AppPage } from "../../stores/app-store.js";
import { prefetchPage } from "../page-prefetch.js";
import { SegmentedControl, Tooltip } from "../ui/index.js";
import { SidebarUserMenu } from "./SidebarChrome.js";
import { SidebarUpdateButton } from "./SidebarUpdateButton.js";

export type SidebarView = "messages" | "files";

export interface SidebarRailProps {
	railRef: RefObject<HTMLElement | null>;
	page: AppPage;
	collapsed: boolean;
	isHomePage: boolean;
	hasWelcomeDraft?: boolean;
	railExpanded: boolean;
	visibleSidebarView: SidebarView;
	chatPreviewOpen: boolean;
	canPreviewChat: boolean;
	canPreviewNotebook: boolean;
	notebookPreviewOpen: boolean;
	returnHomeHint?: string;
	onHoldRailExpandedChange: (hold: boolean) => void;
	onSelectSidebarView: (view: SidebarView) => void;
	onPreviewSidebarView: (view: SidebarView) => void;
	onForceReturnHome: () => void;
	onOpenChatPreview: () => void;
	onOpenChatPreviewForFocus: (event: FocusEvent<HTMLElement>) => void;
	onOpenNotebookPreview: () => void;
	onOpenNotebookPreviewForFocus: (event: FocusEvent<HTMLElement>) => void;
	onSchedulePreviewPointerClose: () => void;
	onSchedulePreviewClose: () => void;
	onClosePreview: () => void;
	onExpandSidebar?: () => void;
	onNavigateTo: (destination: AppPage) => void;
}

/**
 * Persistent desktop icon rail on the left edge of the workbench.
 */
export function SidebarRail({
	railRef,
	page,
	collapsed,
	isHomePage,
	hasWelcomeDraft = false,
	railExpanded,
	visibleSidebarView,
	chatPreviewOpen,
	canPreviewChat,
	canPreviewNotebook,
	notebookPreviewOpen,
	returnHomeHint,
	onHoldRailExpandedChange,
	onSelectSidebarView,
	onPreviewSidebarView,
	onForceReturnHome,
	onOpenChatPreview,
	onOpenChatPreviewForFocus,
	onOpenNotebookPreview,
	onOpenNotebookPreviewForFocus,
	onSchedulePreviewPointerClose,
	onSchedulePreviewClose,
	onClosePreview,
	onExpandSidebar,
	onNavigateTo,
}: SidebarRailProps) {
	const { t } = useTranslation();
	const showWelcomeDraftDot = hasWelcomeDraft && !isHomePage;

	const expandFromCollapsed = () => {
		if (!collapsed) return;
		onClosePreview();
		if (onExpandSidebar) onExpandSidebar();
		else useAppStore.getState().setSidebarCollapsed(false);
	};

	return (
		<div
			className="inno-desktop-sidebar-rail"
			onPointerLeave={() => onHoldRailExpandedChange(false)}
		>
			<nav ref={railRef} className="inno-desktop-sidebar-rail-nav flex flex-col items-center gap-1.5" aria-label={t("nav.primary")}>
				<div
					className="inno-desktop-sidebar-segment flex [-webkit-app-region:no-drag]"
					data-rail-active={page === "chat" ? "true" : undefined}
					data-rail-preview={chatPreviewOpen ? "true" : undefined}
					data-has-welcome-draft={showWelcomeDraftDot ? "true" : undefined}
					onPointerEnter={onOpenChatPreview}
					onPointerLeave={(event) => {
						// Keep the chat/files segment expanded while the pointer moves
						// from the previewed segment to other icons within the rail,
						// so lower rail icons do not jump upward under the cursor.
						if (railExpanded && page !== "chat") {
							const nextTarget = event.relatedTarget;
							if (nextTarget instanceof Node && event.currentTarget.closest(".inno-desktop-sidebar-rail")?.contains(nextTarget)) {
								onHoldRailExpandedChange(true);
							}
						}
						onSchedulePreviewPointerClose();
					}}
					onFocusCapture={onOpenChatPreviewForFocus}
					onBlurCapture={onSchedulePreviewClose}
					onDoubleClick={expandFromCollapsed}
				>
					<SegmentedControl<SidebarView>
						variant="rail"
						orientation="vertical"
						collapsed={!railExpanded}
						value={visibleSidebarView}
						ariaLabel={t("nav.sidebarViews")}
						onValueChange={onSelectSidebarView}
						onValuePreview={canPreviewChat ? onPreviewSidebarView : undefined}
						tooltipSide="right"
						tooltipSideOffset={8}
						suppressTooltip={chatPreviewOpen}
						items={[
							{
								value: "messages",
								label: (
									<span className="inno-rail-icon-wrap relative inline-flex items-center justify-center">
										<MessageSquareText size={18} strokeWidth={1.85} />
										{showWelcomeDraftDot ? <span className="inno-rail-draft-dot pointer-events-none absolute -top-0.5 -right-[3px] h-[7px] w-[7px] rounded-full border-[1.5px] border-[var(--inno-sidebar-rail-bg,var(--inno-sidebar-bg))] bg-[var(--inno-session-draft)]" aria-hidden="true" /> : null}
									</span>
								),
								longPressLabel: <Home size={18} strokeWidth={1.85} />,
								showLongPressLabel: isHomePage,
								title: isHomePage ? t("nav.chat") : t("nav.chatLongPressHome"),
								longPressHintTitle: returnHomeHint,
								ariaLabel: showWelcomeDraftDot ? `${t("nav.chat")} · ${t("sidebar.statusDraft")}` : t("nav.chat"),
								onLongPress: isHomePage ? undefined : onForceReturnHome,
							},
							{ value: "files", label: <Folder size={18} strokeWidth={1.85} />, title: t("nav.files"), ariaLabel: t("nav.files") },
						]}
					/>
				</div>
				{([
					["notebook", t("nav.notebook"), <NotebookText size={17} strokeWidth={1.85} />],
					["skills", t("nav.skills"), <WandSparkles size={17} strokeWidth={1.85} />],
					["plugins", t("nav.plugins"), <Puzzle size={17} strokeWidth={1.85} />],
					["learner", t("nav.learner"), <CircleUserRound size={17} strokeWidth={1.85} />],
					["jobs", t("nav.jobs"), <Clock size={17} strokeWidth={1.85} />],
				] as const).map(([destination, label, icon]) => (
					<Tooltip
						key={destination}
						label={label}
						side="right"
						sideOffset={8}
						open={destination === "notebook" && (canPreviewNotebook || notebookPreviewOpen) ? false : undefined}
					>
						<button
							type="button"
							className="inno-desktop-sidebar-rail-button inline-flex h-9 w-9 flex-[0_0_36px] items-center justify-center p-0 border-0 rounded-full bg-transparent text-inno-text-muted leading-[0] [-webkit-app-region:no-drag] touch-manipulation cursor-pointer transition-[background-color,color] duration-[120ms] ease hover:bg-inno-surface-muted hover:text-inno-text aria-[current=page]:bg-inno-accent-soft aria-[current=page]:text-inno-accent aria-[current=page]:hover:bg-inno-accent-soft aria-[current=page]:hover:text-inno-accent"
							aria-label={label}
							aria-current={page === destination ? "page" : undefined}
							onPointerEnter={() => {
								prefetchPage(destination);
								if (destination === "notebook") onOpenNotebookPreview();
								else onSchedulePreviewPointerClose();
							}}
							onPointerLeave={destination === "notebook" ? onSchedulePreviewPointerClose : undefined}
							onFocus={(event) => {
								prefetchPage(destination);
								if (destination === "notebook") onOpenNotebookPreviewForFocus(event);
								else onSchedulePreviewClose();
							}}
							onBlur={destination === "notebook" ? onSchedulePreviewClose : undefined}
							onClick={() => onNavigateTo(destination)}
							onDoubleClick={destination === "notebook" ? expandFromCollapsed : undefined}
						>
							{icon}
						</button>
					</Tooltip>
				))}
			</nav>
			<div className="inno-desktop-sidebar-rail-account flex w-9 flex-col items-center gap-1.5 [-webkit-app-region:no-drag]">
				<SidebarUpdateButton compact />
				<SidebarUserMenu compact />
			</div>
		</div>
	);
}
