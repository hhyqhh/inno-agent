import { RollingLabel } from "./RollingLabel.js";

export const WORKBENCH_PAGE_SCROLL_CLASS = "inno-centered-scroll h-full overflow-y-auto";

export const WORKBENCH_PAGE_CONTAINER_CLASS = "mx-auto flex w-full max-w-[1080px] flex-col gap-5 px-6 pb-12 pt-4";

/** Container variant for pages with a sticky topbar (omits `pt-4` so padding lives on the sticky bar). */
export const WORKBENCH_PAGE_STICKY_CONTAINER_CLASS = "mx-auto flex w-full max-w-[1080px] flex-col gap-5 px-6 pb-12";

export const WORKBENCH_PAGE_TOPBAR_CLASS = "flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2";

export const WORKBENCH_PAGE_STICKY_TOPBAR_CLASS =
	`${WORKBENCH_PAGE_TOPBAR_CLASS} sticky top-0 z-20 -mx-6 bg-[var(--inno-chat-bg)] px-6 pb-2 pt-4`;

/** Pure soft downward feathering fade matching Notebook and ReviewView topbars. */
export function WorkbenchPageTopBarFade() {
	return (
		<div
			aria-hidden="true"
			className="pointer-events-none absolute inset-x-0 top-full h-6"
			style={{
				background:
					"linear-gradient(to bottom, var(--inno-chat-bg) 0%, color-mix(in srgb, var(--inno-chat-bg) 72%, transparent) 40%, transparent 100%)",
			}}
		/>
	);
}

export const WORKBENCH_PAGE_ACTIONS_CLASS = "flex flex-wrap items-center gap-2";

export const WORKBENCH_PAGE_SEARCH_CLASS =
	"mr-1 flex h-8 w-[200px] items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 transition-colors focus-within:border-[var(--inno-border-strong)]";

export const WORKBENCH_PAGE_TAB_COUNT_CLASS =
	"text-sm font-medium leading-none text-[var(--inno-text-subtle)] tabular-nums";

export function workbenchPageTabClass(active: boolean): string {
	return `inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap py-1.5 text-base font-medium tabular-nums transition-colors ${
		active
			? "text-[var(--inno-text)]"
			: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
	}`;
}

export function WorkbenchPageTabCount({
	count,
	className = "",
}: {
	count?: number | null;
	className?: string;
}) {
	if (typeof count !== "number" || count <= 0) return null;
	return (
		<RollingLabel
			label={String(count)}
			className={`${WORKBENCH_PAGE_TAB_COUNT_CLASS}${className ? ` ${className}` : ""}`}
		/>
	);
}
