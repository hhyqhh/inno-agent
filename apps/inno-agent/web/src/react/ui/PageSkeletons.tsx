import { Skeleton } from "./Skeleton.js";

/**
 * Shared workbench page & section skeletons.
 * Kept in `react/ui/` so `FeaturePage` Suspense fallbacks and the lazy-loaded
 * panels render identical placeholder geometry without breaking code splitting.
 */

const SKILL_FILTER_WIDTHS = ["w-16", "w-20", "w-20", "w-16", "w-24"] as const;

export function SkillsBodySkeleton({
	variant = "library",
	showFilters = true,
}: {
	variant?: "library" | "mine";
	showFilters?: boolean;
}) {
	const isLibrary = variant === "library";

	return (
		<div role="status" aria-busy="true">
			{/* Category filter pills + right sort/filter controls */}
			{showFilters ? (
				<div className="mb-5 flex flex-wrap items-center justify-between gap-2 py-1">
					<div className="flex flex-wrap items-center gap-1.5">
						{SKILL_FILTER_WIDTHS.map((width, index) => (
							<Skeleton key={index} className={`h-7 ${width} rounded-full`} />
						))}
					</div>
					{isLibrary ? (
						<div className="flex shrink-0 items-center gap-1.5">
							<Skeleton className="h-7 w-24 rounded-full" />
							<Skeleton className="h-7 w-16 rounded-full" />
						</div>
					) : null}
				</div>
			) : null}

			{/* Featured asymmetric bento showcase (library tab) */}
			{isLibrary ? (
				<section className="mb-7">
					<div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
						<div className="flex items-center gap-2">
							<Skeleton className="h-3.5 w-16" />
							<Skeleton className="hidden h-3 w-40 sm:block" />
						</div>
						<Skeleton className="h-5 w-14 rounded-full" />
					</div>

					<div className="grid min-w-0 grid-cols-1 overflow-hidden rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
						{/* Lead spotlight card */}
						<div className="flex min-w-0 flex-col justify-between border-b border-[var(--inno-border)] p-5 md:border-b-0 md:border-r">
							<div>
								<div className="flex items-start justify-between gap-3">
									<Skeleton className="h-12 w-12 shrink-0 rounded-xl" />
									<Skeleton className="h-5 w-16 rounded-full" />
								</div>
								<div className="mt-4 space-y-2">
									<Skeleton className="h-4 w-36" />
									<Skeleton className="h-3.5 w-full" />
									<Skeleton className="h-3.5 w-5/6" />
									<Skeleton className="h-3.5 w-2/3" />
								</div>
							</div>
							<div className="mt-5 flex min-h-8 items-center justify-between gap-3 pt-1">
								<Skeleton className="h-3 w-14" />
								<Skeleton className="h-8 w-20 rounded-full" />
							</div>
						</div>

						{/* Two stacked secondary picks */}
						<div className="flex min-w-0 flex-col divide-y divide-[var(--inno-border)]">
							{Array.from({ length: 2 }).map((_, index) => (
								<div key={index} className="flex flex-1 items-center gap-3.5 px-4 py-3.5">
									<Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
									<div className="min-w-0 flex-1 space-y-2">
										<div className="flex items-center gap-2">
											<Skeleton className="h-4 w-28" />
											<Skeleton className="hidden h-4 w-12 rounded-full sm:block" />
										</div>
										<Skeleton className="h-3 w-full" />
										<Skeleton className="h-3 w-3/4" />
									</div>
									<div className="flex min-w-[88px] shrink-0 justify-end">
										<Skeleton className="h-7 w-16 rounded-full" />
									</div>
								</div>
							))}
						</div>
					</div>
				</section>
			) : null}

			{/* Categorized 2-column skill card grid */}
			<div className="mb-7">
				<div className="mb-2.5 mt-1 flex items-center justify-between gap-2 px-0.5">
					<Skeleton className="h-3.5 w-24" />
					<Skeleton className="h-4 w-20 rounded-full" />
				</div>
				<div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
					{Array.from({ length: 6 }).map((_, index) => (
						<div
							key={index}
							className="flex items-center gap-3.5 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3"
						>
							<Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
							<div className="min-w-0 flex-1 space-y-2">
								<Skeleton className="h-4 w-32" />
								<Skeleton className="h-3 w-full" />
								<Skeleton className="h-3 w-4/5" />
							</div>
							<div className="flex min-w-[88px] shrink-0 justify-end">
								<Skeleton className="h-7 w-16 rounded-full" />
							</div>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

const PLUGIN_GROUP_COUNTS = [4, 2] as const;

export function PluginsBodySkeleton() {
	return (
		<div className="space-y-7" role="status" aria-busy="true">
			{PLUGIN_GROUP_COUNTS.map((count, groupIdx) => (
				<section key={groupIdx} className="space-y-3">
					<div className="flex items-center gap-2">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-3.5 w-5" />
					</div>
					<div className="grid grid-cols-1 gap-x-6 gap-y-3 md:grid-cols-2">
						{Array.from({ length: count }).map((_, idx) => (
							<div
								key={idx}
								className="flex items-center gap-3.5 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 py-3"
							>
								<Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
								<div className="min-w-0 flex-1 space-y-2">
									<div className="flex items-center gap-2">
										<Skeleton className="h-4 w-32" />
										{groupIdx === 0 && idx === 0 ? <Skeleton className="h-4 w-12 rounded-full" /> : null}
									</div>
									<Skeleton className="h-3 w-5/6" />
									<Skeleton className="h-3 w-2/5" />
								</div>
								<Skeleton className="h-7 w-14 shrink-0 rounded-full" />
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
		<div className="space-y-5" role="status" aria-busy="true">
			{/* Unified 4-column KPI strip matching LearnerKpiStrip */}
			<div className="grid grid-cols-2 divide-y divide-[var(--inno-border)] overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] lg:grid-cols-4 lg:divide-x lg:divide-y-0">
				{Array.from({ length: 4 }).map((_, index) => (
					<div key={index} className="space-y-2.5 p-4">
						<Skeleton className="h-3 w-16" />
						<Skeleton className="h-7 w-14" />
						<Skeleton className="h-3 w-24" />
					</div>
				))}
			</div>

			{/* 7:5 main grid */}
			<div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
				<div className="space-y-5 lg:col-span-7">
					<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
						<div className="flex items-center justify-between gap-2">
							<Skeleton className="h-4 w-28" />
							<Skeleton className="h-3 w-14" />
						</div>
						<Skeleton className="h-14 w-full rounded-lg" />
						<Skeleton className="h-14 w-full rounded-lg" />
					</div>
					<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-11 w-full rounded-lg" />
						<Skeleton className="h-11 w-5/6 rounded-lg" />
					</div>
				</div>
				<div className="space-y-3 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-4 lg:col-span-5">
					<div className="flex items-center justify-between gap-2">
						<Skeleton className="h-4 w-24" />
						<Skeleton className="h-6 w-16 rounded-full" />
					</div>
					<Skeleton className="h-12 w-full rounded-lg" />
					<Skeleton className="h-12 w-full rounded-lg" />
					<Skeleton className="h-12 w-4/5 rounded-lg" />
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
