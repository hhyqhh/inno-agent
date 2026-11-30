import { forwardRef, type ButtonHTMLAttributes, type MouseEventHandler, type ReactNode } from "react";

export type PromptButtonVariant = "secondary" | "danger" | "primary";

const PROMPT_BUTTON_VARIANTS: Record<PromptButtonVariant, string> = {
	secondary: "bg-[var(--inno-surface-muted)] text-[var(--inno-text)] hover:bg-[var(--inno-border)]",
	danger: "bg-[var(--inno-danger)] font-medium text-white transition-opacity hover:opacity-90",
	primary: "bg-[var(--inno-accent)] font-medium text-white transition-opacity hover:opacity-90",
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
			className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[18px] px-5 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${PROMPT_BUTTON_VARIANTS[variant]} ${className}`}
			{...props}
		>
			{children}
		</button>
	);
});

/**
 * Unified visual card for prompt/confirmation dialogs, modeled after the
 * risk confirmation modal (rounded-20 surface, leading status icon, clear
 * hierarchy, and pill action buttons).
 */
export function ConfirmCard({
	icon,
	title,
	titleId,
	description,
	children,
	actions,
	className = "w-[min(460px,88vw)]",
	role,
	ariaModal,
	ariaLabel,
	ariaLabelledBy,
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
	onClick?: MouseEventHandler<HTMLDivElement>;
}) {
	return (
		<div
			role={role}
			aria-modal={ariaModal}
			aria-label={ariaLabel}
			aria-labelledby={ariaLabelledBy}
			className={`rounded-[20px] border border-[var(--inno-border)] bg-[var(--inno-surface)] p-6 text-[var(--inno-text)] shadow-2xl ${className}`}
			onClick={onClick}
		>
			<div className="mb-3 flex items-center gap-2.5 text-base font-semibold text-[var(--inno-text)]">
				{icon}
				<span id={titleId}>{title}</span>
			</div>
			{description ? (
				<p className="mb-4 text-sm leading-relaxed text-[var(--inno-text-muted)]">{description}</p>
			) : null}
			{children}
			{actions ? <div className="mt-5 flex flex-wrap justify-end gap-2.5">{actions}</div> : null}
		</div>
	);
}
