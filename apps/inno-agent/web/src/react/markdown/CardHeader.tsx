import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button, cn, Collapsible } from "../ui/index.js";
import { resolveContentCardIcon } from "./content-card-icons.js";
import { MARKDOWN_CONTENT_TITLE_CLASS } from "./shared.js";

/** Matched to QuestionCard's sheet glide (`MOTION_SHEET_EASE_CSS` / `SHEET_HEIGHT_MS`). */
export const CARD_SHEET_EASE_CSS = "cubic-bezier(0.19, 0.78, 0.2, 1)";
export const CARD_SHEET_DURATION_MS = 330;

export const CARD_TITLE_FEEDBACK = "group/card-title text-inno-text enabled:hover:bg-transparent enabled:hover:text-inno-accent focus-visible:text-inno-accent";
export const CARD_TITLE_CHEVRON =
	"shrink-0 text-inno-text-subtle/80 transition-[transform,color] duration-[220ms] [transition-timing-function:cubic-bezier(0.19,0.78,0.2,1)] group-hover/card-title:text-inno-accent motion-reduce:transition-none group-focus-visible/card-title:text-inno-accent";

export function ContentCardIcon({
	language,
	size = 24,
	className,
}: {
	language?: string;
	size?: number;
	className?: string;
}) {
	const src = resolveContentCardIcon(language);
	if (!src) return null;
	return (
		<img
			src={src}
			alt=""
			width={size}
			height={size}
			draggable={false}
			aria-hidden="true"
			className={cn(
				"shrink-0 select-none object-contain drop-shadow-[0_2px_2px_rgba(40,72,150,0.08)]",
				className,
			)}
		/>
	);
}

/** Shared collapsible header title combining optional gradient icon, title, modified dot, and chevron. */
export function CardTitleToggle({
	language,
	title,
	leadingIcon,
	collapsed,
	disabled = false,
	modified = false,
	bodyId,
	onToggle,
}: {
	language?: string;
	title: string;
	leadingIcon?: ReactNode;
	collapsed: boolean;
	disabled?: boolean;
	modified?: boolean;
	bodyId: string;
	onToggle: () => void;
}) {
	const { t } = useTranslation();
	const label = collapsed
		? t("markdown.expandCard", "展开内容")
		: t("markdown.collapseCard", "收起内容");
	return (
		<Button
			type="button"
			variant="ghost"
			size="compact"
			shape="pill"
			disabled={disabled}
			aria-expanded={!collapsed}
			aria-controls={bodyId}
			aria-label={`${title}，${label}`}
			className={cn(CARD_TITLE_FEEDBACK, "h-8 min-w-0 justify-start gap-2 px-0 disabled:opacity-100")}
			onClick={onToggle}
		>
			{leadingIcon ?? <ContentCardIcon language={language} size={24} />}
			<span className={cn(MARKDOWN_CONTENT_TITLE_CLASS, "!text-inherit transition-colors duration-[var(--inno-dur-fast)]")}>{title}</span>
			{modified ? (
				<span
					className="h-[5px] w-[5px] shrink-0 rounded-full bg-inno-accent"
					aria-label={t("markdown.modified", "已修改")}
				/>
			) : null}
			<ChevronDown
				size={13}
				strokeWidth={1.8}
				aria-hidden="true"
				className={cn(
					CARD_TITLE_CHEVRON,
					collapsed && "-rotate-90",
				)}
			/>
		</Button>
	);
}

/**
 * Flicker-free whole-card collapse matching QuestionCard's sheet glide feel
 * while keeping mounted iframes/editors/charts intact across toggles.
 */
export function CardCollapseBody({
	id,
	open,
	children,
}: {
	id: string;
	open: boolean;
	children: ReactNode;
}) {
	return (
		<Collapsible
			id={id}
			open={open}
			keepMounted
			duration="modal"
			fallbackMs={CARD_SHEET_DURATION_MS + 100}
			className="!opacity-100 motion-safe:[transition:grid-template-rows_330ms_cubic-bezier(0.19,0.78,0.2,1)]! motion-reduce:transition-none!"
		>
			{/* Avoid scale/opacity compositor layer exits at transitionend so code, tables,
			    and SVG icons inside cards never snap by 1px once the sheet finishes opening. */}
			<div className="min-w-0">
				{children}
			</div>
		</Collapsible>
	);
}
