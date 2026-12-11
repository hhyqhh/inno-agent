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
