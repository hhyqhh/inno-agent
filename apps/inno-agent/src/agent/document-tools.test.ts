import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";

const parser = vi.hoisted(() => ({
	parseDocument: vi.fn(),
	screenshotDocument: vi.fn(),
}));

vi.mock("../utils/document-parser.js", () => ({
	...parser,
	DocumentParseError: class DocumentParseError extends Error {},
}));

import { createDocumentTools } from "./document-tools.js";

describe("parse_document", () => {
	let workspaceDir: string;

	afterEach(() => {
		parser.parseDocument.mockReset();
		parser.screenshotDocument.mockReset();
		if (workspaceDir) rmSync(workspaceDir, { recursive: true, force: true });
	});

	it("resolves relative paths against the current session cwd", async () => {
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-document-tool-"));
		const filePath = join(workspaceDir, "paper.pdf");
		writeFileSync(filePath, "placeholder");
		parser.parseDocument.mockResolvedValue({ pageCount: 1, text: "parsed", pages: [{ pageNumber: 1, text: "parsed" }] });

		const tool = createDocumentTools()[0];
		const result = await tool.execute(
			"test-call",
			{ filePath: "paper.pdf" },
			undefined,
			undefined,
			{ cwd: workspaceDir } as never,
		);

		expect(parser.parseDocument).toHaveBeenCalledWith(filePath);
		expect(result.details).toMatchObject({ filePath });
		expect(result.content[0]).toMatchObject({ type: "text" });
	});

	it("blocks path traversal and absolute paths outside allowed directories", async () => {
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-document-tool-"));
		const secretDir = mkdtempSync(join(tmpdir(), "inno-document-secret-"));
		const secretPath = join(secretDir, "secret.pdf");
		writeFileSync(secretPath, "secret");
		try {
			const tool = createDocumentTools()[0];
			const absResult = await tool.execute("call-abs", { filePath: secretPath }, undefined, undefined, { cwd: workspaceDir } as never);
			const relResult = await tool.execute("call-rel", { filePath: "../secret.pdf" }, undefined, undefined, { cwd: workspaceDir } as never);

			expect(absResult.details).toMatchObject({ error: "path_outside_workspace" });
			expect(relResult.details).toMatchObject({ error: "path_outside_workspace" });
			expect(parser.parseDocument).not.toHaveBeenCalled();

			const allowedTool = createDocumentTools(() => [secretDir])[0];
			parser.parseDocument.mockResolvedValue({ pageCount: 1, text: "allowed", pages: [{ pageNumber: 1, text: "allowed" }] });
			const allowedResult = await allowedTool.execute("call-allowed", { filePath: secretPath }, undefined, undefined, { cwd: workspaceDir } as never);
			expect(parser.parseDocument).toHaveBeenCalledWith(secretPath);
			expect(allowedResult.details).toMatchObject({ pageCount: 1 });
		} finally {
			rmSync(secretDir, { recursive: true, force: true });
		}
	});

	it("avoids duplicating full text when includePageDetails=true and supports startPage/maxPages/maxChars pagination", async () => {
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-document-tool-"));
		const filePath = join(workspaceDir, "long.pdf");
		writeFileSync(filePath, "placeholder");
		const pages = [
			{ pageNumber: 1, text: "PAGE1_BODY" },
			{ pageNumber: 2, text: "PAGE2_BODY" },
			{ pageNumber: 3, text: "PAGE3_BODY" },
		];
		parser.parseDocument.mockResolvedValue({
			pageCount: 3,
			text: pages.map((p) => p.text).join("\n"),
			pages,
		});

		const tool = createDocumentTools()[0];
		const paged = await tool.execute(
			"call-paged",
			{ filePath: "long.pdf", includePageDetails: true, startPage: 2, maxPages: 1 },
			undefined,
			undefined,
			{ cwd: workspaceDir } as never,
		);
		const pagedText = (paged.content[0] as { text: string }).text;
		expect(pagedText).toContain("[第 2 页]\nPAGE2_BODY");
		expect(pagedText).not.toContain("PAGE1_BODY");
		expect(pagedText).not.toContain("PAGE3_BODY");
		// Page 2 body must appear exactly once (no duplicate merged full text).
		expect(pagedText.split("PAGE2_BODY").length - 1).toBe(1);
		expect(paged.details).toMatchObject({ nextPage: 3, startPage: 2, truncated: false });

		const bigText = "X".repeat(2000);
		parser.parseDocument.mockResolvedValue({
			pageCount: 1,
			text: bigText,
			pages: [{ pageNumber: 1, text: bigText }],
		});
		const capped = await tool.execute(
			"call-capped",
			{ filePath: "long.pdf", maxChars: 600 },
			undefined,
			undefined,
			{ cwd: workspaceDir } as never,
		);
		expect(capped.details).toMatchObject({ truncated: true, returnedChars: 600 });
		expect((capped.content[0] as { text: string }).text).toContain("[分页提示]");
	});

	it("bounds screenshot page counts and reports nextScreenshotPage", async () => {
		workspaceDir = mkdtempSync(join(tmpdir(), "inno-document-tool-"));
		const filePath = join(workspaceDir, "slides.pdf");
		writeFileSync(filePath, "placeholder");
		const pages = Array.from({ length: 12 }, (_, i) => ({ pageNumber: i + 1, text: `Slide ${i + 1}` }));
		parser.parseDocument.mockResolvedValue({
			pageCount: 12,
			text: pages.map((p) => p.text).join("\n"),
			pages,
		});
		parser.screenshotDocument.mockResolvedValue([
			{ pageNum: 1, imageBuffer: Buffer.from("png1") },
			{ pageNum: 2, imageBuffer: Buffer.from("png2") },
		]);

		const tool = createDocumentTools()[0];
		const res = await tool.execute(
			"call-shots",
			{ filePath: "slides.pdf", includeScreenshots: true, startPage: 1, maxPages: 2 },
			undefined,
			undefined,
			{ cwd: workspaceDir } as never,
		);
		expect(parser.screenshotDocument).toHaveBeenCalledWith(filePath, [1, 2]);
		expect(res.details).toMatchObject({ renderedScreenshots: 2, nextScreenshotPage: 3 });
	});
});
