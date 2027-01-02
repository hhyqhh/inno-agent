// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileCoverArt } from "./FileCoverArt.js";
import { clearFileThumbnailCache } from "./file-thumbnail.js";

const mocks = vi.hoisted(() => ({
	loadFileThumbnail: vi.fn(),
	getCachedFileThumbnail: vi.fn(),
}));

vi.mock("./file-thumbnail.js", async () => {
	const actual = await vi.importActual<typeof import("./file-thumbnail.js")>("./file-thumbnail.js");
	return {
		...actual,
		getCachedFileThumbnail: (...args: unknown[]) => mocks.getCachedFileThumbnail(...args),
		loadFileThumbnail: (...args: unknown[]) => mocks.loadFileThumbnail(...args),
	};
});

afterEach(() => {
	cleanup();
	clearFileThumbnailCache();
	vi.unstubAllGlobals();
});

describe("FileCoverArt", () => {
	beforeEach(() => {
		mocks.loadFileThumbnail.mockReset();
		mocks.getCachedFileThumbnail.mockReset().mockReturnValue(undefined);
	});

	it("renders a real thumbnail image for spreadsheets without any fake SVG chart", async () => {
		mocks.loadFileThumbnail.mockResolvedValue({
			kind: "image",
			src: "data:image/png;base64,REAL",
			source: "native",
			position: "left top",
		});
		const { container } = render(
			<FileCoverArt
				file={{ path: "scores.xlsx", name: "scores.xlsx", size: 33 * 1024, updatedAt: "2026-12-30T08:00:00Z" }}
				workspaceId="ws1"
			/>,
		);
		await waitFor(() => {
			const img = container.querySelector("img");
			expect(img?.getAttribute("src")).toBe("data:image/png;base64,REAL");
			expect(img?.getAttribute("decoding")).toBe("async");
		});
		expect(container.querySelector("svg")).toBeNull();
	});

	it("falls back to excerpt metadata when thumbnail returns excerpt, and to honest metadata on img error", async () => {
		mocks.loadFileThumbnail.mockResolvedValueOnce({
			kind: "excerpt",
			excerpt: "语文 · 数学 · 英语",
			meta: "工作表：期中成绩",
		});
		const { container, rerender } = render(
			<FileCoverArt file={{ path: "scores.xlsx", name: "scores.xlsx", size: 2048 }} workspaceId="ws1" />,
		);
		await waitFor(() => {
			expect(screen.getByText("工作表：期中成绩")).toBeTruthy();
			expect(screen.getByText("语文 · 数学 · 英语")).toBeTruthy();
		});
		expect(container.querySelector("svg")).toBeNull();

		// Img error on direct workspace image falls back to metadata card.
		rerender(<FileCoverArt file={{ path: "photo.png", name: "photo.png", size: 4096 }} workspaceId="ws1" />);
		const img = container.querySelector("img")!;
		expect(img).toBeTruthy();
		expect(img.getAttribute("decoding")).toBe("async");
		fireEvent.error(img);
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByText("photo")).toBeTruthy();
	});

	it("uses native thumbnail for raster images on desktop and falls back to workspace URL when unavailable", async () => {
		vi.stubGlobal("innoDesktop", { getWorkspaceFileThumbnail: vi.fn() });
		mocks.loadFileThumbnail.mockResolvedValueOnce({
			kind: "image",
			src: "data:image/png;base64,NATIVE_PHOTO",
			source: "native",
			position: "center",
		});
		const { container, rerender } = render(
			<FileCoverArt file={{ path: "shot.png", name: "shot.png", size: 4096 }} workspaceId="ws1" />,
		);
		await waitFor(() => {
			const img = container.querySelector("img");
			expect(img?.getAttribute("src")).toBe("data:image/png;base64,NATIVE_PHOTO");
			expect(img?.getAttribute("decoding")).toBe("async");
		});

		mocks.loadFileThumbnail.mockResolvedValueOnce({ kind: "empty" });
		rerender(<FileCoverArt file={{ path: "shot2.png", name: "shot2.png", size: 4096 }} workspaceId="ws1" />);
		await waitFor(() => {
			const img = container.querySelector("img");
			expect(img?.getAttribute("src")).toContain("shot2.png");
			expect(img?.getAttribute("decoding")).toBe("async");
		});
	});

	it("defers loading until the card enters the viewport when IntersectionObserver is present", async () => {
		let observerCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
		const disconnect = vi.fn();
		vi.stubGlobal("IntersectionObserver", class {
			constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
				observerCallback = cb;
			}
			observe() {}
			disconnect = disconnect;
		});
		mocks.loadFileThumbnail.mockResolvedValue({ kind: "empty" });

		render(<FileCoverArt file={{ path: "deck.pptx", name: "deck.pptx", size: 4096 }} workspaceId="ws1" />);
		expect(mocks.loadFileThumbnail).not.toHaveBeenCalled();

		observerCallback!([{ isIntersecting: true }]);
		await waitFor(() => expect(mocks.loadFileThumbnail).toHaveBeenCalledOnce());
		expect(disconnect).toHaveBeenCalled();
	});
});
