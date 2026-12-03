import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useDragDropManager } from "react-dnd";
import type { AppPage } from "../stores/app-store.js";
import {
	CheckInCardSkeleton,
	JobsListSkeleton,
	LearnerBodySkeleton,
	PluginsBodySkeleton,
	Skeleton,
	SkillsBodySkeleton,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
} from "./ui/index.js";

const Notebook = lazy(() => import("./Notebook.js").then((mod) => ({ default: mod.Notebook })));
const JobsPanel = lazy(() => import("./JobsPanel.js").then((mod) => ({ default: mod.JobsPanel })));
const LearnerProfilePanel = lazy(() => import("./LearnerProfilePanel.js").then((mod) => ({ default: mod.LearnerProfilePanel })));
const SkillsPanel = lazy(() => import("./SkillsPanel.js").then((mod) => ({ default: mod.SkillsPanel })));
const PluginsPanel = lazy(() => import("./PluginsPanel.js").then((mod) => ({ default: mod.PluginsPanel })));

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
					<div className={WORKBENCH_PAGE_CONTAINER_CLASS} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-20" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-20 rounded-full" />
							</div>
						</div>
						<SkillsBodySkeleton variant="library" />
					</div>
				</div>
			);
		case "plugins":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={WORKBENCH_PAGE_CONTAINER_CLASS} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-16" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-[220px] rounded-full" />
								<Skeleton className="h-8 w-8 rounded-full" />
							</div>
						</div>
						<PluginsBodySkeleton />
					</div>
				</div>
			);
		case "learner":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={WORKBENCH_PAGE_CONTAINER_CLASS} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-16" />
								<Skeleton className="h-5 w-20" />
								<Skeleton className="hidden h-3.5 w-36 sm:block" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-24 rounded-full" />
								<Skeleton className="h-8 w-24 rounded-full" />
							</div>
						</div>
						<LearnerBodySkeleton />
					</div>
				</div>
			);
		case "jobs":
			return (
				<div className={WORKBENCH_PAGE_SCROLL_CLASS}>
					<div className={WORKBENCH_PAGE_CONTAINER_CLASS} role="status" aria-busy="true">
						<div className={WORKBENCH_PAGE_TOPBAR_CLASS}>
							<div className="flex items-center gap-6">
								<Skeleton className="h-5 w-20" />
								<Skeleton className="h-5 w-20" />
							</div>
							<div className="flex items-center gap-2">
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-8 rounded-full" />
								<Skeleton className="h-8 w-24 rounded-full" />
							</div>
						</div>
						<CheckInCardSkeleton />
						<div className="flex flex-col gap-3">
							<div className="flex items-center gap-1.5">
								<Skeleton className="h-7 w-14 rounded-full" />
								<Skeleton className="h-7 w-20 rounded-full" />
								<Skeleton className="h-7 w-20 rounded-full" />
							</div>
							<div className="overflow-hidden rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)]">
								<JobsListSkeleton />
							</div>
						</div>
					</div>
				</div>
			);
		case "notebook":
			return (
				<div className="mx-auto max-w-4xl space-y-5 px-8 py-8" role="status" aria-busy="true">
					<Skeleton className="h-7 w-56" />
					<div className="space-y-3">
						<Skeleton className="h-4 w-full" />
						<Skeleton className="h-4 w-11/12" />
						<Skeleton className="h-4 w-4/5" />
					</div>
					<div className="space-y-3 pt-2">
						<Skeleton className="h-4 w-full" />
						<Skeleton className="h-4 w-5/6" />
						<Skeleton className="h-4 w-2/3" />
					</div>
				</div>
			);
	}
}

function PageContent({ page }: { page: FeaturePageId }) {
	// The app owns one drag-drop context shared by the workbench and the
	// workspace panel, so page transitions never register a second HTML5 backend.
	const dndManager = useDragDropManager();
	switch (page) {
		case "notebook":
			return <Notebook />;
		case "skills":
			return <SkillsPanel dndManager={dndManager} />;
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
				<div className="inno-feature-page-scroll h-full min-h-0 overflow-y-auto">
					<Suspense fallback={<PageSkeleton page={page} />}>
						<PageContent page={page} />
					</Suspense>
				</div>
			</div>
		</div>
	);
}
