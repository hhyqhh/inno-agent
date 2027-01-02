import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import * as XLSX from "xlsx";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { apiRawFetch } from "../../api/client.js";
import { triggerDownload } from "../../api/workspace.js";
import { sanitizeTableHtml } from "../../utils/sanitize-markup.js";
import { cn, Popover, PopoverAnchor, PopoverContent, WorkingLogo } from "../ui/index.js";
import { useVirtualListWindow } from "../workspace/useVirtualListWindow.js";

/** Cap rendered rows and columns per sheet to avoid blowing up the DOM on huge sheets. */
const MAX_ROWS = 2000;
const MAX_COLS = 100;
const ROW_HEIGHT = 30;
const ROWS_PER_GROUP = 8;
const WINDOW_THRESHOLD = 80;

function estimateCellWidth(text: string) {
	return 28 + text.slice(0, 48).replace(/[^\x00-\xff]/g, "xx").length * 7;
}

// Auto table layout would recalculate column widths every time a long value
// scrolled out, clamping horizontal scroll. Sample a bounded set of values
// once per sheet, including its heading, first records and final record.
function sampleColumnWidths(sheet: XLSX.WorkSheet, origin: XLSX.CellAddress, rows: number, columns: number) {
	const samples = Array.from({ length: 32 }, (_, i) => i < 8 ? i : Math.round((rows - 1) * (i - 7) / 24));
	return Array.from({ length: columns }, (_, col) => {
		const letter = XLSX.utils.encode_col(origin.c + col);
		let width = 104;
		for (const offset of samples) {
			const cell = sheet[letter + (origin.r + offset + 1)] as XLSX.CellObject | undefined;
			if (!cell) continue;
			width = Math.max(width, estimateCellWidth(String(cell.w ?? cell.v ?? "")));
			if (width >= 320) return 320;
		}
		return width;
	});
}

function sheetWindow(sheet: XLSX.WorkSheet) {
	const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1");
	const totalRows = range.e.r - range.s.r + 1;
	const totalColumns = range.e.c - range.s.c + 1;
	const rows = sheet["!ref"] ? Math.min(totalRows, MAX_ROWS) : 0;
	const columns = Math.min(totalColumns, MAX_COLS);
	const truncated = totalRows > MAX_ROWS || totalColumns > MAX_COLS;

	// A rowspan cannot cross <tbody> boundaries. Join only the groups touched
	// by the merge so an isolated merged title doesn't disable windowing.
	const joined = new Set<number>();
	for (const merge of sheet["!merges"] ?? []) {
		if (merge.e.c < range.s.c || merge.s.c >= range.s.c + columns) continue;
		const start = Math.max(0, merge.s.r - range.s.r);
		const end = Math.min(rows - 1, merge.e.r - range.s.r);
		for (let i = Math.floor(start / ROWS_PER_GROUP) + 1; i * ROWS_PER_GROUP <= end; i++) {
			joined.add(i * ROWS_PER_GROUP);
		}
	}
	const groups = [];
	let start = 0;
	for (let end = ROWS_PER_GROUP; start < rows; end += ROWS_PER_GROUP) {
		if (joined.has(end)) continue;
		const limit = Math.min(end, rows);
		const ref = XLSX.utils.encode_range(
			{ r: range.s.r + start, c: range.s.c },
			{ r: range.s.r + limit - 1, c: range.s.c + columns - 1 },
		);
		groups.push({ start, end: limit, ref });
		start = limit;
	}
	const widths = rows > WINDOW_THRESHOLD ? sampleColumnWidths(sheet, range.s, rows, columns) : null;
	return { groups, rows, columns, truncated, widths };
}

const SheetRows = memo(function SheetRows({ sheet, range, widths }: { sheet: XLSX.WorkSheet; range: string; widths: number[] | null }) {
	// SheetJS reads cells by address. Overlay the range, never copy a whole
	// workbook or mutate its range while React renders another window.
	const view: XLSX.WorkSheet = Object.create(sheet);
	view["!ref"] = range;
	const html = sanitizeTableHtml(XLSX.utils.sheet_to_html(view), { rowsOnly: true });
	const ref = useRef<HTMLTableSectionElement>(null);
	useEffect(() => {
		if (!widths || !ref.current) return;
		// Add keyboard access only to likely overflow cells in newly mounted
		// groups. Measuring every cell's scrollWidth would force table layout.
		for (const row of ref.current.rows) {
			for (const cell of row.cells) {
				const text = cell.textContent ?? "";
				if (text.includes("\n") || estimateCellWidth(text) > widths[cell.cellIndex]) {
					cell.tabIndex = 0;
					cell.setAttribute("aria-haspopup", "dialog");
				}
			}
		}
	}, [widths, html]);
	// HTML serialization normalizes SheetJS's line breaks to <br>. Keep
	// newlines in the text for the expanded view without growing a fixed row.
	return <tbody ref={ref} dangerouslySetInnerHTML={{ __html: widths ? html.replaceAll("<br>", "\n") : html }} />;
});

function SheetTable({ sheet }: { sheet: XLSX.WorkSheet }) {
	const { t } = useTranslation();
	const { groups, rows, columns, truncated, widths } = useMemo(() => sheetWindow(sheet), [sheet]);
	const win = useVirtualListWindow(rows, ROW_HEIGHT, ROWS_PER_GROUP, WINDOW_THRESHOLD);
	const [detail, setDetail] = useState<HTMLTableCellElement | null>(null);
	useEffect(() => { setDetail(null); }, [sheet]);
	const [first, ...rest] = groups;
	const visible = rest.filter(({ start, end }) => start < win.endIndex && end > win.startIndex);
	const gapBefore = (visible[0]?.start ?? first?.end ?? 0) - (first?.end ?? 0);
	const gapAfter = rows - (visible.at(-1)?.end ?? first?.end ?? 0);
	const spacer = (count: number) => count > 0 ? (
		<tbody aria-hidden="true"><tr><td colSpan={columns} style={{ height: count * ROW_HEIGHT, padding: 0, border: 0 }} /></tr></tbody>
	) : null;
	return (
		<>
			{truncated ? (
				<div className="shrink-0 bg-[var(--inno-warning-bg)] px-3 py-1 text-xs text-[var(--inno-warning)]">
					{t("preview.xlsxLargeSheetWarning", "Large sheet — showing first {{n}} rows", { n: MAX_ROWS })}
				</div>
			) : null}
			<div ref={win.scrollRef} className="workspace-scroll flex-1 overflow-auto p-3" onScroll={detail ? () => setDetail(null) : undefined}>
				<table
					className={cn(
						"border-collapse text-inno-text [&_td]:border [&_td]:border-inno-border [&_td]:px-3 [&_td]:py-1.5 [&_td]:text-xs [&_td]:text-left [&_td]:whitespace-nowrap",
						"[&>tbody:first-of-type>tr:first-child>td]:sticky [&>tbody:first-of-type>tr:first-child>td]:top-0 [&>tbody:first-of-type>tr:first-child>td]:bg-inno-surface-muted [&>tbody:first-of-type>tr:first-child>td]:font-medium",
						widths && "table-fixed [&_td]:truncate [&_tr]:h-[var(--sheet-row-height)] [&_td:focus-visible]:outline-2 [&_td:focus-visible]:-outline-offset-2 [&_td:focus-visible]:outline-inno-accent",
					)}
					style={widths ? { width: widths.reduce((sum, width) => sum + width, 0), "--sheet-row-height": `${ROW_HEIGHT}px` } as React.CSSProperties : undefined}
					onClick={(event) => {
						if (!widths || !(event.target instanceof Element) || window.getSelection()?.isCollapsed === false) return;
						const cell = event.target.closest("td");
						if (cell && (cell.textContent?.includes("\n") || cell.scrollWidth > cell.clientWidth)) setDetail(cell);
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter" && event.key !== " ") return;
						if (!(event.target instanceof HTMLTableCellElement) || event.target.tabIndex !== 0) return;
						event.preventDefault();
						setDetail(event.target);
					}}
				>
					{widths ? <colgroup>{widths.map((width, i) => <col key={i} style={{ width }} />)}</colgroup> : null}
					{first ? <SheetRows sheet={sheet} range={first.ref} widths={widths} /> : null}
					{spacer(gapBefore)}
					{visible.map((group) => <SheetRows key={group.start} sheet={sheet} range={group.ref} widths={widths} />)}
					{spacer(gapAfter)}
				</table>
			</div>
			{detail ? (
				<Popover open onOpenChange={(open) => { if (!open) setDetail(null); }}>
					<PopoverAnchor virtualRef={{ current: detail }} />
					<PopoverContent
						aria-label={detail.id}
						onEscapeKeyDown={() => detail.focus({ preventScroll: true })}
						className="workspace-scroll max-h-[min(50vh,360px)] overflow-auto whitespace-pre-wrap break-words p-3 text-sm select-text"
					>
						{detail.textContent}
					</PopoverContent>
				</Popover>
			) : null}
		</>
	);
}

/**
 * Render a .xlsx workbook as HTML tables (client-side via SheetJS, no
 * LibreOffice). Multiple sheets get a tab strip.
 */
export default function XlsxPreview({ file }: { file: WorkspaceFileDetail }) {
	return <WorkbookPreview key={file.url} file={file} />;
}

function WorkbookPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
	const [selected, setSelected] = useState<string>();
	const [error, setError] = useState("");

	useEffect(() => {
		const url = file.url;
		if (!url) {
			setError(t("preview.xlsxFailed", "Failed to render spreadsheet"));
			return;
		}
		const controller = new AbortController();
		setError("");
		(async () => {
			try {
				const res = await apiRawFetch(url, { signal: controller.signal, cache: "no-cache" });
				if (!res.ok) throw new Error(res.statusText);
				const buf = await res.arrayBuffer();
				if (controller.signal.aborted) return;
				const wb = XLSX.read(buf, { type: "array" });
				if (!controller.signal.aborted) setWorkbook(wb);
			} catch (e) {
				if (!controller.signal.aborted) setError(e instanceof Error ? e.message : t("preview.xlsxFailed", "Failed to render spreadsheet"));
			}
		})();
		return () => controller.abort();
	}, [file.url, file.updatedAt, file.size, file.contentHash, t]);

	const sheetNames = workbook?.SheetNames ?? [];
	const activeName = selected && sheetNames.includes(selected) ? selected : sheetNames[0];

	const sheet = workbook?.Sheets[activeName];

	const downloadOriginal = () => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	};

	if (!workbook && !error) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<WorkingLogo />
				{t("preview.xlsxLoading", "Rendering spreadsheet...")}
			</div>
		);
	}
	if (error) {
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--inno-text-muted)]">
				<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
				<div className="text-xs text-[var(--inno-danger)]">{error}</div>
				<button className="flex items-center gap-1 rounded-md border border-[var(--inno-border)] px-3 py-1.5 text-xs text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface)]" onClick={downloadOriginal}>
					<Download size={12} />
					{t("files.download", "Download")}
				</button>
			</div>
		);
	}

	return (
		<div className="flex h-full flex-col bg-[var(--inno-surface)]">
			{sheet ? <SheetTable key={activeName} sheet={sheet} /> : null}
			{sheetNames.length > 1 ? (
				<div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 py-1.5">
					{sheetNames.map((name) => (
						<button
							key={name}
							type="button"
							onClick={() => setSelected(name)}
							className={`shrink-0 rounded-full px-3 py-0.5 text-xs font-medium transition-colors ${name === activeName ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"}`}
						>
							{name}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
