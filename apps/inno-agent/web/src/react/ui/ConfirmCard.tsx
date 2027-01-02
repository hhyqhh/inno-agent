import { forwardRef, type ButtonHTMLAttributes, type MouseEventHandler, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "./cn.js";
import { IconButton } from "./Button.js";

export type PromptButtonVariant = "secondary" | "danger" | "primary" | "ghost" | "ghost-danger";

// Aligns with DESIGN.md Layer 1 workbench dialogs (crisp outlined Cancel +
// high-contrast neutral primary CTA + solid accessible danger red, plus quiet
// far-left ghost / ghost-danger actions for 3-button save sheets).
const PROMPT_BUTTON_VARIANTS: Record<PromptButtonVariant, string> = {
	secondary:
		"border border-inno-border-strong bg-inno-surface text-inno-text hover:bg-inno-surface-muted",
	danger:
		"border border-transparent bg-[var(--inno-danger-solid,#cf3438)] font-medium text-white hover:bg-[var(--inno-danger-solid-hover,#b7272b)]",
	primary:
		"border border-transparent bg-inno-primary font-medium text-inno-primary-fg hover:bg-inno-primary-hover",
	ghost:
		"border border-transparent bg-transparent px-3 text-inno-text-muted hover:bg-inno-surface-muted hover:text-inno-text",
	"ghost-danger":
		"border border-transparent bg-transparent px-3 text-inno-danger hover:bg-inno-danger-bg",
};

/** Pill-shaped action button shared by confirmation/prompt dialogs. */
export const PromptButton = forwardRef<
	HTMLButtonElement,
	ButtonHTMLAttributes<HTMLButtonElement> & { variant?: PromptButtonVariant }
>(function PromptButton({ variant = "secondary", type = "button", className = "", children, ...props }, ref) {
	return (
		<button
			ref={ref}
			type={type}
			className={cn(
				"inline-flex min-h-[34px] [html[data-ui-scale=compact]_&]:min-h-[30px] cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-inno-caption transition-colors duration-[var(--inno-dur-ui)] ease-inno-out focus-visible:outline-none focus-visible:shadow-inno-ring disabled:cursor-not-allowed disabled:opacity-45",
				PROMPT_BUTTON_VARIANTS[variant],
				className,
			)}
			{...props}
		>
			{children}
		</button>
	);
});

/**
 * Unified visual card for confirmation/prompt dialogs: pure neutral surface,
 * Apple continuous corners (`inno-corner-dialog`), clean typography-first header,
 * and seamless pill action row (no boxed wireframe icons or heavy divider chrome).
 */
export function ConfirmCard({
	icon,
	title,
	titleId,
	description,
	children,
	actions,
	className = "w-[min(440px,88vw)]",
	role,
	ariaModal,
	ariaLabel,
	ariaLabelledBy,
	onClose,
	closeLabel,
	onClick,
}: {
	icon?: ReactNode;
	title: ReactNode;
	titleId?: string;
	description?: ReactNode;
	children?: ReactNode;
	actions?: ReactNode;
	className?: string;
	role?: "dialog" | "alertdialog";
	ariaModal?: boolean;
	ariaLabel?: string;
	ariaLabelledBy?: string;
	onClose?: () => void;
	closeLabel?: string;
	onClick?: MouseEventHandler<HTMLDivElement>;
}) {
	return (
		<div
			role={role}
			aria-modal={ariaModal}
			aria-label={ariaLabel}
			aria-labelledby={ariaLabelledBy}
			className={cn(
				"relative inno-corner-dialog border border-inno-border bg-inno-surface px-6 pt-5 pb-5 [html[data-ui-scale=compact]_&]:px-5 [html[data-ui-scale=compact]_&]:pt-4 [html[data-ui-scale=compact]_&]:pb-4 text-inno-text shadow-inno-panel",
				className,
			)}
			onClick={onClick}
		>
			{icon ? (
				<div className="mb-3 flex items-start justify-between gap-3">
					<div className="shrink-0">{icon}</div>
					{onClose ? (
						<IconButton
							size="xs"
							shape="pill"
							aria-label={closeLabel ?? "关闭"}
							className="-mr-1 -mt-0.5 shrink-0 text-inno-text-subtle"
							onClick={onClose}
						>
							<X size={15} />
						</IconButton>
					) : null}
				</div>
			) : null}
			<div className="flex items-center justify-between gap-3">
				<h3 id={titleId} className="min-w-0 text-base font-semibold leading-snug tracking-[-0.015em] text-inno-text">
					{title}
				</h3>
				{!icon && onClose ? (
					<IconButton
						size="xs"
						shape="pill"
						aria-label={closeLabel ?? "关闭"}
						className="-mr-1 shrink-0 text-inno-text-subtle"
						onClick={onClose}
					>
						<X size={15} />
					</IconButton>
				) : null}
			</div>
			{description ? (
				<div className="mt-1.5 text-inno-caption leading-relaxed text-inno-text-muted">{description}</div>
			) : null}
			{children ? <div className="mt-4">{children}</div> : null}
			{actions ? <div className="mt-5 flex flex-wrap justify-end gap-2">{actions}</div> : null}
		</div>
	);
}
