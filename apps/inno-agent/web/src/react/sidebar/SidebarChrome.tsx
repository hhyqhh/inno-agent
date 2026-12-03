import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Languages, Monitor, Moon, Settings as SettingsIcon, Sun } from "lucide-react";
import { setLocale } from "../../i18n/index.js";
import { appStore } from "../../stores/app-store.js";
import { themeStore } from "../../stores/theme-store.js";
import { useStoreSnapshot } from "../hooks.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui/index.js";

export function NavItem({
	icon,
	label,
	active,
	onClick,
}: {
	icon: ReactNode;
	label: string;
	active: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className="inno-sidebar-nav-button"
			aria-current={active ? "page" : undefined}
			onClick={onClick}
		>
			<span className="shrink-0 text-[var(--inno-text-muted)]">{icon}</span>
			<span className="min-w-0 truncate text-sm">{label}</span>
		</Button>
	);
}

export function SidebarUserMenu({ compact = false }: { compact?: boolean }) {
	const { t, i18n } = useTranslation();
	const [open, setOpen] = useState(false);
	const theme = useStoreSnapshot(themeStore, () => themeStore.preference);

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={`inno-sidebar-user-trigger${compact ? " inno-sidebar-user-trigger--compact" : ""}${open ? " is-open" : ""}`}
					aria-label={compact ? t("nav.settings") : undefined}
				>
					<span className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[10px] font-semibold text-[var(--inno-text)]">IA</span>
					{!compact ? <>
						<span className="min-w-0 flex-1 truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">Inno Agent</span>
						<SettingsIcon size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
					</> : null}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side={compact ? "right" : "top"} align={compact ? "end" : "start"} sideOffset={6} aria-label={t("nav.settings")} className="inno-sidebar-user-menu">
				<DropdownMenuLabel>{t("nav.theme")}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={theme} onValueChange={(value) => void themeStore.save(value as "light" | "dark" | "system")}>
					{(["light", "dark", "system"] as const).map((id) => (
						<DropdownMenuOptionItem
							key={id}
							value={id}
							icon={id === "system" ? <Monitor size={14} /> : id === "light" ? <Sun size={14} /> : <Moon size={14} />}
							label={t(`settings.themeOptions.${id}`)}
							className="inno-sidebar-user-menu-option"
							onSelect={(event) => event.preventDefault()}
						/>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuLabel>{t("nav.language")}</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={i18n.language} onValueChange={(value) => setLocale(value as "zh-CN" | "en")}>
					{(["zh-CN", "en"] as const).map((lng) => (
						<DropdownMenuOptionItem
							key={lng}
							value={lng}
							icon={<Languages size={14} />}
							label={t(`settings.languageOptions.${lng}`)}
							className="inno-sidebar-user-menu-option"
							onSelect={(event) => event.preventDefault()}
						/>
					))}
				</DropdownMenuRadioGroup>
				<DropdownMenuSeparator />
				<DropdownMenuActionItem
					icon={<SettingsIcon size={14} />}
					label={t("nav.settings")}
					className="inno-sidebar-user-menu-option"
					onSelect={() => appStore.openSettings("general")}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
