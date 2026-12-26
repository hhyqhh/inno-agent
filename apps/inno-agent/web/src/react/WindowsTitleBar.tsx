import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../platform/desktop-bridge.js";
import { BrandLogo, Button } from "./ui/index.js";

const MENUS = ["file", "edit", "view", "window"] as const;
type DesktopMenuId = (typeof MENUS)[number];

export function WindowsTitleBar({ onNewChat }: { onNewChat: () => void }) {
	const { t } = useTranslation();
	const menuRefs = useRef<Array<HTMLButtonElement | null>>([]);

	const openNativeMenu = (id: DesktopMenuId, trigger: HTMLButtonElement | null) => {
		const rect = trigger?.getBoundingClientRect();
		const x = rect ? Math.round(rect.left) : 0;
		const y = rect ? Math.round(rect.bottom) : 36;
		getDesktopBridge()?.openDesktopMenu?.(id, x, y);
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
			<BrandLogo />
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
