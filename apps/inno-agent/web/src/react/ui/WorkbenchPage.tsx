import { RollingLabel } from "./RollingLabel.js";

export const WORKBENCH_PAGE_SCROLL_CLASS = "inno-centered-scroll h-full overflow-y-auto";

export const WORKBENCH_PAGE_CONTAINER_CLASS = "mx-auto flex w-full max-w-[1080px] flex-col gap-5 px-6 pb-12 pt-4";

export const WORKBENCH_PAGE_TOPBAR_CLASS = "flex min-h-9 flex-wrap items-center justify-between gap-x-4 gap-y-2";

export const WORKBENCH_PAGE_ACTIONS_CLASS = "flex flex-wrap items-center gap-2";

export const WORKBENCH_PAGE_SEARCH_CLASS =
	"mr-1 flex h-8 w-[200px] items-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 transition-colors focus-within:border-[var(--inno-border-strong)]";

export const WORKBENCH_PAGE_TAB_COUNT_CLASS =
	"text-sm font-medium leading-none translate-y-[0.08em] text-[var(--inno-text-subtle)] tabular-nums";

export function workbenchPageTabClass(active: boolean): string {
	return `inline-flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap py-1.5 text-base tabular-nums transition-colors ${
		active
			? "font-semibold text-[var(--inno-text)]"
			: "font-normal text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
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
