import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { animateView, Button, Collapsible } from "../ui/index.js";

/**
 * Shared layout primitives for the settings overlay. Each settings category
 * page composes:
 *   SettingsSection (page header)
 *     > SettingsGroup (optional sub-group title)
 *       > SettingsCard / SettingsCollapsibleCard
 *         > SettingsRow (label/description/hint left, control right)
 */

export function SettingsSection({ title, description, action, children }: {
	title: ReactNode;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="pb-6">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="text-xl font-semibold tracking-tight text-[var(--inno-text)]">{title}</h2>
					{description ? <p className="mt-1.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{description}</p> : null}
				</div>
				{action ? <div className="shrink-0">{action}</div> : null}
			</div>
			<div className="mt-6 grid grid-cols-1 gap-6">{children}</div>
		</section>
	);
}

export function SettingsGroup({ title, description, action, children }: {
	title?: ReactNode;
	description?: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className="grid grid-cols-1 gap-2.5">
			{title || action ? (
				<div className="flex items-center justify-between gap-4 px-0.5 max-sm:flex-wrap">
					<div className="min-w-0 flex-1">
						{title ? (
							<h3 className="text-sm font-semibold text-[var(--inno-text)]">
								{title}
							</h3>
						) : null}
						{description ? (
							<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{description}</p>
						) : null}
					</div>
					{action ? <div className="shrink-0">{action}</div> : null}
				</div>
			) : null}
			<div className="grid grid-cols-1 gap-3">{children}</div>
		</div>
	);
}

export function SettingsCard({ children, divided = false, padded = true, className = "" }: {
	children: ReactNode;
	divided?: boolean;
	padded?: boolean;
	className?: string;
}) {
	const layoutCls = divided
		? "inno-settings-card-divided [&>*]:relative [&>*]:py-4 [&>*]:px-[clamp(16px,2.6vw,20px)] [&>*+*]:before:content-[''] [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:left-[clamp(16px,2.6vw,20px)] [&>*+*]:before:right-[clamp(16px,2.6vw,20px)] [&>*+*]:before:h-px [&>*+*]:before:bg-inno-settings-divider [&>*+*]:before:pointer-events-none"
		: padded
			? "p-5"
			: "";
	return (
		<div className={`inno-settings-card rounded-2xl bg-[var(--inno-settings-card-bg)] ${layoutCls} ${className}`}>
			{children}
		</div>
	);
}

export function SettingsRow({ label, description, hint, hintTone = "muted", control, disabled }: {
	label: ReactNode;
	description?: string;
	hint?: ReactNode;
	hintTone?: "muted" | "warning" | "danger";
	control: ReactNode;
	disabled?: boolean;
}) {
	const hintColor = hintTone === "warning"
		? "text-[var(--inno-warning)]"
		: hintTone === "danger"
			? "text-[var(--inno-danger)]"
			: "text-[var(--inno-text-muted)]";

	return (
		<div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 ${disabled ? "opacity-60" : ""}`}>
			<div className="min-w-0 flex-[1_1_150px]">
				<h4 className="text-sm font-medium text-[var(--inno-text)]">{label}</h4>
				{description ? <p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{description}</p> : null}
				{hint ? <p className={`mt-1 text-xs leading-relaxed ${hintColor}`}>{hint}</p> : null}
			</div>
			<div className="ml-auto max-w-full shrink-0">{control}</div>
		</div>
	);
}

export type SettingsBadgeTone = "success" | "accent" | "warning" | "danger" | "neutral";

const BADGE_STYLES: Record<SettingsBadgeTone, string> = {
	success: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
	accent: "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]",
	warning: "bg-[var(--inno-warning-bg,var(--inno-surface-muted))] text-[var(--inno-warning)]",
	danger: "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]",
	neutral: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-subtle)]",
};

export function SettingsStatusBadge({ tone = "neutral", children }: {
	tone?: SettingsBadgeTone;
	children: ReactNode;
}) {
	return (
		<span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${BADGE_STYLES[tone]}`}>
			{children}
		</span>
	);
}

export function SettingsCollapsibleCard({
	icon,
	title,
	description,
	summary,
	badge,
	open,
	onToggle,
	children,
}: {
	icon: ReactNode;
	title: ReactNode;
	description?: string;
	summary?: ReactNode;
	badge?: ReactNode;
	open: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	return (
		<SettingsCard padded={false} className="min-w-0 overflow-hidden">
			<button
				type="button"
				aria-expanded={open}
				className="inno-settings-card-toggle flex w-full min-w-0 items-start gap-3.5 whitespace-normal px-5 py-4 text-left transition-colors hover:bg-[var(--inno-settings-card-hover)]"
				onClick={onToggle}
			>
				<span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text)] shadow-[var(--inno-settings-control-shadow)]">
					{icon}
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<h4 className="break-words text-sm font-medium text-[var(--inno-text)]">{title}</h4>
						{badge}
					</div>
					{description ? (
						<p className="mt-1 max-w-full break-words text-xs leading-relaxed text-[var(--inno-text-subtle)]">
							{description}
						</p>
					) : null}
					{summary ? (
						<p className={`mt-1.5 break-all font-mono text-xs leading-relaxed text-[var(--inno-text-subtle)] transition-opacity duration-150 ${open ? "opacity-80" : "opacity-100"}`}>
							{summary}
						</p>
					) : null}
				</div>
				<ChevronDown
					size={15}
					className={`mt-1.5 shrink-0 text-[var(--inno-text-subtle)] transition-transform duration-200 ${open ? "rotate-180" : ""}`}
				/>
			</button>

			<Collapsible open={open} keepMounted duration="modal">
				<div className="relative px-5 py-4 before:pointer-events-none before:absolute before:inset-x-5 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
					{children}
				</div>
			</Collapsible>
		</SettingsCard>
	);
}

/**
 * Lifted labeled field tile shared across settings forms.
 * Wraps bare `<Input variant="bare" />` or `<Textarea variant="bare" />` inside
 * a soft borderless control surface with focus-within ring feedback.
 */
export function SettingsFieldTile({
	label,
	badge,
	action,
	as = "label",
	children,
	className = "",
}: {
	label: ReactNode;
	badge?: ReactNode;
	action?: ReactNode;
	/** Use "div" when the tile wraps a non-labelable custom control or multiple buttons. */
	as?: "label" | "div";
	children: ReactNode;
	className?: string;
}) {
	const Tag = as;
	return (
		<Tag
			className={`grid gap-1 rounded-xl bg-[var(--inno-settings-control-bg)] px-3.5 py-2.5 shadow-[var(--inno-settings-control-shadow)] transition-shadow focus-within:ring-1 focus-within:ring-[var(--inno-border-strong)] ${className}`}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-xs font-medium text-[var(--inno-text-muted)]">{label}</span>
					{badge ? <span className="shrink-0 text-xs font-normal text-[var(--inno-text-subtle)]">{badge}</span> : null}
				</div>
				{action}
			</div>
			{children}
		</Tag>
	);
}

export function useSettingsPageScroll(
	root: RefObject<HTMLElement | null>,
	page: string,
	level: number,
) {
	const offsets = useRef(new Map<string, number>());
	const previous = useRef(level);
	useLayoutEffect(() => {
		const node = root.current;
		const direction = level - previous.current;
		previous.current = level;
		if (!node) return;
		const stop = direction ? animateView(node, "page", direction) : undefined;
		const scroller = node.closest(".inno-centered-scroll");
		if (!scroller) return stop;
		scroller.scrollTop = offsets.current.get(page) ?? 0;
		const remember = () => offsets.current.set(page, scroller.scrollTop);
		scroller.addEventListener("scroll", remember);
		return () => {
			scroller.removeEventListener("scroll", remember);
			stop?.();
		};
	}, [root, page, level]);
}

/** Back link shared by embedded in-place settings sub-pages. */
export function SettingsSubpageBack({
	label,
	onClick,
}: {
	label: string;
	onClick: () => void;
}) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="xs"
			shape="pill"
			onClick={onClick}
			className="-ml-2 w-fit max-w-[65%] text-inno-text-subtle"
		>
			<ArrowLeft size={14} className="shrink-0" aria-hidden="true" />
			<span className="truncate">{label}</span>
		</Button>
	);
}

// Embedded setup steps share the fixed header. Standalone dialogs keep navigation inline.
export const SettingsHeaderHost = createContext<HTMLElement | null>(null);

export function SettingsSubpageNavigation({ children }: { children: ReactNode }) {
	const host = useContext(SettingsHeaderHost);
	return host ? createPortal(children, host) : <>{children}</>;
}

export function SettingsDetailHeading({
	backLabel, onBack, title, name, subtitle, icon, action,
}: {
	backLabel: string;
	onBack: () => void;
	title: string;
	name: string;
	subtitle?: string;
	icon?: ReactNode;
	action?: ReactNode;
}) {
	return (
		<>
			<SettingsSubpageNavigation>
				<div className="flex min-w-0 items-center gap-1 text-xs">
					<SettingsSubpageBack label={backLabel} onClick={onBack} />
					<ChevronRight size={13} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
					<h3 className="truncate font-semibold text-inno-text">{title}</h3>
				</div>
			</SettingsSubpageNavigation>
			<div className="flex flex-wrap items-center gap-3">
				{icon && (
					<span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-inno-settings-card">
						{icon}
					</span>
				)}
				<div className="min-w-0 flex-[1_1_140px]">
					<h4 className="break-words text-lg font-semibold leading-snug tracking-tight text-inno-text">{name}</h4>
					{subtitle && <p className="mt-1 truncate text-xs text-inno-text-subtle" title={subtitle}>{subtitle}</p>}
				</div>
				{action}
			</div>
		</>
	);
}

/** Footer bar portaled outside SettingsOverlay's scroll pane when footerHost is provided. */
export function SettingsSubpageFooter({
	footerHost,
	padded = false,
	children,
}: {
	footerHost?: HTMLElement | null;
	padded?: boolean;
	children: ReactNode;
}) {
	if (footerHost) {
		return createPortal(
			<footer className="overflow-hidden border-t border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] px-[clamp(14px,3.5vw,36px)] [scrollbar-gutter:stable_both-edges] py-3.5 max-[440px]:px-4 max-[440px]:pb-[calc(12px+env(safe-area-inset-bottom,0px))]">
				<div className="mx-auto flex w-full max-w-[728px] flex-wrap items-center justify-between gap-3">
					{children}
				</div>
			</footer>,
			footerHost,
		);
	}
	return (
		<footer className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-inno-settings-divider bg-inno-settings-bg ${padded ? "px-6 py-3.5" : "pt-4"}`}>
			{children}
		</footer>
	);
}
