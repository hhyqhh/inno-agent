import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isMacDesktop } from "../../platform/desktop-bridge.js";
import { Settings2, FlaskConical, Cpu, Brain, Plug, Radio, Blocks, Info, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore, type SettingsTab } from "../../stores/app-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { GeneralSettings } from "./GeneralSettings.js";
import { ModelsSettings } from "./ModelsSettings.js";
import { MemorySettings } from "./MemorySettings.js";
import { IntegrationsSettings } from "./IntegrationsSettings.js";
import { ChannelsSettings } from "./ChannelsSettings.js";
import { McpSettings } from "./McpSettings.js";
import { AboutSettings } from "./AboutSettings.js";
import { LabSettings } from "./LabSettings.js";
import { ModelDraftContext, useModelExit } from "./model-navigation.js";
import { SettingsHeaderHost } from "./primitives.js";
import { BrandMark, useViewMotion, hasOpenModalDialog, IconButton, SettingsContentSkeleton, Tooltip } from "../ui/index.js";

interface NavTabItem {
	id: SettingsTab;
	icon: ReactNode;
}

interface NavGroup {
	id: "basic" | "intelligence" | "extensions" | "system";
	items: NavTabItem[];
}

const NAV_GROUPS: NavGroup[] = [
	{
		id: "basic",
		items: [
			{ id: "general", icon: <Settings2 size={16} /> },
		],
	},
	{
		id: "intelligence",
		items: [
			{ id: "models", icon: <Cpu size={16} /> },
			{ id: "memory", icon: <Brain size={16} /> },
			{ id: "lab", icon: <FlaskConical size={16} /> },
		],
	},
	{
		id: "extensions",
		items: [
			{ id: "integrations", icon: <Plug size={16} /> },
			{ id: "mcp", icon: <Blocks size={16} /> },
			{ id: "channels", icon: <Radio size={16} /> },
		],
	},
	{
		id: "system",
		items: [
			{ id: "about", icon: <Info size={16} /> },
		],
	},
];

export function SettingsOverlay() {
	const { t } = useTranslation();
	const { settingsOpen, activeSettingsTab } = useAppStore(
		useShallow((s) => ({
			settingsOpen: s.settingsOpen,
			activeSettingsTab: s.activeSettingsTab,
		})),
	);
	const { settings, isLoading } = useSettingsStore(
		useShallow((s) => ({
			settings: s.settings,
			isLoading: s.isLoading,
		})),
	);

	const contentRef = useViewMotion(activeSettingsTab, "tab");
	const dialogRef = useRef<HTMLDivElement>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const backdropPointerDownRef = useRef(false);
	const [isScrolled, setIsScrolled] = useState(false);
	const modelDrafts = useRef(new Map<symbol, "dirty" | "saving">());
	const exit = useModelExit();
	const leavePage = (next: () => void) => {
		const drafts = modelDrafts.current;
		exit(next, drafts.size > 0, Array.from(drafts.values()).includes("saving"));
	};
	const close = () => leavePage(useAppStore.getState().closeSettings);
	const closeFromShortcut = useEffectEvent(close);
	const [headerHost, setHeaderHost] = useState<HTMLDivElement | null>(null);
	const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null);

	// Revalidate settings each time the overlay opens.
	useEffect(() => {
		if (settingsOpen) void useSettingsStore.getState().load();
	}, [settingsOpen]);

	// Reset scroll position and sticky header state when switching tabs or reopening.
	useEffect(() => {
		if (!settingsOpen) return;
		if (scrollRef.current) scrollRef.current.scrollTop = 0;
		setIsScrolled(false);
	}, [settingsOpen, activeSettingsTab]);

	// ESC closes the overlay only when no nested modal dialog (such as
	// AddProviderWizard or PromptHost) is currently open above it.
	useEffect(() => {
		if (!settingsOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.repeat) return;
			if (hasOpenModalDialog(dialogRef.current)) return;
			e.preventDefault();
			closeFromShortcut();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [settingsOpen]);

	if (!settingsOpen) return null;

	// macOS Electron keeps native traffic lights in the top-left window chrome;
	// reserve top clearance on desktop so the floating modal never covers them,
	// and reserve a drag titlebar strip if a tiny phone viewport (<=440px) goes full-screen.
	const hasMacWindowControls = Boolean(
		isMacDesktop(),
	);

	return (
		<div
			className={`inno-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-[clamp(10px,2.5vw,16px)] backdrop-blur-[4px] max-[440px]:p-0 ${
				hasMacWindowControls ? "min-[441px]:pt-[var(--inno-window-chrome-height)]" : ""
			}`}
			onPointerDown={(event) => {
				backdropPointerDownRef.current = event.target === event.currentTarget;
			}}
			onClick={(event) => {
				// Require pointerdown on the backdrop too so dragging text selection out of an input never dismisses Settings.
				const startedOnBackdrop = backdropPointerDownRef.current;
				backdropPointerDownRef.current = false;
				if (event.target === event.currentTarget && startedOnBackdrop) {
					close();
				}
			}}
		>
			{/* Responsive floating modal with a grouped left nav.
				Narrow desktop windows (>=441px, including Electron's 480px minimum)
				stay a floating rounded two-column modal with a fluid vertical sidebar.
				Only tiny phone viewports (<=440px) switch to a full-screen horizontal tab strip. */}
			<div
				ref={dialogRef}
				data-inno-dialog="true"
				role="dialog"
				aria-modal="true"
				aria-label={t("settings.title")}
				className="inno-settings-dialog relative flex h-[min(728px,100%)] w-[min(1024px,100%)] overflow-hidden rounded-2xl border border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] shadow-[var(--inno-shadow-panel)] [contain:layout_paint] transform-gpu max-[440px]:h-[var(--inno-viewport-height,100dvh)] max-[440px]:w-full max-[440px]:flex-col max-[440px]:rounded-none max-[440px]:border-0"
			>
				{hasMacWindowControls ? (
					<div
						aria-hidden="true"
						className="hidden h-[var(--inno-window-chrome-height)] shrink-0 bg-[var(--inno-settings-bg)] max-[440px]:block"
						style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
					/>
				) : null}

				{/* Phone-only floating close button (wrapped so unlayered .inno-ui-icon-button display:inline-flex cannot override hidden on desktop) */}
				<div className="hidden max-[440px]:block">
					<IconButton
						size="xs"
						shape="pill"
						onClick={close}
						aria-label={t("common.close")}
						title={t("common.close")}
						className={`absolute right-2.5 z-[5] h-8 w-8 bg-[var(--inno-settings-bg)] ${
							hasMacWindowControls
								? "top-[calc(var(--inno-window-chrome-height)+10px)]"
								: "top-[calc(10px+env(safe-area-inset-top,0px))]"
						}`}
					>
						<X size={16} />
					</IconButton>
				</div>

				{/* Left nav — pure-surface grouped vertical sidebar on desktop & narrow windows, horizontal strip only on tiny phones */}
				<aside
					aria-label={t("settings.title")}
					className={`inno-stable-scroll flex w-[clamp(152px,30vw,220px)] shrink-0 flex-col overflow-y-auto border-r border-inno-settings-divider bg-inno-settings-card max-[440px]:border-r-0 px-[clamp(8px,1.8vw,14px)] py-5 max-[440px]:w-full max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1 max-[440px]:overflow-x-auto max-[440px]:overflow-y-hidden max-[440px]:border-b max-[440px]:border-[var(--inno-settings-divider)] max-[440px]:px-3 max-[440px]:pb-2 max-[440px]:pr-14 max-[440px]:[scrollbar-width:none] max-[440px]:[&::-webkit-scrollbar]:hidden ${
						hasMacWindowControls
							? "max-[440px]:pt-2"
							: "max-[440px]:pt-[calc(8px+env(safe-area-inset-top,0px))]"
					}`}
				>
					<div className="flex items-center gap-2 px-2.5 pb-6 text-lg font-semibold text-[var(--inno-text)] max-[440px]:hidden">
						<BrandMark className="h-5 w-6" />
						{t("settings.title")}
					</div>

					<nav className="flex flex-col max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1">
						{NAV_GROUPS.map((group, groupIndex) => (
							<div
								key={group.id}
								className="flex flex-col gap-0.5 max-[440px]:flex-row max-[440px]:items-center max-[440px]:gap-1"
							>
								{groupIndex > 0 ? (
									<div
										aria-hidden="true"
										className="h-5 max-[440px]:hidden"
									/>
								) : null}
								<div className="px-3 pb-1.5 text-xs font-medium text-[var(--inno-text-subtle)] max-[440px]:hidden">
									{t(`settings.navGroups.${group.id}`)}
								</div>
								{group.items.map(({ id, icon }) => {
									const active = activeSettingsTab === id;
									return (
										<Tooltip key={id} label={t(`settings.tabs.${id}`)} side="right">
											<button
												type="button"
												onClick={() => { if (!active) leavePage(() => useAppStore.getState().setSettingsTab(id)); }}
												aria-label={t(`settings.tabs.${id}`)}
												aria-current={active ? "page" : undefined}
												className={`flex shrink-0 items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2.5 text-sm transition-colors ${
													active
														? "bg-[var(--inno-settings-control-bg)] font-semibold text-inno-accent shadow-[var(--inno-settings-control-shadow)]"
														: "text-[var(--inno-text-muted)] hover:bg-inno-settings-card-hover hover:text-[var(--inno-text)]"
												}`}
											>
												<span className={active ? "text-inno-accent" : "text-[var(--inno-text-subtle)]"}>{icon}</span>
												<span className="truncate">{t(`settings.tabs.${id}`)}</span>
												{id === "lab" ? (
													<span className="ml-auto max-[440px]:hidden">
														<span className="inno-smart-beta ml-0.5 inline-flex select-none items-center rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_9%,transparent)] px-[7px] py-0.5 align-[0.14em] text-inno-2xs font-semibold leading-none tracking-[0.04em] text-inno-accent uppercase -translate-y-[1.5px]">Beta</span>
													</span>
												) : null}
											</button>
										</Tooltip>
									);
								})}
							</div>
						))}
					</nav>
				</aside>

				{/* Right pane: sticky header bar (reveals compact title + hairline on scroll) + scrollable content */}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--inno-settings-bg)]">
					<header
						data-scrolled={isScrolled ? "true" : "false"}
						className="inno-settings-sticky-bar relative flex h-11 shrink-0 overflow-hidden [scrollbar-gutter:stable_both-edges] has-[[data-subnav]:not(:empty)]:h-14 max-[440px]:has-[[data-subnav]:not(:empty)]:flex items-center border-b border-transparent bg-inno-settings-bg px-[clamp(14px,3.5vw,36px)] transition-[border-color] duration-[var(--inno-dur-ui)] ease-inno-out data-[scrolled=true]:border-b-inno-settings-divider motion-reduce:transition-none max-[440px]:hidden"
					>
						<div className="mx-auto flex w-full max-w-[728px] items-center pr-8 max-[440px]:pr-0">
							<div ref={setHeaderHost} data-subnav="" className="peer min-w-0 flex-1 empty:hidden" />
							<span
								aria-hidden={!isScrolled}
								className={`inno-settings-sticky-title peer-[:not(:empty)]:hidden truncate text-sm font-semibold text-[var(--inno-text)] transition-[opacity,transform,translate] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none ${
									isScrolled
										? "translate-y-0 opacity-100"
										: "pointer-events-none translate-y-1 opacity-0"
								}`}
							>
								{t(`settings.tabs.${activeSettingsTab}`)}
							</span>
						</div>
						<IconButton
							size="xs"
							shape="pill"
							onClick={close}
							aria-label={t("common.close")}
							title={t("common.close")}
							className="absolute right-4 top-1/2 max-[440px]:hidden! -translate-y-1/2 text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
						>
							<X size={16} />
						</IconButton>
					</header>

					<div
						ref={scrollRef}
						onScroll={(event) => setIsScrolled(event.currentTarget.scrollTop > 32)}
						className="inno-centered-scroll inno-scroll-corner-fade min-w-0 flex-1 overflow-y-auto [overflow-anchor:none] px-[clamp(14px,3.5vw,36px)] pb-8 pt-2 max-[440px]:px-4 max-[440px]:pt-5 max-[440px]:pb-[calc(32px+env(safe-area-inset-bottom,0px))]"
					>
						<div ref={contentRef} className="mx-auto w-full max-w-[728px]">
							{!settings && isLoading ? (
								<SettingsContentSkeleton />
							) : (
								<>
									{activeSettingsTab === "general" && <GeneralSettings />}
									{activeSettingsTab === "lab" && <LabSettings />}
									{activeSettingsTab === "models" && settings && (
										<SettingsHeaderHost.Provider value={headerHost}>
											<ModelDraftContext.Provider value={modelDrafts.current}>
												<ModelsSettings settings={settings} footerHost={footerHost} />
											</ModelDraftContext.Provider>
										</SettingsHeaderHost.Provider>
									)}
									{activeSettingsTab === "memory" && settings && <MemorySettings settings={settings} />}
									{activeSettingsTab === "integrations" && settings && <IntegrationsSettings settings={settings} footerHost={footerHost} />}
									{activeSettingsTab === "channels" && settings && <ChannelsSettings settings={settings} />}
									{activeSettingsTab === "mcp" && settings && <McpSettings settings={settings} footerHost={footerHost} />}
									{activeSettingsTab === "about" && <AboutSettings />}
								</>
							)}
						</div>
					</div>
					<div ref={setFooterHost} className="shrink-0" />
				</div>
			</div>
		</div>
	);
}
