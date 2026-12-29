import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	CheckInCardBodySkeleton,
	CheckInCardSkeleton,
	EditorContentSkeleton,
	JobRunHistorySkeleton,
	JobsListSkeleton,
	LearnerBodySkeleton,
	PluginsBodySkeleton,
	Skeleton,
	SkillsBodySkeleton,
	WorkspacePanelSkeleton,
} from "./index.js";

afterEach(() => {
	cleanup();
});

describe("Skeleton & PageSkeletons", () => {
	it("renders Skeleton with unified shimmer class and accessibility attributes", () => {
		const { container } = render(<Skeleton className="h-4 w-24" />);
		const el = container.querySelector("[data-skeleton='true']");
		expect(el).toBeTruthy();
		expect(el?.className).toContain("inno-skeleton");
		expect(el?.getAttribute("aria-hidden")).toBe("true");
	});

	it("renders pack banners only when enabled for skills library variant and honors showFilters/viewMode", () => {
		const { container: libContainer } = render(<SkillsBodySkeleton variant="library" />);
		expect(libContainer.querySelector("section")).toBeTruthy();
		expect(libContainer.querySelector(".grid-cols-1.gap-x-8")).toBeTruthy();
		const libCount = libContainer.querySelectorAll("[data-skeleton='true']").length;

		const { container: libNoFilters } = render(<SkillsBodySkeleton variant="library" showFilters={false} />);
		expect(libNoFilters.querySelector("section")).toBeTruthy();
		expect(libNoFilters.querySelectorAll("[data-skeleton='true']").length).toBeLessThan(libCount);

		const { container: libNoPacks } = render(<SkillsBodySkeleton variant="library" showPacks={false} showFilters={false} viewMode="list" />);
		expect(libNoPacks.querySelector("section")).toBeNull();
		expect(libNoPacks.querySelector(".grid-cols-1.gap-x-8")).toBeNull();

		const { container: mineContainer } = render(<SkillsBodySkeleton variant="mine" />);
		expect(mineContainer.querySelector("section")).toBeNull();
		expect(mineContainer.querySelectorAll("[data-skeleton='true']").length).toBeLessThan(libCount);
	});

	it.each(["light", "dark"])("renders all workbench skeletons with busy status in %s theme", (theme) => {
		const components = [
			<SkillsBodySkeleton key="skills" variant="library" />,
			<PluginsBodySkeleton key="plugins" />,
			<LearnerBodySkeleton key="learner" />,
			<CheckInCardSkeleton key="checkin-full" />,
			<CheckInCardBodySkeleton key="checkin-body" />,
			<JobsListSkeleton key="jobs-list" />,
			<JobRunHistorySkeleton key="jobs-history" />,
			<WorkspacePanelSkeleton key="workspace-panel" />,
			<EditorContentSkeleton key="editor-content" />,
		];

		for (const element of components) {
			const { container, unmount } = render(<div data-theme={theme}>{element}</div>);
			const status = container.querySelector("[role='status'][aria-busy='true']");
			expect(status).toBeTruthy();
			expect(container.querySelectorAll(".inno-skeleton[data-skeleton='true']").length).toBeGreaterThan(0);
			unmount();
		}
	});

	it("renders CheckInCardBodySkeleton without shimmer bars when shimmer is false", () => {
		const { container } = render(<CheckInCardBodySkeleton shimmer={false} />);
		expect(container.querySelector("[role='status'][aria-busy='true']")).toBeTruthy();
		expect(container.querySelectorAll(".inno-skeleton[data-skeleton='true']")).toHaveLength(0);
		expect(container.querySelectorAll(".aspect-square")).toHaveLength(52 * 7);
	});
});
