import { PAGE_BANNER } from "./PageBanner.js";
import { Skeleton } from "./Skeleton.js";

/**
 * Shared workbench page & section skeletons.
 * Kept in `react/ui/` so `FeaturePage` Suspense fallbacks and the lazy-loaded
 * panels render identical placeholder geometry without breaking code splitting.
 */

const SKILL_LIBRARY_FILTER_WIDTHS = ["w-14", "w-20", "w-20", "w-20", "w-20", "w-20", "w-20"] as const;
const SKILL_MINE_FILTER_WIDTHS = ["w-14", "w-20", "w-20", "w-20"] as const;

export function SkillsBodySkeleton({
	variant = "library",
	showFilters = true,
	showPacks,
	viewMode = "grid",
}: {
	variant?: "library" | "mine";
	showFilters?: boolean;
	showPacks?: boolean;
	viewMode?: "grid" | "list";
}) {
	const isLibrary = variant === "library";
	const shouldShowPacks = showPacks ?? isLibrary;
	const filterWidths = isLibrary ? SKILL_LIBRARY_FILTER_WIDTHS : SKILL_MINE_FILTER_WIDTHS;
	const rowCount = viewMode === "list" ? 6 : 9;

	return (
		<div className="@container" role="status" aria-busy="true">
			{/* Curated 3-pack banner row (library tab) */}
			{shouldShowPacks ? (
				<section className="mb-5">
					<div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
						<div className="flex items-center gap-2">
							<Skeleton className="h-3.5 w-14" />
							<Skeleton className="h-3 w-8" />
						</div>
						<Skeleton className="h-5 w-14 rounded-full" />
					</div>
					<div className="grid min-w-0 grid-cols-1 gap-3 @[600px]:grid-cols-3 @[920px]:gap-4">
						{Array.from({ length: 3 }).map((_, index) => (
							<div
								key={index}
								className={`${PAGE_BANNER.pack} justify-between bg-[var(--inno-surface)]`}
							>
								<div className="relative z-10 max-w-[66%] space-y-2">
									<Skeleton className="h-4 w-24 @[920px]:h-5 @[920px]:w-28" />
									<Skeleton className="h-3 w-28 @[920px]:w-32" />
								</div>
								<Skeleton className="relative z-10 h-3 w-16" />
								<Skeleton className="absolute bottom-3 right-3 h-[76px] w-[76px] rounded-xl opacity-50 @[920px]:h-[88px] @[920px]:w-[88px]" />
							</div>
						))}
					</div>
				</section>
			) : null}

			{/* Category filter pills + right filter/sort & view toggle */}
			{showFilters ? (
				<div className="mb-1 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--inno-border)] pb-2.5">
					<div className="flex flex-wrap items-center gap-1.5">
						{filterWidths.map((width, index) => (
							<Skeleton key={index} className={`h-7 ${width} rounded-full`} />
						))}
					</div>
					<div className="ml-auto flex shrink-0 items-center gap-1.5">
						<Skeleton className="h-7 w-7 rounded-full" />
						<Skeleton className="h-7 w-7 rounded-full" />
					</div>
				</div>
			) : null}

			{/* Flat borderless skill rows matching grid / list mode */}
			{viewMode === "list" ? (
				<div className="flex min-w-0 flex-col">
					{Array.from({ length: rowCount }).map((_, index) => (
						<div
							key={index}
							className="flex min-w-0 items-center gap-3.5 border-b border-[var(--inno-border)] py-4"
						>
							<Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
							<div className="min-w-0 flex-1 space-y-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-3 w-3/4" />
							</div>
							<Skeleton className="h-7 w-14 shrink-0 rounded-full" />
						</div>
					))}
				</div>
			) : (
				<div className="grid min-w-0 grid-cols-1 gap-x-8 @[640px]:grid-cols-2 @[920px]:grid-cols-3">
					{Array.from({ length: rowCount }).map((_, index) => (
						<div
							key={index}
							className="flex h-full min-w-0 items-start gap-3 border-b border-[var(--inno-border)] py-5"
						>
							<Skeleton className="mt-0.5 h-9 w-9 shrink-0 rounded-lg" />
							<div className="flex min-w-0 flex-1 flex-col self-stretch">
								<div className="flex min-w-0 items-center justify-between gap-2">
									<Skeleton className="h-4 w-28" />
									<Skeleton className="h-7 w-14 shrink-0 rounded-full" />
								</div>
								<div className="mt-1.5 min-h-[2.75em] space-y-1.5">
									<Skeleton className="h-3 w-full" />
									<Skeleton className="h-3 w-4/5" />
								</div>
								{!isLibrary ? (
									<div className="mt-auto flex min-h-7 items-center pt-2">
										<Skeleton className="h-4 w-12 rounded-full" />
									</div>
								) : null}
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

const PLUGIN_GROUP_COUNTS = [4, 2] as const;

export function PluginsBodySkeleton() {
	return (
		<div className="@container space-y-7" role="status" aria-busy="true">
			{/* Spotlight skeleton mirroring PluginSpotlight layout and @container breakpoints */}
			<section
				aria-hidden="true"
				className="grid grid-cols-[minmax(0,1fr)_clamp(190px,22cqw,255px)] gap-[18px] @max-[800px]:grid-cols-[minmax(0,1fr)_160px] @max-[800px]:gap-2.5 @max-[670px]:block"
			>
				<div className={`${PAGE_BANNER.spotlight} bg-[var(--inno-surface)]`}>
					<Skeleton className="h-3.5 w-28" />
					<Skeleton className="mt-2 mb-1 h-7 w-4/5 max-w-[280px] @max-[390px]:h-6" />
					<Skeleton className="h-3.5 w-11/12 max-w-[320px]" />
					<Skeleton className="mt-4 h-3.5 w-24 @max-[800px]:mt-3" />
					<Skeleton className="pointer-events-none absolute right-[5%] top-1/2 h-24 w-[24%] -translate-y-1/2 rounded-2xl @max-[480px]:hidden" />
				</div>

				<div className="grid grid-rows-3 gap-[5px] @max-[670px]:mt-2 @max-[670px]:grid-cols-3 @max-[670px]:grid-rows-none">
					{Array.from({ length: 3 }).map((_, idx) => (
						<div
							key={idx}
							className={`flex items-center gap-2.5 rounded-xl py-1.5 pl-[7px] pr-[13px] @max-[800px]:gap-1 @max-[800px]:pl-1 @max-[800px]:pr-2 @max-[670px]:justify-center @max-[670px]:p-1.5 ${
								idx === 0 ? "bg-[color-mix(in_srgb,var(--inno-surface-muted)_65%,var(--inno-surface))]" : ""
							}`}
						>
							<Skeleton className="h-[44px] w-[54px] shrink-0 rounded-lg @max-[800px]:w-12 @max-[670px]:h-8 @max-[670px]:w-9 @max-[390px]:hidden" />
							<div className="min-w-0 flex-1 space-y-1.5">
								<Skeleton className="h-3.5 w-16 @max-[670px]:w-12" />
								<Skeleton className="h-2.5 w-12 @max-[670px]:hidden" />
							</div>
						</div>
					))}
				</div>
			</section>

			{PLUGIN_GROUP_COUNTS.map((count, groupIdx) => (
				<section key={groupIdx} className="space-y-1">
					<div className="flex items-center gap-2">
						<Skeleton className="h-4 w-20" />
						<Skeleton className="h-3.5 w-4" />
					</div>
					<div className="grid grid-cols-1 gap-x-[clamp(24px,4.5cqw,56px)] md:grid-cols-2">
						{Array.from({ length: count }).map((_, idx) => (
							<div
								key={idx}
								className="flex items-center gap-5 border-b border-[var(--inno-border)] py-[19px]"
							>
								<div className="flex min-w-0 flex-1 items-start gap-[13px]">
									<Skeleton className="h-[49px] w-[49px] shrink-0 rounded-xl" />
									<div className="min-w-0 flex-1">
										<div className="flex h-[26px] items-center">
											<Skeleton className="h-4 w-32" />
										</div>
										<div className="mt-[5px] space-y-2 pt-[2px]">
											<Skeleton className="h-[13px] w-11/12" />
											<Skeleton className="h-[13px] w-3/5" />
										</div>
									</div>
								</div>
								<Skeleton className="h-[22px] w-10 shrink-0 rounded-full" />
							</div>
						))}
					</div>
				</section>
			))}
		</div>
	);
}

export function LearnerBodySkeleton() {
	return (
		<div className="space-y-7" role="status" aria-busy="true">
			{/* Narrative Hero skeleton */}
			<div className={`${PAGE_BANNER.overview} space-y-3 bg-[var(--inno-surface)]`}>
				<Skeleton className="h-4 w-20" />
				<Skeleton className="h-7 w-64 max-w-full" />
				<Skeleton className="h-4 w-96 max-w-full" />
				<div className="flex gap-2 pt-1">
					<Skeleton className="h-6 w-20 rounded-full" />
					<Skeleton className="h-6 w-20 rounded-full" />
					<Skeleton className="h-6 w-20 rounded-full" />
				</div>
				<div className="flex gap-6 pt-2">
					<Skeleton className="h-6 w-20" />
					<Skeleton className="h-6 w-20" />
					<Skeleton className="h-6 w-24" />
				</div>
			</div>

			{/* Two-column overview grid */}
			<div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-12">
				<div className="space-y-4 lg:col-span-7">
					<Skeleton className="h-5 w-28" />
					<Skeleton className="h-16 w-full rounded-xl" />
					<Skeleton className="h-16 w-full rounded-xl" />
					<Skeleton className="h-5 w-24 pt-2" />
					<Skeleton className="h-12 w-full rounded-xl" />
				</div>
				<div className="space-y-4 lg:col-span-5">
					<Skeleton className="h-5 w-24" />
					<Skeleton className="h-36 w-full rounded-xl" />
					<Skeleton className="h-5 w-24 pt-2" />
					<Skeleton className="h-14 w-full rounded-xl" />
					<Skeleton className="h-14 w-full rounded-xl" />
				</div>
			</div>
		</div>
	);
}

const HEATMAP_SKELETON_COLS = Array.from({ length: 52 }, (_, i) => i);
const HEATMAP_SKELETON_ROWS = Array.from({ length: 7 }, (_, i) => i);

export function CheckInCardBodySkeleton({ shimmer = true }: { shimmer?: boolean } = {}) {
	return (
		<div role="status" aria-busy="true">
			{/* Heatmap area matching CheckInHeatmap's 52x7 grid geometry and calm muted fill */}
			<div className="overflow-x-auto pb-1">
				<div className="flex min-w-[700px] w-full flex-col gap-2">
					<div
						className="grid w-full gap-[3px]"
						style={{ gridTemplateColumns: "repeat(52, minmax(11px, 1fr))" }}
					>
						{HEATMAP_SKELETON_COLS.map((col) => (
							<div key={col} className="flex flex-col gap-[3px]">
								{HEATMAP_SKELETON_ROWS.map((row) => (
									<span
										key={row}
										aria-hidden="true"
										className="aspect-square w-full rounded-[3px] bg-[var(--inno-surface-muted)]"
									/>
								))}
							</div>
						))}
					</div>
					<div className="flex h-4 items-center justify-between gap-4">
						{shimmer ? (
							<>
								<Skeleton className="h-3 w-28" />
								<Skeleton className="hidden h-3 w-20 sm:block" />
							</>
						) : null}
					</div>
				</div>
			</div>

			{/* Selected day detail list matching CheckInDayDetail single-row layout */}
			<div className="mt-4 border-t border-[var(--inno-border)] pt-4">
				<div className="mb-2.5 flex items-center justify-between gap-3">
					{shimmer ? (
						<>
							<Skeleton className="h-4 w-36" />
							<Skeleton className="h-4 w-12 rounded-full" />
						</>
					) : (
						<span aria-hidden="true" className="h-4 w-36" />
					)}
				</div>
				<div className="flex items-center justify-between gap-3 rounded-lg bg-[var(--inno-surface-muted)] px-2.5 py-2">
					{shimmer ? (
						<>
							<div className="flex min-w-0 flex-1 items-center gap-2.5">
								<Skeleton className="h-3.5 w-3.5 shrink-0 rounded-full" />
								<Skeleton className="h-3 w-10 shrink-0" />
								<Skeleton className="h-3.5 w-28" />
							</div>
							<Skeleton className="h-5 w-14 shrink-0 rounded-full" />
						</>
					) : (
						<span aria-hidden="true" className="h-5 w-full" />
					)}
				</div>
			</div>
		</div>
	);
}

export function CheckInHeroSkeleton({ shimmer = true }: { shimmer?: boolean } = {}) {
	return (
		<section
			className={`${PAGE_BANNER.checkIn} bg-[var(--inno-surface)]`}
			role="status"
			aria-busy="true"
		>
			<div className="hidden h-[140px] w-[22%] max-w-[214px] shrink-0 p-4 @[760px]/jobs:block">
				{shimmer ? <Skeleton className="h-full w-full rounded-2xl" /> : null}
			</div>
			<div className="min-w-0 flex-1 space-y-3 @[620px]/jobs:w-[34%] @[620px]/jobs:flex-none @[620px]/jobs:pr-5">
				{shimmer ? (
					<>
						<div className="flex items-center gap-2">
							<Skeleton className="h-5 w-24" />
							<Skeleton className="h-5 w-16 rounded-full" />
						</div>
						<Skeleton className="h-7 w-28" />
						<Skeleton className="h-1.5 w-full rounded-full" />
					</>
				) : (
					<span aria-hidden="true" className="block h-20 w-full" />
				)}
			</div>
			<div className="mt-4 w-full space-y-3 border-t border-[var(--inno-border)] pt-3.5 @[620px]/jobs:mt-0 @[620px]/jobs:ml-auto @[620px]/jobs:w-[58%] @[620px]/jobs:border-t-0 @[620px]/jobs:border-l @[620px]/jobs:pl-6 @[620px]/jobs:pt-0 @[760px]/jobs:w-[44%]">
				{shimmer ? (
					<>
						<div className="flex items-center justify-between">
							<Skeleton className="h-4 w-16" />
							<Skeleton className="h-4 w-16" />
						</div>
						<div className="grid grid-cols-7 gap-2">
							{Array.from({ length: 7 }).map((_, idx) => (
								<div key={idx} className="flex flex-col items-center gap-1.5">
									<Skeleton className="h-3 w-7" />
									<Skeleton className="h-8 w-8 rounded-full" />
									<Skeleton className="h-2.5 w-4" />
								</div>
							))}
						</div>
					</>
				) : (
					<span aria-hidden="true" className="block h-16 w-full" />
				)}
			</div>
		</section>
	);
}

export function CheckInCardSkeleton() {
	return (
		<section
			className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
			role="status"
			aria-busy="true"
		>
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-2.5">
					<Skeleton className="h-4 w-16" />
					<Skeleton className="h-3.5 w-32" />
				</div>
				<div className="flex items-center gap-3">
					<Skeleton className="hidden h-3.5 w-40 sm:block" />
					<Skeleton className="h-6 w-32 rounded-full" />
				</div>
			</div>
			<CheckInCardBodySkeleton />
		</section>
	);
}

export function JobsListSkeleton() {
	return (
		<div className="divide-y divide-[var(--inno-border)]" role="status" aria-busy="true">
			{Array.from({ length: 4 }).map((_, index) => (
				<div key={index} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
					<div className="min-w-0 flex-1 space-y-2">
						<div className="flex items-center gap-2">
							<Skeleton className="h-4 w-44" />
							<Skeleton className="h-3 w-16" />
						</div>
						<div className="flex flex-wrap items-center gap-3">
							<Skeleton className="h-3 w-24" />
							<Skeleton className="h-3 w-20" />
							<Skeleton className="h-3 w-28" />
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						<Skeleton className="h-7 w-14 rounded-md" />
						<Skeleton className="h-7 w-7 rounded-md" />
						<Skeleton className="h-7 w-7 rounded-md" />
						<Skeleton className="ml-1 h-5 w-9 rounded-full" />
					</div>
				</div>
			))}
		</div>
	);
}

export function JobRunHistorySkeleton() {
	return (
		<div
			className="divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]"
			role="status"
			aria-busy="true"
		>
			{Array.from({ length: 4 }).map((_, index) => (
				<div key={index} className="space-y-2 px-4 py-3">
					<div className="flex items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2">
							<Skeleton className="h-2 w-2 shrink-0 rounded-full" />
							<Skeleton className="h-4 w-36" />
							<Skeleton className="h-3 w-16" />
						</div>
						<div className="flex shrink-0 items-center gap-3">
							<Skeleton className="h-3 w-10" />
							<Skeleton className="h-3 w-20" />
						</div>
					</div>
					<Skeleton className="h-3 w-3/4" />
				</div>
			))}
		</div>
	);
}

const WORKSPACE_FILE_TITLE_WIDTHS = ["w-44", "w-36", "w-52", "w-40", "w-32"] as const;

export function WorkspacePanelSkeleton() {
	return (
		<div className="h-full overflow-hidden bg-[var(--inno-background)]" role="status" aria-busy="true">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-5 sm:px-6 sm:py-6">
				{/* Workspace title + refresh action */}
				<div className="flex items-center justify-between gap-2">
					<Skeleton className="h-7 w-36" />
					<Skeleton className="h-7 w-7 rounded-md" />
				</div>

				{/* Standalone "随便问问" composer card */}
				<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3">
					<Skeleton className="h-4 w-56" />
					<div className="flex items-center justify-between gap-2">
						<Skeleton className="h-5 w-20 rounded-md" />
						<Skeleton className="h-7 w-7 rounded-full" />
					</div>
				</div>

				{/* Quick launch strip */}
				<div className="space-y-2.5">
					<Skeleton className="h-3 w-10" />
					<div className="flex flex-wrap items-center gap-2">
						<Skeleton className="h-8 w-20 rounded-lg" />
						<Skeleton className="h-8 w-24 rounded-lg" />
						<Skeleton className="h-8 w-20 rounded-lg" />
						<Skeleton className="h-8 w-20 rounded-lg" />
					</div>
				</div>

				{/* Recent files list */}
				<div className="space-y-3">
					<div className="flex items-center justify-between gap-2">
						<Skeleton className="h-3.5 w-16" />
						<Skeleton className="h-7 w-36 rounded-lg" />
					</div>
					<div className="space-y-2">
						{WORKSPACE_FILE_TITLE_WIDTHS.map((width, index) => (
							<div key={index} className="flex items-center justify-between gap-3 py-1.5">
								<div className="flex min-w-0 flex-1 items-center gap-3">
									<Skeleton className="h-5 w-5 shrink-0 rounded" />
									<div className="min-w-0 flex-1 space-y-1.5">
										<Skeleton className={`h-4 ${width}`} />
										<Skeleton className="h-3 w-24" />
									</div>
								</div>
								<Skeleton className="h-3 w-12 shrink-0" />
							</div>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}

const EDITOR_LINE_WIDTHS = ["w-2/5", "w-4/5", "w-3/5", "w-11/12", "w-1/2", "w-3/4", "w-2/3"] as const;

export function EditorContentSkeleton() {
	return (
		<div className="h-full space-y-3 bg-[var(--inno-surface)] p-5" role="status" aria-busy="true">
			{EDITOR_LINE_WIDTHS.map((width, index) => (
				<Skeleton key={index} className={`h-3.5 ${width}`} />
			))}
		</div>
	);
}
