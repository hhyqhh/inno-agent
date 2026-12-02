import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/index.js";

const MENUS = ["file", "edit", "view", "window"] as const;
type DesktopMenuId = (typeof MENUS)[number];

/** Static titlebar badge matching the cold-start logo in electron/loading.html. */
function StartupBadgeLogo() {
	return (
		<span className="inno-windows-titlebar-logo" data-testid="app-logo" aria-hidden="true">
			<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className="inno-windows-titlebar-logo-svg">
				<defs>
					<linearGradient id="inno-tb-i-grad" x1="13" y1="47" x2="27" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#C7D7FF" />
						<stop offset="100%" stopColor="#FFFFFF" />
					</linearGradient>
					<linearGradient id="inno-tb-a-grad" x1="24" y1="47" x2="51" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#6B93FF" />
						<stop offset="52%" stopColor="#7B6CFF" />
						<stop offset="100%" stopColor="#C4B5FD" />
					</linearGradient>
					<linearGradient id="inno-tb-bridge-grad" x1="30" y1="39" x2="46" y2="35" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#85A6FF" />
						<stop offset="100%" stopColor="#B8A9FF" />
					</linearGradient>
					<linearGradient id="inno-tb-spark-grad" x1="45" y1="10" x2="56" y2="21" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#FFFFFF" />
						<stop offset="100%" stopColor="#BFD3FF" />
					</linearGradient>
				</defs>
				<path d="M13.1 46.9Q20.2 33.4 27.0 19.1" stroke="url(#inno-tb-i-grad)" strokeWidth="4.2" strokeLinecap="round" />
				<path d="M24.0 46.9Q31.2 33.4 37.9 19.1Q45.4 32.6 50.9 46.9" stroke="url(#inno-tb-a-grad)" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
				<path d="M30.7 38.9Q38.3 35.1 45.4 38.9" stroke="url(#inno-tb-bridge-grad)" strokeWidth="3.6" strokeLinecap="round" />
				<path d="M50.5 10.2L52.0 14.2L56.0 15.7L52.0 17.2L50.5 21.2L49.0 17.2L45.0 15.7L49.0 14.2L50.5 10.2Z" fill="url(#inno-tb-spark-grad)" />
			</svg>
		</span>
	);
}

export function WindowsTitleBar({ onNewChat }: { onNewChat: () => void }) {
	const { t } = useTranslation();
	const menuRefs = useRef<Array<HTMLButtonElement | null>>([]);

	const openNativeMenu = (id: DesktopMenuId, trigger: HTMLButtonElement | null) => {
		const rect = trigger?.getBoundingClientRect();
		const x = rect ? Math.round(rect.left) : 0;
		const y = rect ? Math.round(rect.bottom) : 36;
		window.innoDesktop?.openDesktopMenu?.(id, x, y);
	};

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing) return;
			if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "n") {
				event.preventDefault();
				onNewChat();
				return;
			}
			if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const index = ["f", "e", "v", "w"].indexOf(event.key.toLowerCase());
			if (index < 0) return;
			event.preventDefault();
			const trigger = menuRefs.current[index];
			openNativeMenu(MENUS[index], trigger);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [onNewChat]);

	return (
		<div className="inno-windows-titlebar">
			<StartupBadgeLogo />
			<nav className="inno-windows-titlebar-menus" aria-label={t("desktop.menu.navigation")}>
				{MENUS.map((id, index) => (
					<Button
						key={id}
						ref={(node) => { menuRefs.current[index] = node; }}
						variant="ghost"
						size="sm"
						className="inno-windows-titlebar-menu"
						aria-haspopup="menu"
						onMouseDown={(event) => {
							// Keep focus in the active input/editor so native Edit menu roles act on it.
							event.preventDefault();
						}}
						onClick={(event) => {
							openNativeMenu(id, event.currentTarget);
						}}
						onKeyDown={(event) => {
							if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
							event.preventDefault();
							const offset = event.key === "ArrowRight" ? 1 : -1;
							menuRefs.current[(index + offset + MENUS.length) % MENUS.length]?.focus();
						}}
					>
						{t(`desktop.menu.${id}`)}
					</Button>
				))}
			</nav>
		</div>
	);
}
