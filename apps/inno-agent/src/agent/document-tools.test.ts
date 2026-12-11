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
});
