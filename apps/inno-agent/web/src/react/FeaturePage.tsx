import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { AppPage } from "../stores/app-store.js";
import {
	CheckInHeroSkeleton,
	JobsListSkeleton,
	LearnerBodySkeleton,
	NotebookPageBodySkeleton,
	PanelErrorBoundary,
	PluginsBodySkeleton,
	retryableLazy,
	Skeleton,
	SkillsBodySkeleton,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
} from "./ui/index.js";

const Notebook = retryableLazy(() => import("./Notebook.js").then((mod) => ({ default: mod.Notebook })));
const JobsPanel = retryableLazy(() => import("./JobsPanel.js").then((mod) => ({ default: mod.JobsPanel })));
const LearnerProfilePanel = retryableLazy(() => import("./LearnerProfilePanel.js").then((mod) => ({ default: mod.LearnerProfilePanel })));
const SkillsPanel = retryableLazy(() => import("./SkillsPanel.js").then((mod) => ({ default: mod.SkillsPanel })));
const PluginsPanel = retryableLazy(() => import("./PluginsPanel.js").then((mod) => ({ default: mod.PluginsPanel })));

export type FeaturePageId = Exclude<AppPage, "chat">;

const PAGE_TITLE_KEYS: Record<FeaturePageId, string> = {
	notebook: "notebook.title",
	skills: "skills.title",
	plugins: "plugins.title",
	learner: "profile.title",
	jobs: "jobs.title",
};

export function PageSkeleton({ page }: { page: FeaturePageId }) {
	switch (page) {
		case "skills":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-16" />
								<Skeleton className="h-5 w-20" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="hidden h-8 w-[220px] rounded-full @[640px]:block" />
								<Skeleton className="h-8 w-8 rounded-full @[640px]:hidden" />
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-[84px] rounded-full" />
							</div>
						</div>
						<SkillsBodySkeleton variant="library" />
					</div>
				</div>
			);
		case "plugins":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-16" />
							</div>
							<Skeleton className="h-9 w-[clamp(174px,23cqw,265px)] rounded-[10px]" />
						</div>
						<PluginsBodySkeleton />
					</div>
				</div>
			);
		case "learner":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-16" />
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-20" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-24 rounded-full" />
								<Skeleton className="h-8 w-24 rounded-full" />
								<Skeleton className="h-8 w-8 rounded-full" />
							</div>
						</div>
						<LearnerBodySkeleton />
					</div>
				</div>
			);
		case "jobs":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={`@container/jobs ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-20" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-[clamp(150px,22cqw,220px)] rounded-full" />
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-24 rounded-full" />
							</div>
						</div>
						<CheckInHeroSkeleton />
						<div className="flex flex-col gap-2">
							<div className="flex items-center justify-between gap-2">
								<div className="flex items-center gap-1.5">
									<Skeleton className="h-7 w-14 rounded-full" />
									<Skeleton className="h-7 w-18 rounded-full" />
									<Skeleton className="h-7 w-18 rounded-full" />
									<Skeleton className="h-7 w-18 rounded-full" />
								</div>
								<Skeleton className="h-7 w-20 rounded-full" />
							</div>
							<JobsListSkeleton />
						</div>
					</div>
				</div>
			);
		case "notebook":
			return (
				<div className="flex h-full min-h-0 flex-col bg-[var(--inno-chat-bg)]" role="status" aria-busy="true">
					<div className="flex min-h-[52px] shrink-0 items-center justify-between gap-4 px-5 py-2">
						<div className="flex items-center gap-3">
							<Skeleton className="h-7 w-7 rounded-full" />
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-12" />
								<Skeleton className="h-5 w-12" />
								<Skeleton className="h-5 w-16" />
							</div>
						</div>
						<div className="flex items-center gap-2">
							<Skeleton className="h-7 w-16 rounded-full" />
						</div>
					</div>
					<div className="min-h-0 flex-1 overflow-hidden">
						<NotebookPageBodySkeleton />
					</div>
				</div>
			);
	}
}

function PageContent({ page }: { page: FeaturePageId }) {
	switch (page) {
		case "notebook":
			return <Notebook />;
		case "skills":
			return <SkillsPanel />;
		case "plugins":
			return <PluginsPanel />;
		case "learner":
			return <LearnerProfilePanel />;
		case "jobs":
			return <JobsPanel />;
	}
}

/**
 * Full-width main-area host for the workbench pages (new page-based IA).
 * The panels render inside the same components used by the right panel during
 * the transition; per-page redesign phases restyle them in place.
 */
export function FeaturePage({ page, isDesktopWindow = false }: { page: FeaturePageId; isDesktopWindow?: boolean }) {
	const { t } = useTranslation();
	return (
		<div className="inno-feature-page flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			<header className="inno-feature-header flex shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] px-5 py-3">
				<h1 className="text-[length:calc(var(--inno-ui-font-size)+1px)] font-medium text-[var(--inno-text)]">{t(isDesktopWindow && page === "learner" ? "profile.windowTitle" : PAGE_TITLE_KEYS[page])}</h1>
			</header>
			<div className="inno-feature-page-panel inno-desktop-panel-surface min-h-0 flex-1">
				<div className="inno-feature-page-scroll inno-scroll-corner-fade h-full min-h-0 overflow-hidden">
					<PanelErrorBoundary resetKey={page}>
						<Suspense fallback={<PageSkeleton page={page} />}>
							<PageContent page={page} />
						</Suspense>
					</PanelErrorBoundary>
				</div>
			</div>
		</div>
	);
}
