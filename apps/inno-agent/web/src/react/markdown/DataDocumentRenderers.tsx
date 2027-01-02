import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { CustomRendererProps } from "streamdown";
import * as XLSX from "xlsx";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { ArtifactShell } from "./ArtifactRenderers.js";
import { MARKDOWN_PREVIEW_STATUS_CLASS } from "./shared.js";

function parseDelimitedTable(source: string, delimiter: "," | "\t"): string[][] {
	const cleaned = source.replace(/^\uFEFF/, "").trim();
	if (!cleaned) return [];
	const workbook = XLSX.read(cleaned, { type: "string", raw: true, FS: delimiter });
	const sheetName = workbook.SheetNames[0];
	if (!sheetName) return [];
	const sheet = workbook.Sheets[sheetName];
	if (!sheet) return [];
	const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: "" });
	const rows = rawRows.map((row) => row.map((cell) => String(cell ?? "")));
	while (rows.length > 0 && rows[rows.length - 1]!.every((cell) => cell === "")) {
		rows.pop();
	}
	const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
	if (width === 0) return [];
	return rows.map((row) => (row.length < width ? [...row, ...Array<string>(width - row.length).fill("")] : row));
}

function CsvTablePreview({ source, delimiter }: { source: string; delimiter: "," | "\t" }) {
	const { t } = useTranslation();
	const parsed = useMemo(() => {
		try {
			return { rows: parseDelimitedTable(source, delimiter), error: false };
		} catch {
			return { rows: [] as string[][], error: true };
		}
	}, [delimiter, source]);

	if (parsed.error || parsed.rows.length === 0) {
		return (
			<div className={MARKDOWN_PREVIEW_STATUS_CLASS} role="status">
				{t("markdown.csvEmpty", "暂无可预览的表格数据")}
			</div>
		);
	}

	const [headerRow, ...bodyRows] = parsed.rows;
	return (
		<div className="w-full overflow-auto bg-inno-surface">
			<table className="w-full border-collapse text-left text-inno-caption tabular-nums">
				<thead>
					<tr>
						{headerRow!.map((cell, colIndex) => (
							<th
								key={`h-${colIndex}`}
								className="sticky top-0 whitespace-nowrap border-b border-inno-border bg-inno-surface-muted px-4 py-2.5 font-medium text-inno-text-muted"
							>
								{cell}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{bodyRows.map((row, rowIndex) => (
						<tr key={`r-${rowIndex}`} className="border-b border-inno-border last:border-b-0 hover:bg-inno-surface-muted/40">
							{row.map((cell, colIndex) => (
								<td key={`c-${rowIndex}-${colIndex}`} className="min-w-[84px] px-4 py-2.5 text-inno-text">
									{cell}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export function CsvArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const isTsv = props.language?.trim().toLowerCase() === "tsv";
	const title = t("markdown.csvPreview", "表格预览");
	return (
		<ArtifactShell
			{...props}
			title={title}
			extension={isTsv ? "tsv" : "csv"}
			mimeType={isTsv ? "text/tab-separated-values;charset=utf-8" : "text/csv;charset=utf-8"}
			renderPreview={(source) => <CsvTablePreview source={source} delimiter={isTsv ? "\t" : ","} />}
		/>
	);
}

export function MarkdownFenceArtifactRenderer(props: CustomRendererProps) {
	const { t } = useTranslation();
	const title = t("markdown.markdownPreview", "Markdown 预览");
	return (
		<ArtifactShell
			{...props}
			title={title}
			extension="md"
			mimeType="text/markdown;charset=utf-8"
			// Render nested fences as plain code so a ```md block containing another
			// ```md block never triggers recursive artifact expansion.
			renderPreview={(source) => (
				<div className="min-h-[8rem] w-full bg-inno-surface px-5 py-4 text-inno-text">
					<MarkdownArtifact content={source} plainCode />
				</div>
			)}
		/>
	);
}
