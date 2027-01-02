/**
 * Tests for the office_* agent tools. The UNO sidecar is mocked; these tests
 * cover path guarding, argument validation and the save-on-success policy.
 */

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const callMock = vi.fn();
const renderMock = vi.fn();

vi.mock("../office/pdf-render.js", () => ({ renderPdfToPngs: (...args: unknown[]) => renderMock(...args) }));

vi.mock("../office/uno-sidecar.js", () => ({
	getUnoSidecar: () => ({ call: callMock }),
}));

vi.mock("../office/engine-locator.js", () => ({
	getOfficeEngine: async () => ({
		path: "/fake/soffice",
		fingerprint: "/fake/soffice\x00LibreOffice 26.8.1.1 test\x00123:456",
		version: "LibreOffice 26.8.1.1 test",
	}),
}));

import { createOfficeTools } from "./office-tools.js";

let workspace: string;
let tools: ReturnType<typeof createOfficeTools>;

function toolByName(name: string) {
	const tool = tools.find((t) => t.name === name);
	if (!tool) throw new Error(`tool ${name} not registered`);
	return tool;
}

async function run(name: string, params: Record<string, unknown>) {
	return toolByName(name).execute(
		"call-1",
		params,
		undefined as never,
		undefined as never,
		{ cwd: workspace } as never,
	);
}

function textOf(result: Awaited<ReturnType<typeof run>>): string {
	return (result.content[0] as { text: string }).text;
}

beforeEach(() => {
	workspace = mkdtempSync(join(tmpdir(), "office-tools-"));
	callMock.mockReset();
	renderMock.mockReset();
	tools = createOfficeTools(() => workspace);
});

afterEach(() => {
	rmSync(workspace, { recursive: true, force: true });
});

async function openOwned() {
	callMock.mockResolvedValueOnce({ ok: true, result: { docId: "d1", kind: "doc", path: join(workspace, "report.docx") } });
	callMock.mockResolvedValueOnce({ ok: true, result: { kind: "doc", paragraphs: [] } });
	await run("office_open_document", { path: "report.docx" });
	callMock.mockClear();
}

describe("office tools", () => {
	it("registers the six-tool surface", () => {
		expect(tools.map((t) => t.name)).toEqual([
			"office_engine_status",
			"office_create_document",
			"office_open_document",
			"office_edit_document",
			"office_render_document",
			"office_close_document",
		]);
	});

	it("create_document validates format-specific payloads", async () => {
		const bad1 = await run("office_create_document", { path: "a.docx" });
		expect(textOf(bad1)).toContain("html");
		const bad2 = await run("office_create_document", { path: "a.pptx" });
		expect(textOf(bad2)).toContain("slides");
		const bad3 = await run("office_create_document", { path: "a.xlsx" });
		expect(textOf(bad3)).toContain("sheets");
		const bad4 = await run("office_create_document", { path: "a.txt", html: "<p>x</p>" });
		expect(textOf(bad4)).toContain("不支持");
		expect(callMock).not.toHaveBeenCalled();
	});

	it("create_document passes a constrained spec to the engine", async () => {
		callMock.mockResolvedValueOnce({ ok: true, result: { created: "/ws/deck.pptx", kind: "slide" } });
		const res = await run("office_create_document", {
			path: "deck.pptx",
			accent: "#FF0000",
			slides: [{ layout: "title", title: "T" }],
		});
		expect(textOf(res)).toContain("已生成 slide 文档");
		expect(textOf(res)).not.toContain("office_render_document");
		expect(callMock).toHaveBeenCalledTimes(1);
		expect(callMock).toHaveBeenCalledWith("create", {
			path: join(workspace, "deck.pptx"),
			spec: { slides: [{ layout: "title", title: "T" }], accent: "#FF0000" },
		});
	});

	it("create_document rejects targets outside the workspace", async () => {
		const res = await run("office_create_document", { path: "/tmp/x.docx", html: "<p>x</p>" });
		expect(textOf(res)).toContain("已拒绝");
		expect(callMock).not.toHaveBeenCalled();
	});

	it("reports engine availability", async () => {
		const res = await run("office_engine_status", {});
		expect(textOf(res)).toContain("LibreOffice 可用");
		expect((res.details as { available: boolean }).available).toBe(true);
		expect((res.details as { sofficePath: string }).sofficePath).toBe("/fake/soffice");
	});

	it("rejects paths outside the workspace before touching the engine", async () => {
		const res = await run("office_open_document", { path: "/etc/passwd" });
		expect(textOf(res)).toContain("已拒绝");
		expect(callMock).not.toHaveBeenCalled();
	});

	it("opens a workspace document and returns the outline", async () => {
		writeFileSync(join(workspace, "a.docx"), "fake");
		callMock
			.mockResolvedValueOnce({ ok: true, result: { docId: "d1", kind: "doc", path: "a.docx" } })
			.mockResolvedValueOnce({ ok: true, result: { paragraphCount: 3, paragraphs: [] } });
		const res = await run("office_open_document", { path: "a.docx" });
		expect(textOf(res)).toContain("docId: d1");
		expect((res.details as { kind: string }).kind).toBe("doc");
		expect(callMock).toHaveBeenCalledTimes(2);
	});

	it("truncates both content text and details.outline when exceeding maxOutlineChars", async () => {
		writeFileSync(join(workspace, "big.docx"), "fake");
		const bigParagraphs = Array.from({ length: 300 }, (_, i) => ({ index: i, text: `P${i} ${"x".repeat(120)}` }));
		callMock
			.mockResolvedValueOnce({ ok: true, result: { docId: "big-1", kind: "doc", path: "big.docx" } })
			.mockResolvedValueOnce({ ok: true, result: { paragraphs: bigParagraphs } });
		const res = await run("office_open_document", { path: "big.docx", maxOutlineChars: 1200 });
		expect(textOf(res)).toContain("大纲已截断");
		const outlineDetail = (res.details as { outline: { truncated?: boolean; preview?: string } }).outline;
		expect(outlineDetail.truncated).toBe(true);
		expect(outlineDetail.preview!.length).toBeLessThanOrEqual(1200);
		expect(JSON.stringify(outlineDetail).length).toBeLessThan(2000);
	});

	it("closes the oldest open document handle when exceeding the handle cap", async () => {
		writeFileSync(join(workspace, "cap.docx"), "fake");
		for (let i = 0; i < 33; i++) {
			callMock
				.mockResolvedValueOnce({ ok: true, result: { docId: `doc-${i}`, kind: "doc", path: "cap.docx" } })
				.mockResolvedValueOnce({ ok: true, result: { paragraphs: [] } });
			if (i === 32) {
				callMock.mockResolvedValueOnce({ ok: true, result: { closed: "doc-0" } });
			}
			await run("office_open_document", { path: "cap.docx" });
		}
		expect(callMock).toHaveBeenCalledWith("close", { docId: "doc-0" });
	});

	it("rejects empty op batches", async () => {
		await openOwned();
		const res = await run("office_edit_document", { docId: "d1", ops: [] });
		expect(textOf(res)).toContain("ops 为空");
		expect(callMock).not.toHaveBeenCalled();
	});

	it("saves only when every op succeeds", async () => {
		await openOwned();
		callMock.mockResolvedValueOnce({
			ok: true,
			result: { results: [{ op: "replace_text", ok: true }] },
		}).mockResolvedValueOnce({ ok: true, result: { saved: "/ws/a.docx" } });
		const res = await run("office_edit_document", {
			docId: "d1",
			ops: [{ op: "replace_text", find: "a", replace: "b" }],
			save: true,
		});
		expect(textOf(res)).toContain("已保存");
		expect(callMock).toHaveBeenLastCalledWith("save", { docId: "d1" });
	});

	it("skips saving when any op failed", async () => {
		await openOwned();
		callMock.mockResolvedValueOnce({
			ok: true,
			result: {
				results: [
					{ op: "replace_text", ok: true },
					{ op: "set_paragraph", ok: false, error: "index out of range" },
				],
			},
		});
		const res = await run("office_edit_document", {
			docId: "d1",
			ops: [{ op: "replace_text" }, { op: "set_paragraph" }],
			save: true,
		});
		expect(textOf(res)).toContain("已跳过保存");
		expect(callMock).toHaveBeenCalledTimes(1);
	});

	it("save-as rejects paths outside the workspace", async () => {
		await openOwned();
		callMock.mockResolvedValueOnce({
			ok: true,
			result: { results: [{ op: "replace_text", ok: true }] },
		});
		const res = await run("office_edit_document", {
			docId: "d1",
			ops: [{ op: "replace_text", find: "a", replace: "b" }],
			saveAs: "/tmp/evil.docx",
		});
		expect(textOf(res)).toContain("已拒绝");
	});

	it("closes documents and surfaces engine errors as text", async () => {
		await openOwned();
		callMock.mockResolvedValueOnce({ ok: false, error: "unknown docId d9" });
		const res = await run("office_close_document", { docId: "d1" });
		expect(textOf(res)).toContain("unknown docId d9");
	});

	it("returns layout-check images inline and removes all temporary files without workspace output", async () => {
		let temporaryDir = "";
		callMock.mockImplementationOnce(async (_method, { outDir }) => {
			temporaryDir = outDir;
			writeFileSync(join(outDir, "report.pdf"), "pdf");
			return { ok: true, result: { output: join(outDir, "report.pdf") } };
		});
		renderMock.mockImplementationOnce(async (_pdf, outDir, options) => {
			expect(options).toMatchObject({ startPage: 3, maxPages: 5 });
			const path = join(outDir, "report-p3.png");
			writeFileSync(path, "page-image");
			return { paths: [path], totalPages: 8 };
		});
		const result = await run("office_render_document", { path: "report.docx", startPage: 3 });
		expect(result.content[1]).toEqual({ type: "image", data: Buffer.from("page-image").toString("base64"), mimeType: "image/png" });
		expect(result.details).toMatchObject({ mode: "check", renderedPages: 1, totalPages: 8, nextPage: 4 });
		expect(result.details).not.toHaveProperty("output");
		expect(textOf(result)).not.toContain(temporaryDir);
		expect(existsSync(temporaryDir)).toBe(false);
		expect(readdirSync(workspace)).toEqual([]);
	});

	it.each(["convert", "rasterize"])("cleans the check directory after %s fails", async (failure) => {
		let temporaryDir = "";
		callMock.mockImplementationOnce(async (_method, { outDir }) => {
			temporaryDir = outDir;
			writeFileSync(join(outDir, "report.pdf"), "partial");
			return failure === "convert" ? { ok: false, error: "conversion failed" } : { ok: true, result: { output: join(outDir, "report.pdf") } };
		});
		renderMock.mockRejectedValueOnce(new Error("rasterization failed"));
		const result = await run("office_render_document", { path: "report.docx" });
		expect(result.details).toHaveProperty("error");
		expect(existsSync(temporaryDir)).toBe(false);
		expect(readdirSync(workspace)).toEqual([]);
	});

	it("retains a PDF only for an explicit export", async () => {
		callMock.mockImplementationOnce(async (_method, { outDir }) => {
			writeFileSync(join(outDir, "report.pdf"), "pdf");
			return { ok: true, result: { output: join(outDir, "report.pdf") } };
		});
		const result = await run("office_render_document", { path: "report.docx", mode: "export" });
		expect(result.details).toEqual({ output: join(workspace, "report.pdf") });
		expect(existsSync(join(workspace, "report.pdf"))).toBe(true);
		expect(renderMock).not.toHaveBeenCalled();
	});

	it("keeps exported page images but removes the intermediate PDF", async () => {
		let temporaryDir = "";
		callMock.mockImplementationOnce(async (_method, { outDir }) => {
			temporaryDir = outDir;
			writeFileSync(join(outDir, "report.pdf"), "pdf");
			return { ok: true, result: { output: join(outDir, "report.pdf") } };
		});
		renderMock.mockImplementationOnce(async (_pdf, outDir) => {
			const path = join(outDir, "report-p1.png");
			writeFileSync(path, "image");
			return { paths: [path], totalPages: 1 };
		});
		const result = await run("office_render_document", { path: "report.docx", mode: "export", format: "png" });
		expect(result.details).toHaveProperty("pages", [join(workspace, "report-p1.png")]);
		expect(readdirSync(workspace)).toEqual(["report-p1.png"]);
		expect(existsSync(temporaryDir)).toBe(false);
	});
    it("rejects foreign handles before calling the shared sidecar", async () => {
        const result = await run("office_edit_document", { docId: "foreign", ops: [{ op: "set_cell", cell: "A1", value: "x" }], save: true });
        expect(result.details).toMatchObject({ error: "handle_rejected" });
        expect(callMock).not.toHaveBeenCalled();
    });
    it("rejects a previously owned handle after changing workspace", async () => {
        await openOwned();
        const original = workspace;
        workspace = join(workspace, "another-workspace");
        try {
            const result = await run("office_edit_document", { docId: "d1", ops: [{ op: "set_cell" }], save: true });
            expect(result.details).toMatchObject({ error: "handle_rejected" });
            expect(callMock).not.toHaveBeenCalled();
        } finally { workspace = original; }
    });
    it("rejects a save-as escape before making any edit", async () => {
        await openOwned();
        const result = await run("office_edit_document", { docId: "d1", ops: [{ op: "set_cell" }], saveAs: "/outside.xlsx" });
        expect(result.details).toMatchObject({ error: "path_rejected" });
        expect(callMock).not.toHaveBeenCalled();
    });

    it("marks all office_* tools deferred under the office namespace and truncates huge outlines", async () => {
        for (const tool of tools) {
            expect(tool.exposure).toBe("deferred");
            expect(tool.namespace?.name).toBe("office");
        }
        writeFileSync(join(workspace, "big.docx"), "fake");
        callMock
            .mockResolvedValueOnce({ ok: true, result: { docId: "d2", kind: "doc", path: "big.docx" } })
            .mockResolvedValueOnce({
                ok: true,
                result: { paragraphs: Array.from({ length: 200 }, (_, i) => ({ index: i, text: "L".repeat(60) })) },
            });
        const res = await run("office_open_document", { path: "big.docx", maxOutlineChars: 1200 });
        expect(textOf(res)).toContain("[大纲已截断");
        expect(res.details).toMatchObject({ docId: "d2", outlineTruncated: true });
    });

});
