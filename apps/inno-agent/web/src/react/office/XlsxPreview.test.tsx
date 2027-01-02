import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import XlsxPreview from "./XlsxPreview.js";

const file: WorkspaceFileDetail = {
	path: "report.xlsx",
	name: "report.xlsx",
	kind: "office",
	format: "xlsx",
	mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	size: 128,
	updatedAt: "v1",
	url: "/api/workspace/raw?path=report.xlsx",
};

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("XlsxPreview", () => {
	it("retains the selected sheet and scroll on refresh but fetches a new version of the same path", async () => {
		const workbook = (cell: string) => {
			const wb = XLSX.utils.book_new();
			XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Cover"]]), "Intro");
			XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[cell]]), "Report");
			return XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
		};
		const fetch = vi.fn().mockResolvedValueOnce({ ok: true, arrayBuffer: async () => workbook("Initial") })
			.mockResolvedValueOnce({ ok: true, arrayBuffer: async () => workbook("Updated") });
		vi.stubGlobal("fetch", fetch);
		const view = render(<XlsxPreview file={file} />);
		fireEvent.click(await screen.findByRole("button", { name: "Report" }));
		const scroll = view.container.querySelector<HTMLElement>(".workspace-scroll")!;
		scroll.scrollLeft = 120;
		view.rerender(<XlsxPreview file={{ ...file }} />);
		expect(fetch).toHaveBeenCalledOnce();
		expect(screen.getByText("Initial")).toBeTruthy();
		view.rerender(<XlsxPreview file={{ ...file, updatedAt: "v2" }} />);
		await screen.findByText("Updated");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(view.container.querySelector<HTMLElement>(".workspace-scroll")!.scrollLeft).toBe(120);
	});

	it("keeps stable columns in a virtual sheet and exposes the full text of multiline cells", async () => {
		const wb = XLSX.utils.book_new();
		const note = "First line\nSecond line\n" + "Long note ".repeat(50);
		const sheet = XLSX.utils.aoa_to_sheet([["Heading", "Note"], ["Entry", note]]);
		XLSX.utils.sheet_add_aoa(sheet, [["Last row", "Short"]], { origin: "A150" });
		XLSX.utils.book_append_sheet(wb, sheet, "Data");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes })));
		const { container } = render(<XlsxPreview file={file} />);
		await screen.findByText("Heading");
		const cols = Array.from(container.querySelectorAll("col"), (col) => col.style.width);
		expect(cols.length).toBe(2);
		const cell = container.querySelector<HTMLElement>("td#sjs-B2")!;
		expect(cell.querySelector("br")).toBeNull();
		expect(cell.textContent).toBe(note);
		expect(cell.tabIndex).toBe(0);
		cell.focus();
		fireEvent.keyDown(cell, { key: "Enter" });
		expect((await screen.findByRole("dialog")).textContent).toBe(note);
		fireEvent.keyDown(document, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		fireEvent.click(cell);
		expect((await screen.findByRole("dialog")).textContent).toBe(note);
		const scroll = container.querySelector<HTMLElement>(".workspace-scroll")!;
		scroll.scrollTop = 4500;
		fireEvent.scroll(scroll);
		await screen.findByText("Last row");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(Array.from(container.querySelectorAll("col"), (col) => col.style.width)).toEqual(cols);
	});

	it("bounds sheet conversion and mounted rows while keeping the header and last cells accessible", async () => {
		const wb = XLSX.utils.book_new();
		const sheet = XLSX.utils.aoa_to_sheet([]);
		XLSX.utils.sheet_add_aoa(sheet, [["Heading", "Second column"]], { origin: "B4" });
		XLSX.utils.sheet_add_aoa(sheet, [["Last row", 2000]], { origin: "B2003" });
		sheet["!ref"] = "B4:C2003";
		XLSX.utils.book_append_sheet(wb, sheet, "Data");
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Small sheet"]]), "Other");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes })));
		const convert = vi.spyOn(XLSX.utils, "sheet_to_html");

		const { container } = render(<XlsxPreview file={file} />);
		await screen.findByText("Heading", {}, { timeout: 4000 });
		const viewport = container.querySelector<HTMLElement>(".workspace-scroll")!;
		expect(container.querySelectorAll("tr").length).toBeLessThan(100);
		expect(screen.queryByText("Last row")).toBeNull();
		const initialConversions = convert.mock.calls.length;
		const header = screen.getByText("Heading");
		viewport.scrollTop = 60_000;
		fireEvent.scroll(viewport);
		await screen.findByText("Last row");
		expect(screen.getByText("Heading")).toBe(header);
		expect(convert.mock.calls.length).toBeGreaterThan(initialConversions);
		expect(container.querySelectorAll("tr").length).toBeLessThan(100);
		for (const [target] of convert.mock.calls) {
			const range = XLSX.utils.decode_range(target["!ref"]!);
			expect(range.e.r - range.s.r).toBeLessThan(100);
		}

		fireEvent.click(screen.getByRole("button", { name: "Other" }));
		expect(screen.getByText("Small sheet")).toBeTruthy();
		expect(container.querySelector<HTMLElement>(".workspace-scroll")!.scrollTop).toBe(0);
	});

	it("preserves merges that span window boundaries", async () => {
		const wb = XLSX.utils.book_new();
		const sheet = XLSX.utils.aoa_to_sheet([["Header", "Second"], ["Merged", "Unmerged"]]);
		XLSX.utils.sheet_add_aoa(sheet, [["End"]], { origin: "A150" });
		sheet["!merges"] = [XLSX.utils.decode_range("A2:A18")];
		XLSX.utils.book_append_sheet(wb, sheet, "Data");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes })));
		render(<XlsxPreview file={file} />);
		expect((await screen.findByText("Merged")).getAttribute("rowspan")).toBe("17");
		expect(screen.getByText("Unmerged")).toBeTruthy();
	});

	it("renders workbook sheets, switches tabs, shows truncation banner, and sanitizes sheet HTML", async () => {
		const wb = XLSX.utils.book_new();
		// Build a sparse 2005-row sheet so MAX_ROWS truncation is exercised without serializing/parsing 4000+ dense XML cells.
		const sheet = XLSX.utils.aoa_to_sheet([
			["Name", "Score"],
			["Row 1", 1],
		]);
		XLSX.utils.sheet_add_aoa(sheet, [["Row 2005", 2005]], { origin: "A2006" });
		XLSX.utils.book_append_sheet(wb, sheet, "Data");
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Info"], ["Second Sheet"]]), "Summary");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes })));
		const realSheetToHtml = XLSX.utils.sheet_to_html;
		const sheetToHtmlSpy = vi.spyOn(XLSX.utils, "sheet_to_html").mockImplementation((targetSheet, opts) => {
			const html = realSheetToHtml(targetSheet, opts);
			return html.replace("Row 1", '<script>alert(1)</script><img src="x" onerror="alert(2)">Row 1');
		});

		const { container } = render(<XlsxPreview file={file} />);
		await waitFor(() => expect(container.querySelector("table")).toBeTruthy(), { timeout: 4000 });
		expect(sheetToHtmlSpy).toHaveBeenCalled();

		// Truncation notice rendered cleanly without setState during useMemo.
		expect(screen.getByText(/2000/)).toBeTruthy();

		// XSS payload stripped from DOM while safe cell text stays intact.
		expect(container.querySelector("script")).toBeNull();
		expect(container.querySelector("img")).toBeNull();
		expect(container.textContent).not.toContain("alert(1)");
		expect(container.textContent).toContain("Row 1");

		// Switching to the smaller sheet clears the truncation notice.
		fireEvent.click(screen.getByRole("button", { name: "Summary" }));
		await waitFor(() => expect(container.textContent).toContain("Second Sheet"), { timeout: 4000 });
		expect(screen.queryByText(/2000/)).toBeNull();
	});

	it("renders the table even when workbook computation completes before loading clears", async () => {
		const wb = XLSX.utils.book_new();
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Col"], ["Visible"]]), "Sheet1");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

		let resolveBuffer!: (value: ArrayBuffer) => void;
		const bufferPromise = new Promise<ArrayBuffer>((resolve) => { resolveBuffer = resolve; });
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			arrayBuffer: () => bufferPromise,
		})));

		const { container } = render(<XlsxPreview file={file} />);
		expect(container.querySelector("table")).toBeNull();
		resolveBuffer(bytes);
		await waitFor(() => expect(container.querySelector("table")?.textContent).toContain("Visible"), { timeout: 4000 });
	});
});
