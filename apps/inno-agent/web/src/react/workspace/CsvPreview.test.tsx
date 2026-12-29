// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CsvPreview } from "./WorkspacePreviewPanes.js";

describe("CsvPreview virtualization and column cap (P4)", () => {
	it("windows large CSV tables instead of mounting all rows and caps excessive columns", () => {
		const colCount = 120;
		const rowCount = 400;
		const header = Array.from({ length: colCount }, (_, c) => `col_${c}`).join(",");
		const body = Array.from({ length: rowCount }, (_, r) =>
			Array.from({ length: colCount }, (_, c) => `r${r}c${c}`).join(","),
		);
		const csv = [header, ...body].join("\n");

		const { container } = render(<CsvPreview name="big.csv" content={csv} />);
		// Header capped at 100 columns with visible truncation notice.
		expect(container.querySelectorAll("thead th")).toHaveLength(100);
		expect(screen.getByText(/100/)).toBeTruthy();
		// Windowed tbody mounts far fewer rows than the 400 total data rows.
		const renderedBodyRows = container.querySelectorAll("tbody tr");
		expect(renderedBodyRows.length).toBeGreaterThan(10);
		expect(renderedBodyRows.length).toBeLessThan(80);
	});
});
