import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n/index.js";
import * as wikiApi from "../../api/wiki.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useNotebookStore } from "../../stores/notebook-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import type { WikiPageSummary, WikiReview } from "../../types/wiki.js";
import { renderWithTooltipProvider } from "../test-utils.js";
import {
	formatReviewSourceName,
	REVIEW_TYPE_ICONS,
	sortReviews,
	type ReviewType,
} from "./review-meta.js";
import { ReviewView } from "./ReviewView.js";

vi.mock("../MarkdownArtifact.js", () => ({
	MarkdownArtifact: ({ content }: { content: string }) => <div data-testid="markdown-preview">{content}</div>,
}));

const SAMPLE_PAGES: WikiPageSummary[] = [
	{
		path: "wiki/entities/midterm-exam.md",
		sourceId: "src-1",
		bodyPreview: "试卷涵盖表内除法与图形的运动。",
		frontmatter: {
			title: "二年级下册期中测试卷",
			created: "2026-10-11",
			updated: "2026-10-11",
			type: "entity",
			tags: ["数学", "表内除法"],
			sources: [],
			source_ids: [],
			status: "draft",
			confidence: "medium",
		},
	},
	{
		path: "wiki/sources/midterm-answers-7d10d0.md",
		sourceId: "src-2",
		bodyPreview: "归档材料包含原题与参考答案。",
		frontmatter: {
			title: "期中测试卷（含答案）",
			created: "2026-10-11",
			updated: "2026-10-11",
			type: "source",
			tags: ["试卷", "参考答案"],
			sources: [],
			source_ids: [],
			status: "reviewed",
			confidence: "high",
		},
	},
	{
		path: "wiki/analysis/exam-quality.md",
		sourceId: "src-3",
		bodyPreview: "建议核对原始图形并复查参考答案。",
		frontmatter: {
			title: "试卷命题质量评价",
			created: "2026-10-11",
			updated: "2026-10-11",
			type: "analysis",
			tags: ["命题评价"],
			sources: [],
			source_ids: [],
			status: "reviewed",
			confidence: "high",
		},
	},
];

const SAMPLE_REVIEWS: WikiReview[] = [
	{
		id: "rev-1",
		sourceId: "src-1",
		sourcePath: "raw/uploads/2026-10-11-二年级数学期中分析-f946c7.md",
		type: "duplicate",
		title: "重复收录期中测试卷",
		description: "两页都记录了同一份试卷，内容高度重合。\n\n建议合并或明确分工。",
		pages: ["wiki/entities/midterm-exam.md", "wiki/sources/midterm-answers-7d10d0.md"],
		search: ["表内除法", "命题评价"],
		options: [
			{ label: "merge", action: "merge" },
			{ label: "keep", action: "keep" },
		],
		createdAt: "2026-10-11T10:00:00Z",
	},
	{
		id: "rev-2",
		sourceId: "src-2",
		sourcePath: "raw/uploads/2026-10-12-第五题讲评.md",
		type: "contradiction",
		title: "第五题参考答案不一致",
		description: "含答案试卷为 5，讲评方案为 2。",
		pages: ["wiki/analysis/exam-quality.md"],
		search: ["命题评价"],
		options: [
			{ label: "update", action: "update" },
			{ label: "ignore", action: "ignore" },
		],
		createdAt: "2026-10-12T08:00:00Z",
	},
	{
		id: "rev-3",
		sourceId: "src-3",
		sourcePath: "raw/uploads/2026-10-10-知识点补充.md",
		type: "missing-page",
		title: "补充表内除法知识点页面",
		description: "讲评方案多次提及表内除法，建议新建页面。",
		pages: [],
		createdAt: "2026-10-10T09:00:00Z",
	},
];

describe("review-meta helpers", () => {
	it("bundles all 5 gradient SVG badges under public/review-icons/", () => {
		const dir = resolve(process.cwd(), "apps/inno-agent/web/public/review-icons");
		const types: ReviewType[] = ["contradiction", "duplicate", "missing-page", "suggestion", "confirm"];
		for (const type of types) {
			expect(REVIEW_TYPE_ICONS[type]).toBe(`/review-icons/${type}.svg`);
			expect(existsSync(resolve(dir, `${type}.svg`))).toBe(true);
		}
	});

	it("formats source paths by stripping upload prefix, ISO date, and short hash", () => {
		expect(formatReviewSourceName("raw/uploads/2026-10-11-二年级数学期中分析-f946c7.md")).toBe(
			"二年级数学期中分析.md",
		);
		expect(formatReviewSourceName("raw/uploads/notes.md")).toBe("notes.md");
	});

	it("sorts reviews deterministically by createdAt descending or ascending", () => {
		expect(sortReviews(SAMPLE_REVIEWS, "newest").map((r) => r.id)).toEqual(["rev-2", "rev-1", "rev-3"]);
		expect(sortReviews(SAMPLE_REVIEWS, "oldest").map((r) => r.id)).toEqual(["rev-3", "rev-1", "rev-2"]);
	});
});

describe("ReviewView", () => {
	beforeEach(() => {
		useNotebookStore.setState(useNotebookStore.getInitialState(), true);
		useNotebookStore.setState({ pages: SAMPLE_PAGES });
		useAppStore.setState(useAppStore.getInitialState(), true);
		useChatStore.setState(useChatStore.getInitialState(), true);
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		vi.spyOn(wikiApi, "getWikiPage").mockImplementation(async (path) => ({
			path,
			content: `---\ntitle: Page ${path}\ntype: entity\n---\nBody content for ${path}`,
		}));
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("starts with all reviews collapsed, enforces single-expanded accordion, hides empty categories, and supports sort & filter", () => {
		renderWithTooltipProvider(<ReviewView reviews={SAMPLE_REVIEWS} onOpenPage={vi.fn()} />);

		// All reviews start collapsed by default, ordered newest first (rev-2, rev-1, rev-3).
		const articles = screen.getAllByRole("article");
		expect(articles).toHaveLength(3);
		expect(articles.map((el) => el.dataset.reviewId)).toEqual(["rev-2", "rev-1", "rev-3"]);
		expect(articles.every((el) => el.dataset.expanded === "false")).toBe(true);

		// Zero-count types (suggestion, confirm) are hidden from the filter bar.
		const filterNav = screen.getByRole("navigation");
		expect(within(filterNav).queryByText("优化建议")).toBeNull();
		expect(within(filterNav).queryByText("待确认")).toBeNull();
		expect(within(filterNav).getByText("重复条目")).toBeTruthy();

		// Clicking rev-2 expands it; clicking rev-1 switches expansion and collapses rev-2.
		fireEvent.click(within(articles[0]).getByRole("button", { expanded: false }));
		expect(articles[0].dataset.expanded).toBe("true");
		fireEvent.click(within(articles[1]).getByRole("button", { expanded: false }));
		expect(articles[1].dataset.expanded).toBe("true");
		expect(articles[0].dataset.expanded).toBe("false");

		// Related page cards use bundled FileTypeIcon badges (/tab-icons/md.svg) and show resolved titles.
		expect(articles[1].querySelectorAll('img.inno-file-type-icon[src="/tab-icons/md.svg"]')).toHaveLength(2);
		expect(within(articles[1]).getByText("二年级下册期中测试卷")).toBeTruthy();
		expect(within(articles[1]).getByText("期中测试卷（含答案）")).toBeTruthy();
		expect(within(articles[1]).getByRole("button", { name: /对照查看/ })).toBeTruthy();

		// Toggle source path visibility.
		const sourceBtn = within(articles[1]).getByRole("button", { name: /二年级数学期中分析\.md/ });
		expect(within(articles[1]).queryByText("raw/uploads/2026-10-11-二年级数学期中分析-f946c7.md")).toBeNull();
		fireEvent.click(sourceBtn);
		expect(within(articles[1]).getByText("raw/uploads/2026-10-11-二年级数学期中分析-f946c7.md")).toBeTruthy();

		// Toggle sort order to oldest first; all items remain collapsed.
		fireEvent.click(screen.getByRole("button", { name: /最新优先/ }));
		const reordered = screen.getAllByRole("article");
		expect(reordered[0].dataset.reviewId).toBe("rev-3");
		expect(reordered.every((el) => el.dataset.expanded === "false")).toBe(true);
	});

	it("portals filters into headerCenterHost and compact single-row controls into headerActionsHost", () => {
		const centerHost = document.createElement("div");
		const actionsHost = document.createElement("div");
		document.body.append(centerHost, actionsHost);
		try {
			renderWithTooltipProvider(
				<ReviewView
					reviews={SAMPLE_REVIEWS}
					headerCenterHost={centerHost}
					headerActionsHost={actionsHost}
					onOpenPage={vi.fn()}
				/>,
			);

			// Wide inline filter bar stays hidden below the breakpoint (never wraps to row 2).
			const filterNav = within(centerHost).getByRole("navigation");
			expect(filterNav.className).toContain("hidden");
			expect(filterNav.className).toContain("flex-nowrap");
			expect(filterNav.className).not.toContain("basis-full");

			// Compact Popover filter trigger lives inside the single-row actions strip.
			const compactTrigger = within(actionsHost).getByRole("button", { name: "筛选" });
			expect(compactTrigger.className).toContain("hidden");
			fireEvent.click(compactTrigger);
			const menuDialog = screen.getByRole("dialog");
			const selectedAll = within(menuDialog).getByRole("button", { name: /全部/ });
			expect(selectedAll.className).not.toContain("bg-[var(--inno-surface-muted)]");
			expect(selectedAll.className).not.toContain("font-medium");
			fireEvent.click(within(menuDialog).getByRole("button", { name: /内容冲突/ }));
			expect(screen.getAllByRole("article")).toHaveLength(1);
			expect(within(actionsHost).getByRole("button", { name: /内容冲突 1/ })).toBeTruthy();

			// Reset back to all via compact filter popover.
			fireEvent.click(within(actionsHost).getByRole("button", { name: /内容冲突 1/ }));
			fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /全部/ }));
			expect(screen.getAllByRole("article")).toHaveLength(3);

			expect(within(actionsHost).getByRole("button", { name: /最新优先/ })).toBeTruthy();
			const searchInput = within(actionsHost).getByPlaceholderText("搜索待审阅…");
			fireEvent.change(searchInput, { target: { value: "不存在的条目" } });
			expect(screen.getByText("当前筛选条件下暂无待审阅事项。")).toBeTruthy();

			fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
			expect(screen.getAllByRole("article")).toHaveLength(3);
		} finally {
			centerHost.remove();
			actionsHost.remove();
		}
	});

	it("opens in-place page preview and side-by-side compare dialogs", async () => {
		const onOpenPage = vi.fn();
		renderWithTooltipProvider(<ReviewView reviews={SAMPLE_REVIEWS} onOpenPage={onOpenPage} />);

		// Expand rev-1 which has 2 related pages.
		const rev1Article = screen.getAllByRole("article")[1];
		fireEvent.click(within(rev1Article).getByRole("button", { expanded: false }));

		// Open single page preview dialog.
		fireEvent.click(within(rev1Article).getByRole("button", { name: /二年级下册期中测试卷/ }));
		const previewDialog = await screen.findByRole("dialog", { name: "页面预览" });
		expect(await within(previewDialog).findByText("Body content for wiki/entities/midterm-exam.md")).toBeTruthy();

		// Jump to full notebook page from preview footer.
		fireEvent.click(within(previewDialog).getByRole("button", { name: /在笔记本中查看/ }));
		expect(onOpenPage).toHaveBeenCalledWith("wiki/entities/midterm-exam.md");
		await waitFor(() => {
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		// Open side-by-side compare dialog and confirm both panes render.
		fireEvent.click(within(rev1Article).getByRole("button", { name: /对照查看/ }));
		const compareDialog = await screen.findByRole("dialog", { name: "对照相关页面" });
		expect(await within(compareDialog).findByText("Body content for wiki/entities/midterm-exam.md")).toBeTruthy();
		expect(await within(compareDialog).findByText("Body content for wiki/sources/midterm-answers-7d10d0.md")).toBeTruthy();
	});

	it("opens keyword search dialog with preview navigation and sidebar filter fallback", async () => {
		renderWithTooltipProvider(<ReviewView reviews={SAMPLE_REVIEWS} onOpenPage={vi.fn()} />);
		const rev1Article = screen.getAllByRole("article")[1];
		fireEvent.click(within(rev1Article).getByRole("button", { expanded: false }));

		fireEvent.click(within(rev1Article).getByRole("button", { name: "表内除法" }));
		const keywordDialog = await screen.findByRole("dialog", { name: "搜索笔记 · 表内除法" });
		expect(keywordDialog.querySelector('img.inno-file-type-icon[src="/tab-icons/md.svg"]')).not.toBeNull();
		expect(within(keywordDialog).getByText("二年级下册期中测试卷")).toBeTruthy();

		// Drill down into page preview and return to keyword results.
		fireEvent.click(within(keywordDialog).getByRole("button", { name: /二年级下册期中测试卷/ }));
		const pageDialog = await screen.findByRole("dialog", { name: "页面预览" });
		fireEvent.click(within(pageDialog).getByRole("button", { name: /返回搜索结果/ }));
		const backDialog = await screen.findByRole("dialog", { name: "搜索笔记 · 表内除法" });

		// Apply keyword to sidebar filter.
		fireEvent.click(within(backDialog).getByRole("button", { name: /在侧栏筛选/ }));
		expect(useNotebookStore.getState().searchQuery).toBe("表内除法");
	});

	it("supports keyboard stepping with ArrowDown/ArrowUp/Escape and sends localized chat prompt", async () => {
		const sendMock = vi.fn<(text: string) => Promise<void>>(async () => undefined);
		const setPageMock = vi.fn();
		useSessionsStore.setState({ currentSessionId: "sess-1" });
		useChatStore.setState({ isSending: false, send: sendMock });
		useAppStore.setState({ setPage: setPageMock });

		renderWithTooltipProvider(<ReviewView reviews={SAMPLE_REVIEWS} onOpenPage={vi.fn()} />);

		// First ArrowDown expands index 0 (rev-2); second ArrowDown steps to index 1 (rev-1).
		fireEvent.keyDown(window, { key: "ArrowDown" });
		const articles = screen.getAllByRole("article");
		expect(articles[0].dataset.expanded).toBe("true");
		fireEvent.keyDown(window, { key: "ArrowDown" });
		expect(articles[1].dataset.expanded).toBe("true");
		expect(articles[0].dataset.expanded).toBe("false");

		// Footer buttons are ordered secondary-left ("保留"), primary-right ("合并").
		const footer = articles[1].querySelector("footer")!;
		const footerButtons = within(footer).getAllByRole("button");
		expect(footerButtons.map((btn) => btn.textContent?.trim())).toEqual(["保留", "合并"]);

		// Trigger primary action -> switches to chat & sends prompt.
		fireEvent.click(footerButtons[1]);
		await waitFor(() => {
			expect(sendMock).toHaveBeenCalledTimes(1);
		});
		expect(setPageMock).toHaveBeenCalledWith("chat");
		expect(sendMock.mock.calls[0]?.[0]).toContain("合并");
		expect(within(footer).getByText("已发送至对话处理")).toBeTruthy();

		// Escape collapses active review row.
		fireEvent.keyDown(window, { key: "Escape" });
		expect(articles[1].dataset.expanded).toBe("false");
	});
});
