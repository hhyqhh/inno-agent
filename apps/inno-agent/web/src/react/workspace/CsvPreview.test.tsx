// @vitest-environment jsdom
import { Profiler } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CsvPreview } from "./WorkspacePreviewPanes.js";

describe("CsvPreview virtualization and column cap (P4)", () => {
	afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

	it("skips renders for pixel scrolling within one row and updates when jumping to the end", () => {
		vi.stubGlobal("requestAnimationFrame", undefined);
		const commits = vi.fn();
		const csv = ["Heading", ...Array.from({ length: 500 }, (_, i) => `value ${i}`)].join("\n");
		const { container } = render(<Profiler id="csv" onRender={commits}><CsvPreview name="data.csv" content={csv} /></Profiler>);
		const viewport = container.querySelector<HTMLElement>(".workspace-scroll")!;
		commits.mockClear();
		for (const offset of [1, 2, 7, 20]) {
			viewport.scrollTop = offset;
			fireEvent.scroll(viewport);
		}
		expect(commits).not.toHaveBeenCalled();
		viewport.scrollTop = 14_000;
		fireEvent.scroll(viewport);
		expect(screen.getByText("value 499")).toBeTruthy();
		expect(screen.queryByText("value 0")).toBeNull();
	});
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
