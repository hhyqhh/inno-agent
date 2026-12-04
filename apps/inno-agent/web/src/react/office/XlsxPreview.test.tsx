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
		const rows: Array<Array<string | number>> = [["Name", "Score"]];
		for (let i = 1; i <= 2005; i += 1) {
			rows.push([`Row ${i}`, i]);
		}
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Data");
		XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Info"], ["Second Sheet"]]), "Summary");
		const bytes = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes })));
		const realSheetToHtml = XLSX.utils.sheet_to_html;
		const sheetToHtmlSpy = vi.spyOn(XLSX.utils, "sheet_to_html").mockImplementation((sheet, opts) => {
			const html = realSheetToHtml(sheet, opts);
			return html.replace("Row 1", '<script>alert(1)</script><img src="x" onerror="alert(2)">Row 1');
		});

		const { container } = render(<XlsxPreview file={file} />);
		await waitFor(() => expect(container.querySelector("table")).toBeTruthy());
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
		await waitFor(() => expect(container.textContent).toContain("Second Sheet"));
		expect(screen.queryByText(/2000/)).toBeNull();
	});
});
