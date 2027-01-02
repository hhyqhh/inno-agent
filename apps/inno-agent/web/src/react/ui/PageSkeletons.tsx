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
					<div className="grid grid-cols-1 gap-x-[clamp(24px,4.5cqw,56px)] @[640px]:grid-cols-2">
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
		<div className="@container space-y-7" role="status" aria-busy="true">
			{/* Narrative Hero skeleton aligned with HeroBanner & PAGE_BANNER.overview */}
			<div className={`${PAGE_BANNER.overview} flex items-center justify-between gap-6 bg-[var(--inno-surface)]`}>
				<div className="min-w-0 flex-1 space-y-3">
					<Skeleton className="h-4 w-20" />
					<Skeleton className="h-7 w-64 max-w-full" />
					<Skeleton className="h-4 w-96 max-w-full" />
					<div className="flex flex-wrap gap-2 pt-1">
						<Skeleton className="h-6 w-20 rounded-full" />
						<Skeleton className="h-6 w-20 rounded-full" />
						<Skeleton className="h-6 w-20 rounded-full" />
					</div>
					<div className="flex flex-wrap gap-6 pt-2">
						<Skeleton className="h-6 w-20" />
						<Skeleton className="h-6 w-20" />
						<Skeleton className="h-6 w-24" />
					</div>
				</div>
				<Skeleton className="hidden h-[120px] w-[156px] shrink-0 rounded-2xl @[620px]:block" />
			</div>

			{/* Two-column overview grid matching OverviewView @3xl container proportions */}
			<div className="grid grid-cols-1 items-start gap-8 @3xl:grid-cols-[minmax(0,1.52fr)_minmax(290px,1fr)] @3xl:gap-12">
				{/* Left Column: Today Review + Misconceptions */}
				<div className="min-w-0 space-y-7">
					<section className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<div className="flex items-center gap-2">
								<Skeleton className="h-5 w-24" />
								<Skeleton className="h-5 w-6 rounded-md" />
							</div>
							<Skeleton className="h-5 w-16 rounded-full" />
						</div>
						<div className="divide-y divide-[var(--inno-border)]">
							{Array.from({ length: 3 }).map((_, idx) => (
								<div key={idx} className="flex items-center justify-between gap-3 py-3 first:pt-1">
									<div className="flex min-w-0 flex-1 items-center gap-3.5">
										<Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
										<div className="min-w-0 flex-1 space-y-1.5">
											<div className="flex items-center gap-2">
												<Skeleton className="h-4 w-32" />
												<Skeleton className="h-4 w-12 rounded-md" />
											</div>
											<Skeleton className="h-3 w-48 max-w-full" />
										</div>
									</div>
									<Skeleton className="h-7 w-16 shrink-0 rounded-full" />
								</div>
							))}
						</div>
					</section>

					<section className="space-y-2">
						<div className="flex items-center gap-2">
							<Skeleton className="h-5 w-24" />
							<Skeleton className="h-5 w-6 rounded-md" />
						</div>
						<div className="divide-y divide-[var(--inno-border)]/70">
							{Array.from({ length: 2 }).map((_, idx) => (
								<div key={idx} className="flex items-center justify-between gap-3 py-3">
									<div className="min-w-0 flex-1 space-y-1.5">
										<Skeleton className="h-4 w-2/3" />
										<Skeleton className="h-3 w-1/2" />
									</div>
									<Skeleton className="h-5 w-14 shrink-0 rounded-full" />
								</div>
							))}
						</div>
					</section>
				</div>

				{/* Right Column: Mastery Donut + Goals */}
				<div className="min-w-0 space-y-7">
					<section className="space-y-3">
						<Skeleton className="h-5 w-24" />
						<div className="flex items-center gap-5 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
							<Skeleton className="h-24 w-24 shrink-0 rounded-full" />
							<div className="min-w-0 flex-1 space-y-2.5">
								<Skeleton className="h-3.5 w-24" />
								<Skeleton className="h-3.5 w-20" />
								<Skeleton className="h-3.5 w-28" />
							</div>
						</div>
					</section>

					<section className="space-y-2">
						<div className="flex items-center justify-between gap-2">
							<Skeleton className="h-5 w-24" />
							<Skeleton className="h-5 w-14 rounded-full" />
						</div>
						<div className="divide-y divide-[var(--inno-border)]/70">
							{Array.from({ length: 2 }).map((_, idx) => (
								<div key={idx} className="flex items-center gap-3 py-3">
									<Skeleton className="h-4 w-4 shrink-0 rounded" />
									<div className="min-w-0 flex-1 space-y-1.5">
										<Skeleton className="h-4 w-3/4" />
										<Skeleton className="h-3 w-1/2" />
									</div>
								</div>
							))}
						</div>
					</section>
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
								<Skeleton className="hidden h-3 w-20 @[540px]:block" />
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
					<Skeleton className="hidden h-3.5 w-40 @[540px]:block" />
					<Skeleton className="h-6 w-32 rounded-full" />
				</div>
			</div>
			<CheckInCardBodySkeleton />
		</section>
	);
}

export function JobsListSkeleton() {
	return (
		<div role="status" aria-busy="true">
			{/* Flat borderless grouped job rows matching JobListItem */}
			<div className="mt-2 flex items-baseline gap-2 px-2 pb-1 @[620px]/jobs:px-3">
				<Skeleton className="h-4 w-16" />
				<Skeleton className="h-3 w-12" />
			</div>
			{Array.from({ length: 4 }).map((_, index) => (
				<div
					key={index}
					className="flex min-h-[72px] items-center justify-between gap-2 border-b border-[var(--inno-border)] px-2 @[620px]/jobs:gap-5 @[620px]/jobs:px-3"
				>
					<div className="flex min-w-0 flex-1 items-center gap-3 py-3 @[620px]/jobs:gap-4">
						<Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
						<div className="min-w-0 flex-1 space-y-2">
							<div className="flex items-center gap-2">
								<Skeleton className="h-4 w-40 max-w-[60%]" />
								<Skeleton className="h-4 w-14 rounded-full" />
							</div>
							<div className="flex flex-wrap items-center gap-3">
								<Skeleton className="h-3 w-20" />
								<Skeleton className="h-3 w-24" />
								<Skeleton className="hidden h-3 w-20 @[620px]/jobs:block" />
							</div>
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						<Skeleton className="h-7 w-7 rounded-full" />
						<Skeleton className="h-7 w-7 rounded-full" />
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

export function WorkspaceStartFilesSkeleton({ viewMode = "list" }: { viewMode?: "list" | "grid" } = {}) {
	if (viewMode === "grid") {
		return (
			<div className="grid grid-cols-2 gap-[13px]" role="status" aria-busy="true">
				{Array.from({ length: 4 }).map((_, index) => (
					<div
						key={index}
						className="flex flex-col gap-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-3.5"
					>
						<Skeleton className="h-24 w-full rounded-lg" />
						<div className="flex items-center gap-2.5">
							<Skeleton className="h-5 w-5 shrink-0 rounded" />
							<div className="min-w-0 flex-1 space-y-1.5">
								<Skeleton className="h-3.5 w-3/4" />
								<Skeleton className="h-3 w-1/2" />
							</div>
						</div>
					</div>
				))}
			</div>
		);
	}

	return (
		<div className="flex flex-col" role="status" aria-busy="true">
			<Skeleton className="mt-2 mb-2 h-3 w-10" />
			{WORKSPACE_FILE_TITLE_WIDTHS.map((width, index) => (
				<div key={index} className="flex items-center justify-between gap-3 rounded-lg px-2 py-2.5">
					<div className="flex min-w-0 flex-1 items-center gap-3">
						<Skeleton className="h-5 w-5 shrink-0 rounded" />
						<div className="min-w-0 flex-1 space-y-1.5">
							<Skeleton className={`h-4 ${width} max-w-full`} />
							<Skeleton className="h-3 w-28" />
						</div>
					</div>
					<Skeleton className="h-3 w-12 shrink-0" />
				</div>
			))}
		</div>
	);
}

export function WorkspacePanelSkeleton() {
	return (
		<div className="@container h-full overflow-hidden bg-[var(--inno-background)]" role="status" aria-busy="true">
			<div className="mx-auto flex w-full max-w-[960px] flex-col gap-5 px-[clamp(16px,4.65cqw,32px)] pt-6 pb-7">
				{/* Top header matching StartPageHeader */}
				<div className="flex items-center justify-between gap-3">
					<div className="flex min-w-0 items-center gap-2.5">
						<Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
						<Skeleton className="h-6 w-36" />
					</div>
					<div className="flex shrink-0 items-center gap-1.5">
						<Skeleton className="h-8 w-8 rounded-full" />
						<Skeleton className="h-8 w-8 rounded-full" />
						<Skeleton className="h-8 w-[76px] rounded-full" />
					</div>
				</div>

				{/* Compact 47px inline "随便问问" launchpad matching StartPageLaunchpad */}
				<div className="flex h-[47px] items-center justify-between gap-3 rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5">
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<Skeleton className="h-5 w-5 shrink-0 rounded-full" />
						<Skeleton className="h-3.5 w-48 max-w-full" />
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<Skeleton className="hidden h-6 w-16 rounded-full @[460px]:block" />
						<Skeleton className="h-7 w-7 rounded-full" />
					</div>
				</div>

				{/* Recent files filter bar + list matching StartPageFilterBar */}
				<div className="flex flex-col gap-3 pt-0.5">
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-1.5">
							<Skeleton className="h-7 w-14 rounded-full" />
							<Skeleton className="h-7 w-14 rounded-full" />
							<Skeleton className="h-7 w-14 rounded-full" />
							<Skeleton className="hidden h-7 w-14 rounded-full @[480px]:block" />
						</div>
						<div className="flex shrink-0 items-center gap-1.5">
							<Skeleton className="h-7 w-7 rounded-full" />
							<Skeleton className="h-7 w-7 rounded-full" />
							<Skeleton className="h-7 w-7 rounded-full" />
						</div>
					</div>
					<WorkspaceStartFilesSkeleton viewMode="list" />
				</div>
			</div>
		</div>
	);
}

const NOTEBOOK_SIDEBAR_TITLE_WIDTHS = ["w-3/4", "w-2/3", "w-4/5", "w-3/5", "w-5/6", "w-2/3"] as const;

export function NotebookPageBodySkeleton() {
	return (
		<div className="h-full overflow-hidden bg-[var(--inno-chat-bg)]" role="status" aria-busy="true">
			<div className="mx-auto max-w-3xl space-y-6 px-8 py-8">
				{/* Frontmatter badges + title + tags matching PageView FrontmatterHeader */}
				<div className="space-y-3 border-b border-[var(--inno-border)] pb-5">
					<div className="flex flex-wrap items-center gap-2">
						<Skeleton className="h-5 w-16 rounded-md" />
						<Skeleton className="h-5 w-14 rounded-md" />
						<Skeleton className="h-5 w-14 rounded-md" />
						<Skeleton className="h-3.5 w-20" />
					</div>
					<Skeleton className="h-7 w-64 max-w-full" />
					<div className="flex flex-wrap gap-1.5 pt-0.5">
						<Skeleton className="h-5 w-16 rounded-full" />
						<Skeleton className="h-5 w-20 rounded-full" />
						<Skeleton className="h-5 w-14 rounded-full" />
					</div>
				</div>

				{/* Article paragraphs */}
				<div className="space-y-3">
					<Skeleton className="h-4 w-full" />
					<Skeleton className="h-4 w-11/12" />
					<Skeleton className="h-4 w-4/5" />
				</div>
				<div className="space-y-3 pt-1">
					<Skeleton className="h-5 w-40" />
					<Skeleton className="h-4 w-full" />
					<Skeleton className="h-4 w-5/6" />
					<Skeleton className="h-4 w-2/3" />
				</div>
			</div>
		</div>
	);
}

export function NotebookSidebarSkeleton() {
	return (
		<div className="flex flex-col gap-1 px-1 py-1.5" role="status" aria-busy="true">
			{NOTEBOOK_SIDEBAR_TITLE_WIDTHS.map((width, index) => (
				<div key={index} className="flex items-start gap-2.5 rounded-lg px-2.5 py-2">
					<Skeleton className="mt-1.5 h-2 w-2 shrink-0 rounded-full" />
					<div className="min-w-0 flex-1 space-y-1.5">
						<Skeleton className={`h-3.5 ${width}`} />
						<Skeleton className="h-2.5 w-1/2" />
					</div>
				</div>
			))}
		</div>
	);
}

export function SettingsContentSkeleton() {
	return (
		<div className="@container space-y-5 py-1" role="status" aria-busy="true">
			<div className="space-y-2">
				<Skeleton className="h-6 w-28" />
				<Skeleton className="h-3.5 w-64 max-w-full" />
			</div>

			<div className={`${PAGE_BANNER.settings} space-y-2.5`}>
				<Skeleton className="h-4 w-24" />
				<Skeleton className="h-5 w-52 max-w-full" />
				<Skeleton className="h-3.5 w-72 max-w-full" />
			</div>

			<div className="divide-y divide-[var(--inno-settings-divider,var(--inno-border))] rounded-2xl bg-[var(--inno-settings-card-bg,var(--inno-surface))]">
				{Array.from({ length: 4 }).map((_, index) => (
					<div key={index} className="flex items-center justify-between gap-4 px-5 py-4">
						<div className="min-w-0 flex-1 space-y-2">
							<Skeleton className="h-4 w-32" />
							<Skeleton className="h-3 w-56 max-w-full" />
						</div>
						<Skeleton className="h-7 w-24 shrink-0 rounded-lg" />
					</div>
				))}
			</div>
		</div>
	);
}

export function McpSettingsSkeleton() {
	return (
		<div
			className="divide-y divide-[var(--inno-settings-divider,var(--inno-border))] rounded-2xl bg-[var(--inno-settings-card-bg,var(--inno-surface))]"
			role="status"
			aria-busy="true"
		>
			{Array.from({ length: 3 }).map((_, index) => (
				<div key={index} className="flex items-center justify-between gap-3 px-4 py-3.5">
					<div className="flex min-w-0 flex-1 items-center gap-3">
						<Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
						<div className="min-w-0 flex-1 space-y-1.5">
							<div className="flex items-center gap-2">
								<Skeleton className="h-4 w-28" />
								<Skeleton className="h-4 w-14 rounded-full" />
							</div>
							<Skeleton className="h-3 w-48 max-w-full" />
						</div>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						<Skeleton className="h-7 w-7 rounded-full" />
						<Skeleton className="h-5 w-9 rounded-full" />
					</div>
				</div>
			))}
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
