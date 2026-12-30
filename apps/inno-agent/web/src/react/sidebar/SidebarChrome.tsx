import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	RefreshCw,
	SlidersHorizontal,
	Globe,
	Info,
	Maximize2,
	Monitor,
	Moon,
	Palette,
	Settings as SettingsIcon,
	Sun,
} from "lucide-react";
import { setLocale } from "../../i18n/index.js";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../stores/app-store.js";
import { DESKTOP_SIDEBAR_RAIL_WIDTH } from "../../stores/app-layout.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useThemeStore } from "../../stores/theme-store.js";
import { useUpdateStore } from "../../stores/update-store.js";
import type { UiScale } from "../../types/settings.js";
import packageJson from "../../../package.json";
import {
	BrandLogo,
	BrandMark,
	Button,
	cn,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubItem,
	DropdownMenuTrigger,
	ResizeHandle,
	Tooltip,
	morphNotice,
	upsertNotice,
} from "../ui/index.js";

/** Formats the clamped `--sidebar-content-w` CSS length for a sidebar width. */
export function formatSidebarContentWidth(width: number): string {
	return `min(${width}px, calc(100vw - ${DESKTOP_SIDEBAR_RAIL_WIDTH + 8}px))`;
}

/** Applies `--sidebar-content-w` imperatively to an `.app-layout` container. */
export function applySidebarContentWidth(layoutEl: HTMLElement | null | undefined, width: number): void {
	layoutEl?.style.setProperty("--sidebar-content-w", formatSidebarContentWidth(width));
}

/** Subscribes `.app-layout` `--sidebar-content-w` directly to `appStore.sidebarWidth`. */
export function subscribeSidebarContentWidth(getLayoutEl: () => HTMLElement | null): () => void {
	let prevWidth = useAppStore.getState().sidebarWidth;
	return useAppStore.subscribe((state) => {
		if (state.sidebarWidth === prevWidth) return;
		prevWidth = state.sidebarWidth;
		applySidebarContentWidth(getLayoutEl(), prevWidth);
	});
}

/**
 * ResizeHandle synced imperatively to `appStore.sidebarWidth` so dragging or
 * committing a sidebar width only updates this leaf control without triggering
 * React re-renders in App, SessionSidebar, or Notebook.
 */
export function SidebarWidthResizeHandle(
	props: Omit<ComponentProps<typeof ResizeHandle>, "value">,
) {
	const [sidebarWidth, setSidebarWidth] = useState(() => useAppStore.getState().sidebarWidth);
	useEffect(() => {
		setSidebarWidth(useAppStore.getState().sidebarWidth);
		return useAppStore.subscribe((state) => {
			setSidebarWidth((prev) => (prev === state.sidebarWidth ? prev : state.sidebarWidth));
		});
	}, []);
	return <ResizeHandle {...props} value={sidebarWidth} />;
}

export function NavItem({
	icon,
	label,
	active,
	className,
	trailing,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	active: boolean;
	className?: string;
	trailing?: ReactNode;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className={cn(
				"inno-sidebar-nav-button w-full min-h-8 justify-start gap-2 rounded-lg px-2 py-1.5 text-left text-inno-caption font-normal leading-[18px] text-[var(--inno-sidebar-title-rest)]",
				"[html[data-ui-scale=compact]_&]:min-h-7 [html[data-ui-scale=compact]_&]:py-1 [html[data-ui-scale=compact]_&]:leading-[16px]",
				"enabled:hover:bg-inno-surface-muted enabled:hover:text-[var(--inno-sidebar-title-active)] enabled:hover:[&>span:first-child]:text-current",
				"aria-[current=page]:bg-inno-sidebar-active aria-[current=page]:text-[var(--inno-sidebar-title-active)] aria-[current=page]:[&>span:first-child]:text-current",
				"aria-[current=page]:enabled:hover:bg-inno-sidebar-active aria-[current=page]:enabled:hover:text-[var(--inno-sidebar-title-active)]",
				className,
			)}
			aria-current={active ? "page" : undefined}
			onClick={onClick}
		>
			<span className="shrink-0 text-[var(--inno-text-muted)]">{icon}</span>
			<span className="min-w-0 truncate">{label}</span>
			{trailing}
		</Button>
	);
}

// Keep this compact desktop menu local to the sidebar, including its portaled submenus.
const userMenuSurface = [
	"rounded-2xl border-[color-mix(in_srgb,var(--inno-text)_8%,transparent)] bg-inno-bg/95 p-1.5 shadow-inno-soft backdrop-blur-xl",
	"max-w-[var(--radix-dropdown-menu-content-available-width,calc(100vw-16px))]",
].join(" ");
const userMenuRow = [
	"inno-sidebar-user-menu-option min-h-[30px] gap-2 rounded-lg px-2.5 py-1 text-inno-caption font-medium leading-snug",
	"duration-[var(--inno-dur-fast)] [@media(pointer:coarse)]:min-h-9",
	"[&_.inno-ui-menu-item-icon]:text-inno-text-muted [&_.inno-ui-menu-choice-icon]:text-inno-text-muted",
	"[&_.inno-ui-menu-subtrigger-value]:font-normal [&_.inno-ui-menu-subtrigger-icon]:size-3.5",
	"[&_svg]:stroke-[1.65]",
	"[&[data-highlighted]:not([data-disabled])]:bg-inno-settings-card-hover data-[state=open]:bg-inno-settings-card-hover",
].join(" ");
const userMenuRule = "mx-2 my-1 bg-[color-mix(in_srgb,var(--inno-text)_8%,transparent)]";

export function SidebarUserMenu({ compact = false }: { compact?: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
	const theme = useThemeStore((s) => s.preference);
	const uiState = useSettingsStore(
		useShallow((s) => ({
			uiScale: s.settings?.ui?.uiScale ?? "comfortable",
			isSavingUiScale: s.isSavingUiScale,
			skipUpdateCheck: s.settings?.ui?.skipUpdateCheck === true,
		})),
	);

	const currentLanguage = i18n.language === "en" ? "en" : "zh-CN";

	const preferenceSections = [
		{
			id: "language" as const,
			icon: <Globe size={15} />,
			label: t("nav.language"),
			value: t(`settings.languageOptions.${currentLanguage}`),
			radioValue: currentLanguage,
			onValueChange: (value: string) => setLocale(value as "zh-CN" | "en"),
			options: (["zh-CN", "en"] as const).map((lng) => ({
				value: lng,
				label: t(`settings.languageOptions.${lng}`),
				icon: undefined as ReactNode,
				disabled: false,
			})),
		},
		{
			id: "theme" as const,
			icon: <Palette size={15} />,
			label: t("nav.theme"),
			value: t(`settings.themeOptions.${theme}`),
			radioValue: theme,
			onValueChange: (value: string) => void useThemeStore.getState().save(value as "light" | "dark" | "system"),
			options: (["light", "dark", "system"] as const).map((id) => ({
				value: id,
				label: t(`settings.themeOptions.${id}`),
				icon: id === "system" ? <Monitor size={14} /> : id === "light" ? <Sun size={14} /> : <Moon size={14} />,
				disabled: false,
			})),
		},
		{
			id: "scale" as const,
			icon: <Maximize2 size={15} />,
			label: t("settings.uiScale.title"),
			value: t(`settings.uiScale.options.${uiState.uiScale}`),
			radioValue: uiState.uiScale,
			onValueChange: (value: string) => {
				if (value !== "comfortable" && value !== "compact") return;
				void useSettingsStore.getState().saveUiScale(value as UiScale).catch(() => undefined);
			},
			options: (["comfortable", "compact"] as const).map((scale) => ({
				value: scale,
				label: t(`settings.uiScale.options.${scale}`),
				icon: undefined as ReactNode,
				disabled: uiState.isSavingUiScale,
			})),
		},
	];

	async function handleCheckUpdates() {
		if (isCheckingUpdate) return;
		if (uiState.skipUpdateCheck) {
			upsertNotice("app-update-check", {
				scope: "window",
				tone: "neutral",
				title: t("settings.update.skippedDesc", "已开启开发者模式，当前跳过所有更新检查"),
				duration: 3000,
			});
			return;
		}
		setIsCheckingUpdate(true);
		upsertNotice("app-update-check", {
			scope: "window",
			tone: "neutral",
			title: t("settings.update.checkingDesc", "正在从 GitHub Releases 检查最新版本…"),
			duration: 0,
		});
		try {
			const next = await useUpdateStore.getState().checkForUpdates({ silent: false });
			if (!next) {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "success",
					title: t("settings.update.upToDateDesc", "当前已是最新版本 (v{{version}})", {
						version: packageJson.version,
					}),
					duration: 3000,
				});
				return;
			}
			if (next.status === "available") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "accent",
					title: t("settings.update.availableDesc", "发现新版本 v{{version}}，可下载更新", {
						version: next.latestVersion ?? "",
					}),
					duration: 4500,
				});
				useAppStore.getState().openSettings("about");
				return;
			}
			if (next.status === "downloaded") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "success",
					title: t("settings.update.downloadedDesc", "新版本 v{{version}} 已下载完成，重启应用即可安装", {
						version: next.latestVersion ?? "",
					}),
					duration: 4500,
				});
				useAppStore.getState().openSettings("about");
				return;
			}
			if (next.status === "skipped") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "neutral",
					title: t("settings.update.skippedDesc", "已开启开发者模式，当前跳过所有更新检查"),
					duration: 3000,
				});
				return;
			}
			if (next.status === "error") {
				morphNotice("app-update-check", {
					scope: "window",
					tone: "danger",
					title: t("settings.update.errorDesc", "检查失败：{{error}}", {
						error: next.error ?? "Network error",
					}),
					duration: 4500,
				});
				return;
			}
			morphNotice("app-update-check", {
				scope: "window",
				tone: "success",
				title: t("settings.update.upToDateDesc", "当前已是最新版本 (v{{version}})", {
					version: next.currentVersion || packageJson.version,
				}),
				duration: 3000,
			});
		} catch (err) {
			morphNotice("app-update-check", {
				scope: "window",
				tone: "danger",
				title: t("settings.update.errorDesc", "检查失败：{{error}}", {
					error: err instanceof Error ? err.message : t("settings.update.checkFailed", "检查更新失败"),
				}),
				duration: 4500,
			});
		} finally {
			setIsCheckingUpdate(false);
		}
	}

	const triggerButton = (
		<Button
			variant="ghost"
			size="sm"
			className={cn(
				"inno-sidebar-user-trigger w-full justify-start rounded-xl px-2.5 py-2 text-left text-inno-text enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text [&.is-open]:bg-inno-surface-muted [&.is-open]:text-inno-text",
				compact && "inno-sidebar-user-trigger--compact h-9 w-9 min-h-9 justify-center rounded-full p-0 text-inno-text-muted",
				open && "is-open",
			)}
			aria-label={compact ? t("nav.settings") : undefined}
		>
			{compact ? (
				<SettingsIcon size={17} strokeWidth={1.85} aria-hidden="true" />
			) : (
				<>
					<BrandLogo className="h-7 w-7 rounded-lg" />
					<span className="min-w-0 flex-1 truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">Inno Agent</span>
					<SettingsIcon size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
				</>
			)}
		</Button>
	);

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			{compact ? (
				<Tooltip label={t("nav.settings")} side="right" sideOffset={8} open={open ? false : undefined}>
					<DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
				</Tooltip>
			) : (
				<DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>
			)}
			<DropdownMenuContent
				side={compact ? "right" : "top"}
				align={compact ? "end" : "start"}
				sideOffset={6}
				aria-label={t("nav.settings")}
				className={cn(userMenuSurface, "inno-sidebar-user-menu w-[236px] max-[580px]:w-[184px]")}
			>
				<div className="inno-sidebar-user-menu-header flex items-center gap-2 px-2.5 py-1.5">
					<span className="inno-sidebar-user-menu-avatar -mx-1 flex size-6 shrink-0 items-center justify-center" aria-hidden="true">
						<BrandMark className="h-[19px] w-[22px]" />
					</span>
					<div className="inno-sidebar-user-menu-meta flex min-w-0 flex-col gap-px">
						<span className="inno-sidebar-user-menu-name truncate text-inno-caption font-medium leading-tight text-inno-text">Inno Agent</span>
						<span className="inno-sidebar-user-menu-version text-xs leading-tight tabular-nums text-inno-text-subtle">v{packageJson.version}</span>
					</div>
				</div>
				<DropdownMenuSeparator className={userMenuRule} />
				<DropdownMenuSub>
					<DropdownMenuSubItem
						icon={<SlidersHorizontal size={15} />}
						label={t("nav.preferences")}
						className={userMenuRow}
					/>
					<DropdownMenuSubContent
						className={cn(userMenuSurface, "inno-sidebar-user-submenu w-[218px] max-[580px]:w-[186px]")}
						style={{ zIndex: 101 }}
						sideOffset={10}
						alignOffset={-7}
					>
						{preferenceSections.map((section) => (
							<DropdownMenuSub key={section.id}>
								<DropdownMenuSubItem
									icon={section.icon}
									label={section.label}
									value={section.value}
									className={userMenuRow}
								/>
								<DropdownMenuSubContent
									className={cn(userMenuSurface, "inno-sidebar-user-sub-options min-w-[148px] max-[580px]:min-w-[130px]")}
									style={{ zIndex: 102 }}
									sideOffset={10}
									alignOffset={-7}
								>
									<DropdownMenuRadioGroup value={section.radioValue} onValueChange={section.onValueChange}>
										{section.options.map((opt) => (
											<DropdownMenuOptionItem
												key={opt.value}
												value={opt.value}
												icon={opt.icon}
												disabled={opt.disabled}
												label={opt.label}
												className={userMenuRow}
												onSelect={(event) => event.preventDefault()}
											/>
										))}
									</DropdownMenuRadioGroup>
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						))}
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				<DropdownMenuActionItem
					icon={<SettingsIcon size={15} />}
					label={t("nav.settings")}
					className={userMenuRow}
					onSelect={() => useAppStore.getState().openSettings("general")}
				/>
				<DropdownMenuSeparator className={userMenuRule} />
				<DropdownMenuActionItem
					icon={<RefreshCw size={14} className={isCheckingUpdate ? "animate-spin motion-reduce:animate-none" : undefined} />}
					label={t("nav.checkUpdates")}
					disabled={isCheckingUpdate}
					className={userMenuRow}
					onSelect={() => void handleCheckUpdates()}
				/>
				<DropdownMenuActionItem
					icon={<Info size={15} />}
					label={t("nav.about")}
					className={userMenuRow}
					onSelect={() => useAppStore.getState().openSettings("about")}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
