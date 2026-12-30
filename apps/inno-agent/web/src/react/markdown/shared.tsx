import { isMacDesktop } from "../../platform/desktop-bridge.js";
import {
	Check,
	Copy,
	Download,
	ExternalLink,
	Loader2,
	Maximize2,
	RotateCcw,
	X,
	ZoomIn,
	ZoomOut,
	type LucideIcon,
} from "lucide-react";
import { createPortal } from "react-dom";
import {
	type ComponentProps,
	forwardRef,
	type ReactElement,
	type ReactNode,
	type SVGProps,
	useEffect,
	useRef,
} from "react";
import { cn, DropdownMenu, DropdownMenuActionItem, DropdownMenuContent, DropdownMenuTrigger, Tooltip } from "../ui/index.js";
import type { ControlsConfig, IconMap } from "streamdown";

type ToolbarButtonProps = Omit<ComponentProps<"button">, "children" | "onClick" | "type" | "aria-label" | "title" | "aria-pressed" | "aria-haspopup" | "aria-expanded">;

export interface ToolbarIconButtonProps extends ToolbarButtonProps {
	label: string;
	title?: string;
	active?: boolean;
	copied?: boolean;
	showLabel?: boolean;
	menu?: boolean;
	expanded?: boolean;
	onClick?: ComponentProps<"button">["onClick"];
	children: ReactNode;
}

export const MARKDOWN_CONTENT_HEADER_CLASS =
	"inno-markdown-content-header box-border flex min-w-0 min-h-[var(--inno-content-header-height)] items-center gap-1.5 border-b border-[var(--inno-content-hairline)] [background:var(--inno-content-muted-surface)] py-[0.4375rem] pl-[0.875rem] pr-3 text-[var(--inno-text-muted)] [&>.inno-markdown-toolbar]:ml-auto [&>.inno-markdown-toolbar-group:first-of-type]:ml-auto";

export const MARKDOWN_CONTENT_TITLE_CLASS =
	"inno-markdown-content-title min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--inno-font-size-caption)] font-medium tracking-[-0.01em] text-[var(--inno-text)]";

export const MARKDOWN_CONTENT_STATUS_CLASS =
	"inno-markdown-content-status inline-flex flex-none items-center gap-[0.3rem] text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]";

export const MARKDOWN_PREVIEW_STATUS_CLASS =
	"inno-markdown-preview-status flex min-h-[16rem] items-center justify-center bg-[var(--inno-content-surface)] p-4 text-center text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-text-muted)]";

export const MARKDOWN_PREVIEW_STATUS_ERROR_CLASS =
	"inno-markdown-preview-status--error gap-2 text-[var(--inno-danger)]";

export const MARKDOWN_ARTIFACT_SOURCE_CLASS =
	"inno-markdown-artifact-source box-border m-0 w-full min-h-[12rem] max-h-[32rem] overflow-auto bg-[var(--inno-content-code-surface)] px-4 py-3 font-mono text-[length:var(--inno-font-size-body-xs)] leading-[1.6] whitespace-pre text-[var(--inno-text)]";

const TOOLBAR_BUTTON_BASE_CLASS =
	"inno-markdown-toolbar-button inline-flex h-[var(--inno-content-control-size)] w-[var(--inno-content-control-size)] shrink-0 grow-0 basis-[var(--inno-content-control-size)] items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--inno-text-muted)] cursor-pointer transition-[background-color,color,opacity] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:bg-[var(--inno-content-control-hover)] enabled:hover:text-[var(--inno-accent)] disabled:cursor-not-allowed disabled:opacity-[0.38] focus-visible:outline-none";

/** The single icon-button primitive used by every Markdown toolbar. */
export const ToolbarIconButton = forwardRef<HTMLButtonElement, ToolbarIconButtonProps>(function ToolbarIconButton({
	label,
	title: titleOverride,
	active,
	copied = false,
	showLabel = false,
	menu = false,
	expanded = false,
	onClick,
	children,
	className = "",
	...buttonProps
}, ref) {
	const tooltipLabel = titleOverride ?? (!showLabel ? label : undefined);
	const button = (
		<button
			{...buttonProps}
			ref={ref}
			type="button"
			aria-label={label}
			aria-pressed={active}
			aria-haspopup={menu ? "menu" : undefined}
			aria-expanded={menu ? expanded : undefined}
			title={buttonProps.disabled ? tooltipLabel : undefined}
			onClick={onClick}
			data-inno-toolbar-button=""
			className={cn(
				TOOLBAR_BUTTON_BASE_CLASS,
				active && "is-active bg-[var(--inno-accent-soft)] text-[var(--inno-accent)] shadow-none",
				copied && "is-copied bg-[color-mix(in_srgb,var(--inno-success)_11%,var(--inno-surface))] text-[var(--inno-success)]",
				showLabel && "has-label w-auto min-w-[var(--inno-content-control-size)] basis-auto gap-[0.35rem] whitespace-nowrap px-[0.7rem]",
				className,
			)}
		>
			{children}
			{showLabel ? <span className="inno-markdown-toolbar-button-label text-[length:var(--inno-font-size-body-xs)] font-medium leading-none">{label}</span> : null}
		</button>
	);
	return tooltipLabel && !buttonProps.disabled ? <Tooltip label={tooltipLabel}>{button}</Tooltip> : button;
});

export function MarkdownToolbar({ children, label, className = "" }: { children: ReactNode; label?: string; className?: string }) {
	return (
		<div className={cn("inno-markdown-toolbar inline-flex min-h-0 flex-none items-center justify-end border-0 bg-transparent p-0", className)} role="toolbar" aria-label={label} data-inno-markdown-toolbar="">
			{children}
		</div>
	);
}

export function MarkdownToolbarGroup({ children, className = "" }: { children: ReactNode; className?: string }) {
	return <div className={cn("inno-markdown-toolbar-group inline-flex items-center gap-[0.2rem]", className)}>{children}</div>;
}

export function MarkdownToolbarDivider() {
	return <span className="inno-markdown-toolbar-divider mx-1.5 h-[0.9375rem] w-px bg-[var(--inno-content-border)]" aria-hidden="true" />;
}

export function ToolbarMenu({
	trigger,
	open,
	onOpenChange,
	label,
	id,
	children,
	className = "",
}: {
	trigger: ReactElement;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	label: string;
	id?: string;
	children: ReactNode;
	className?: string;
}) {
	return (
		<DropdownMenu open={open} onOpenChange={onOpenChange}>
			<DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
			<DropdownMenuContent id={id} aria-label={label} align="end" side="bottom" className={cn("inno-markdown-toolbar-menu min-w-[11rem]", className)}>
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function ToolbarMenuItem({
	label,
	disabled = false,
	onClick,
	children,
}: {
	label: string;
	disabled?: boolean;
	onClick: () => void | Promise<void>;
	children: ReactNode;
}) {
	return (
		<DropdownMenuActionItem
			disabled={disabled}
			onSelect={() => void onClick()}
			data-inno-toolbar-menu-item=""
			className="inno-markdown-toolbar-menu-item"
			icon={children}
			label={label}
		/>
	);
}

export type MarkdownControlKind = "code" | "table" | "mermaid" | "image";
export type MarkdownControlAction = "copy" | "download" | "fullscreen" | "panZoom";

/** Shared control gates for custom renderers, which do not receive `compact`. */
export function markdownControlEnabled(controls: ControlsConfig, kind: MarkdownControlKind, action?: MarkdownControlAction): boolean {
	if (controls === false) return false;
	if (controls === true || action === undefined) return true;
	const config = controls[kind];
	if (config === false || config === undefined || config === true) return config !== false;
	return (config as Record<string, unknown>)[action] !== false;
}

export function markdownToolbarEnabled(controls: ControlsConfig, kind?: MarkdownControlKind): boolean {
	return kind ? markdownControlEnabled(controls, kind) : controls !== false;
}

/** Convert Streamdown's height setting into a CSS max-height value. */
export function markdownMaxHeight(value: number | string): string | undefined {
	if (value === 0 || value === Infinity || value === "0" || value === "none" || value === "Infinity") return undefined;
	return typeof value === "number" ? `${value}px` : value;
}

type StreamdownIconProps = SVGProps<SVGSVGElement> & { size?: number };

function streamdownIcon(Icon: LucideIcon) {
	return function StreamdownIcon({ size = 14, ...props }: StreamdownIconProps) {
		return <Icon {...props} size={size} strokeWidth={1.8} />;
	};
}

/** Keep Streamdown's built-in image/fallback controls visually consistent. */
export const STREAMDOWN_ICON_OVERRIDES: Partial<IconMap> = {
	CheckIcon: streamdownIcon(Check),
	CopyIcon: streamdownIcon(Copy),
	DownloadIcon: streamdownIcon(Download),
	ExternalLinkIcon: streamdownIcon(ExternalLink),
	Loader2Icon: streamdownIcon(Loader2),
	Maximize2Icon: streamdownIcon(Maximize2),
	RotateCcwIcon: streamdownIcon(RotateCcw),
	XIcon: streamdownIcon(X),
	ZoomInIcon: streamdownIcon(ZoomIn),
	ZoomOutIcon: streamdownIcon(ZoomOut),
};

/** Single blob-download primitive for every Markdown toolbar. */
export function downloadBlob(filename: string, blob: Blob): void {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = filename;
	document.body.appendChild(anchor);
	anchor.click();
	anchor.remove();
	setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Escape-to-close + body scroll lock shared by the fullscreen overlays. */
export function useFullscreenDialog(open: boolean, onClose: () => void): void {
	const onCloseRef = useRef(onClose);
	onCloseRef.current = onClose;

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") onCloseRef.current();
		};
		document.addEventListener("keydown", onKeyDown);
		const previousOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		return () => {
			document.removeEventListener("keydown", onKeyDown);
			document.body.style.overflow = previousOverflow;
		};
	}, [open]);
}

export function MarkdownFullscreenDialog({
	open,
	title,
	titleLeading,
	titleExtra,
	ariaLabel,
	closeLabel,
	onClose,
	actions,
	size = "wide",
	children,
}: {
	open: boolean;
	title: string;
	titleLeading?: ReactNode;
	titleExtra?: ReactNode;
	ariaLabel?: string;
	closeLabel: string;
	onClose: () => void;
	actions?: ReactNode;
	size?: "wide" | "content";
	children: ReactNode;
}) {
	useFullscreenDialog(open, onClose);
	// Require pointerdown on the backdrop itself so dragging text selection
	// from inside the modal out onto the backdrop does not dismiss it.
	const backdropPointerDownRef = useRef(false);
	if (!open || typeof document === "undefined") return null;
	const hasMacWindowControls = Boolean(
		isMacDesktop(),
	);
	return createPortal(
		<div
			className={cn(
				"inno-markdown-fullscreen-backdrop fixed inset-0 z-[85] flex items-center justify-center bg-[rgba(0,0,0,0.4)] p-6 [animation:inno-modal-backdrop-in_var(--inno-dur-ui)_ease-out_backwards]",
				hasMacWindowControls && "is-macos-window pt-[max(24px,var(--inno-window-chrome-height))]",
			)}
			onPointerDown={(event) => {
				backdropPointerDownRef.current = event.target === event.currentTarget;
			}}
			onClick={(event) => {
				if (backdropPointerDownRef.current && event.target === event.currentTarget) {
					onClose();
				}
				backdropPointerDownRef.current = false;
			}}
		>
			<div
				role="dialog"
				aria-modal="true"
				aria-label={ariaLabel ?? title}
				className={cn(
					"inno-markdown-fullscreen flex min-h-0 min-w-0 max-h-full max-w-full flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text)] shadow-[var(--inno-shadow-lg,0_24px_60px_rgba(0,0,0,0.22))] [animation:inno-modal-panel-in_var(--inno-dur-modal)_var(--inno-ease-out)_backwards]",
					size === "wide"
						? "inno-markdown-fullscreen--wide h-[min(900px,100%)] w-[min(1320px,100%)]"
						: "inno-markdown-fullscreen--content h-auto min-h-[min(260px,100%)] w-[min(1040px,100%)]",
					hasMacWindowControls && "is-macos-window",
				)}
			>
				<div className="inno-markdown-fullscreen-header flex min-h-[3.5rem] shrink-0 flex-wrap items-center gap-[0.875rem] border-b border-[var(--inno-content-hairline)] [background:var(--inno-content-muted-surface)] px-5 py-2.5 [-webkit-app-region:no-drag] [--inno-content-control-size:2rem]">
					<div className="flex min-w-0 flex-1 items-center gap-3">
						<div className="flex min-w-0 items-center gap-2">
							{titleLeading}
							<span className="inno-markdown-fullscreen-title min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--text-sm)] font-medium tracking-[-0.01em] text-[var(--inno-text)]">{title}</span>
						</div>
						{titleExtra}
					</div>
					<div className="inno-markdown-fullscreen-actions inline-flex min-w-0 flex-[0_1_auto] flex-wrap items-center justify-end gap-2 [&>.inno-markdown-toolbar]:h-auto [&>.inno-markdown-toolbar]:min-h-0 [&>.inno-markdown-toolbar]:max-w-full [&>.inno-markdown-toolbar]:flex-wrap [&>.inno-markdown-toolbar]:gap-1.5 [&>.inno-markdown-toolbar]:border-0 [&>.inno-markdown-toolbar]:bg-transparent [&>.inno-markdown-toolbar]:p-0 [&_.inno-markdown-toolbar-group]:gap-1.5">
						{actions}
						{actions ? <MarkdownToolbarDivider /> : null}
						<ToolbarIconButton label={closeLabel} showLabel onClick={onClose}>
							<X size={14} />
						</ToolbarIconButton>
					</div>
				</div>
				<div className="inno-markdown-fullscreen-body inno-markdown min-h-0 min-w-0 flex-1 overflow-auto bg-[var(--inno-content-surface)]">{children}</div>
			</div>
		</div>,
		document.body,
	);
}
