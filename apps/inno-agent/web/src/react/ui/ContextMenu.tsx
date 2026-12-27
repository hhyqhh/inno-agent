import { Fragment, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { DropdownMenu, DropdownMenuActionItem, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "./Menu.js";

export interface ContextMenuItem {
	label: ReactNode;
	icon?: ReactNode;
	onSelect: () => void;
	danger?: boolean;
	separatorBefore?: boolean;
}

interface ContextMenuProps {
	x: number;
	y: number;
	items: ContextMenuItem[];
	/** Optional toggle trigger so clicking it dismisses cleanly instead of closing on pointerdown and reopening on click. */
	triggerRef?: RefObject<HTMLElement | null>;
	onClose: () => void;
}

/** Fixed-coordinate context actions using the shared menu behavior and styling. */
export function ContextMenu({ x, y, items, triggerRef, onClose }: ContextMenuProps) {
	// Portal the fixed-position trigger anchor to document.body: callers pass
	// viewport coordinates (clientX/clientY), while ancestors such as
	// .inno-desktop-sidebar-panel use `contain: layout` / `transform` and would
	// otherwise capture `position: fixed` and offset the menu from the cursor.
	const menu = (
		<DropdownMenu open onOpenChange={(open) => { if (!open) onClose(); }}>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					aria-hidden="true"
					tabIndex={-1}
					className="inno-context-menu-anchor pointer-events-none fixed h-px w-px border-0 p-0 opacity-0"
					style={{ left: x, top: y }}
				/>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="start"
				side="bottom"
				sideOffset={0}
				collisionPadding={8}
				className="inno-smart-menu min-w-[180px]"
				onCloseAutoFocus={(event) => event.preventDefault()}
				onInteractOutside={(event) => {
					if (triggerRef?.current && event.target instanceof Node && triggerRef.current.contains(event.target)) {
						event.preventDefault();
					}
				}}
			>
				{items.map((item, index) => (
					<Fragment key={index}>
						{item.separatorBefore && index > 0 ? <DropdownMenuSeparator /> : null}
						<DropdownMenuActionItem
							icon={item.icon}
							label={item.label}
							variant={item.danger ? "danger" : "default"}
							className="inno-smart-menu-item min-h-8 px-2.5 py-1.5 text-xs"
							onSelect={item.onSelect}
						/>
					</Fragment>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
	return typeof document !== "undefined" ? createPortal(menu, document.body) : menu;
}
