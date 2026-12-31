import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download } from "lucide-react";
import * as XLSX from "xlsx";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { apiRawFetch } from "../../api/client.js";
import { triggerDownload } from "../../api/workspace.js";
import { sanitizeTableHtml } from "../../utils/sanitize-markup.js";
import { WorkingLogo } from "../ui/index.js";

/** Cap rendered rows and columns per sheet to avoid blowing up the DOM on huge sheets. */
const MAX_ROWS = 2000;
const MAX_COLS = 100;

/**
 * Render a .xlsx workbook as HTML tables (client-side via SheetJS, no
 * LibreOffice). Multiple sheets get a tab strip.
 */
export default function XlsxPreview({ file }: { file: WorkspaceFileDetail }) {
	const { t } = useTranslation();
	const [workbook, setWorkbook] = useState<XLSX.WorkBook | null>(null);
	const [active, setActive] = useState(0);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState("");
	const tableRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!file.url) {
			setError(t("preview.xlsxFailed", "Failed to render spreadsheet"));
			setLoading(false);
			return;
		}
		const controller = new AbortController();
		setLoading(true);
		setError("");
		setWorkbook(null);
		setActive(0);
		(async () => {
			try {
				const res = await apiRawFetch(file.url as string, { signal: controller.signal });
				if (!res.ok) throw new Error(res.statusText);
				const buf = await res.arrayBuffer();
				if (controller.signal.aborted) return;
				const wb = XLSX.read(buf, { type: "array" });
				if (!controller.signal.aborted) setWorkbook(wb);
			} catch (e) {
				if (!controller.signal.aborted) setError(e instanceof Error ? e.message : t("preview.xlsxFailed", "Failed to render spreadsheet"));
			} finally {
				if (!controller.signal.aborted) setLoading(false);
			}
		})();
		return () => controller.abort();
	}, [file.url, t]);

	const sheetNames = workbook?.SheetNames ?? [];
	const activeName = sheetNames[active];

	const { html: tableHtml, truncated } = useMemo(() => {
		if (!workbook || !activeName) return { html: "", truncated: false };
		const sheet = workbook.Sheets[activeName];
		if (!sheet) return { html: "", truncated: false };
		// Trim the sheet range to MAX_ROWS x MAX_COLS so sheet_to_html can't explode.
		let wasTruncated = false;
		const ref = sheet["!ref"];
		let target = sheet;
		if (ref) {
			const range = XLSX.utils.decode_range(ref);
			if (range.e.r - range.s.r + 1 > MAX_ROWS) {
				range.e.r = range.s.r + MAX_ROWS - 1;
				wasTruncated = true;
			}
			if (range.e.c - range.s.c + 1 > MAX_COLS) {
				range.e.c = range.s.c + MAX_COLS - 1;
				wasTruncated = true;
			}
			if (wasTruncated) {
				target = { ...sheet, "!ref": XLSX.utils.encode_range(range) };
			}
		}
		const rawHtml = XLSX.utils.sheet_to_html(target, { id: `sheet-${activeName}` });
		return { html: sanitizeTableHtml(rawHtml), truncated: wasTruncated };
	}, [workbook, activeName]);

	useEffect(() => {
		const host = tableRef.current;
		if (!host) return;
		host.innerHTML = tableHtml;
		const table = host.querySelector("table");
		if (!table) return;
		table.className = "border-collapse text-[var(--inno-text)]";
		table.querySelectorAll("td, th").forEach((cell) => {
			(cell as HTMLElement).className = "border border-[var(--inno-border)] px-3 py-1.5 text-xs text-left whitespace-nowrap";
		});
		const headerCells = table.querySelectorAll("thead th, tr:first-child td");
		headerCells.forEach((th) => {
			(th as HTMLElement).className = "border border-[var(--inno-border)] px-3 py-1.5 text-xs font-medium bg-[var(--inno-surface-muted)] text-[var(--inno-text)] sticky top-0";
		});
		// Re-run when loading or error clears so a freshly mounted tableRef receives tableHtml.
	}, [tableHtml, loading, error]);

	const downloadOriginal = () => {
		if (file.url) triggerDownload(`${file.url}${file.url.includes("?") ? "&" : "?"}download=1`);
	};

	if (loading) {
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
			{truncated ? (
				<div className="shrink-0 bg-[var(--inno-warning-bg)] px-3 py-1 text-xs text-[var(--inno-warning)]">
					{t("preview.xlsxLargeSheetWarning", "Large sheet — showing first {{n}} rows", { n: MAX_ROWS })}
				</div>
			) : null}
			<div className="workspace-scroll flex-1 overflow-auto p-3">
				<div ref={tableRef} />
			</div>
			{sheetNames.length > 1 ? (
				<div className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-[var(--inno-border)] bg-[var(--inno-surface)] px-3 py-1.5">
					{sheetNames.map((name, i) => (
						<button
							key={name}
							type="button"
							onClick={() => setActive(i)}
							className={`shrink-0 rounded-full px-3 py-0.5 text-xs font-medium transition-colors ${i === active ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"}`}
						>
							{name}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
