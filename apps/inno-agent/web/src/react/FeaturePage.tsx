import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import type { AppPage } from "../stores/app-store.js";
import {
	PluginsBodySkeleton,
	Skeleton,
	SkillsBodySkeleton,
	WORKBENCH_PAGE_CONTAINER_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_TOPBAR_CLASS,
} from "./ui/index.js";

const SkillsPanel = lazy(() => import("./SkillsPanel.js").then((mod) => ({ default: mod.SkillsPanel })));
const PluginsPanel = lazy(() => import("./PluginsPanel.js").then((mod) => ({ default: mod.PluginsPanel })));

export type FeaturePageId = Exclude<AppPage, "chat">;

const PAGE_TITLE_KEYS: Record<FeaturePageId, string> = {
	skills: "skills.title",
	plugins: "plugins.title",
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
	}
}

function PageContent({ page }: { page: FeaturePageId }) {
	switch (page) {
		case "skills":
			return <SkillsPanel />;
		case "plugins":
			return <PluginsPanel />;
	}
}

/**
 * Full-width main-area host for the workbench pages (Skills, Plugins).
 * Preserves the desktop panel frame (`.inno-feature-page-panel.inno-desktop-panel-surface`)
 * and titlebar header (`.inno-feature-header`) so macOS traffic lights and
 * navigation arrows align cleanly without overlapping page tabs.
 */
export function FeaturePage({ page, isDesktopWindow: _isDesktopWindow = false }: { page: FeaturePageId; isDesktopWindow?: boolean }) {
	const { t } = useTranslation();
	return (
		<div className="inno-feature-page flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			<header className="inno-feature-header flex shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] px-5 py-3">
				<h1 className="text-[length:calc(var(--inno-ui-font-size)+1px)] font-medium text-[var(--inno-text)]">{t(PAGE_TITLE_KEYS[page])}</h1>
			</header>
			<div className="inno-feature-page-panel inno-desktop-panel-surface min-h-0 flex-1">
				<div className="inno-feature-page-scroll inno-stable-scroll h-full min-h-0 overflow-y-auto">
					<Suspense fallback={<PageSkeleton page={page} />}>
						<PageContent page={page} />
					</Suspense>
				</div>
			</div>
		</div>
	);
}
