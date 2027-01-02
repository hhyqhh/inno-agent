import { describe, expect, it } from "vitest";
import { countTextLines, flattenWorkspaceFiles, isLargeTextPaste, workspacePendingUpload } from "../composer-utils.js";
import { computeVisibleAttachmentCount, projectAttachments } from "./attachment-strip-utils.js";

describe("attachment projection", () => {
	it("prioritizes failures and progress without mutating send order, and keeps same-name images distinct", () => {
		const files = ["a.pdf", "b.md", "c.ts", "d.pdf", "e.xlsx"].map(workspacePendingUpload);
		files[1].status = "uploading";
		files[2].status = files[4].status = "failed";
		const images = [7, 8].map((id) => ({ id, name: "image.png", previewUrl: "data:", data: "AAAA", mimeType: "image/png" }));
		const blocks = [{ id: 0, text: "  \r\n  heading \rbody" }, { id: 1, text: "  " }];
		const items = projectAttachments(files, images, blocks, new Map([["a.pdf", 0]]), "fallback");
		expect(items.map((item) => item.key)).toEqual([
			...[2, 4, 1, 0, 3].map((index) => `upload:${files[index].id}`), "image:7", "image:8", "paste:0", "paste:1",
		]);
		expect(items.map((item) => item.draggable)).toEqual([false, false, false, true, true, false, false, false, false]);
		expect(items[3]).toMatchObject({ bytes: 0, tint: "pink", uploadIndex: 0 });
		expect(items[4]).toMatchObject({ bytes: undefined });
		expect(items[5]).toMatchObject({ bytes: 3 });
		expect(items[7]).toMatchObject({ title: "heading", lineCount: 3 });
		expect(items[8]).toMatchObject({ title: "fallback" });
		expect(files.map((file) => file.fileName)).toEqual(["a.pdf", "b.md", "c.ts", "d.pdf", "e.xlsx"]);
	});

	it("shows only short unknown extensions and treats dotfiles as names", () => {
		const files = ["part.stl", "data.parquet", "log.tar.gz", "LICENSE", ".env", "book.pdf"].map(workspacePendingUpload);
		const items = projectAttachments(files, [], [], new Map(), "");
		expect(items.map((item) => item.kind === "upload" && item.unknownExtBadge))
			.toEqual(["STL", undefined, "GZ", undefined, undefined, undefined]);
	});

	it("preserves workspace sizes and respects the existing draft thresholds", () => {
		expect(flattenWorkspaceFiles({ type: "directory", children: [{ type: "file", name: "x", path: "x", size: 133 }] })[0].size).toBe(133);
		expect(countTextLines("a\rb\r\nc\nd")).toBe(4);
		expect(isLargeTextPaste("x".repeat(2000))).toBe(false);
		expect(isLargeTextPaste("x".repeat(2001))).toBe(true);
		expect(isLargeTextPaste("x\n".repeat(19))).toBe(false);
		expect(isLargeTextPaste("x\n".repeat(20))).toBe(true);
	});

	it.each([
		[0, 0, false, 0], [0, 3, false, 3], [0, 7, false, 4], [110, 7, false, 1],
		[291, 2, false, 2], [290, 2, false, 1], [343, 3, false, 1], [344, 3, false, 2],
		[320, 3, true, 2], [319, 3, true, 1], [900, 6, false, 6], [900, 7, false, 5],
	] as const)("fits width %i and %i entries (compact %s)", (containerWidth, totalCount, compact, expected) => {
		expect(computeVisibleAttachmentCount({ containerWidth, totalCount, compact })).toBe(expected);
	});
});
