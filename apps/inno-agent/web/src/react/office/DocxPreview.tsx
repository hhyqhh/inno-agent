import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, FileText, Maximize, Minus, Plus, RotateCcw } from "lucide-react";
import { DocxScrollViewer } from "@silurus/ooxml/docx";
import { math } from "@silurus/ooxml/math";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { Button, IconButton, Input, Spinner } from "../ui/index.js";
import { createOoxmlFontSources, normalizeDocxForOoxmlPreview } from "./ooxml-preview-utils.js";
import PdfPreview from "./PdfPreview.js";
import "./pdf-preview.css";

function isLegacyDocFile(file: WorkspaceFileDetail): boolean {
	if (file.format?.toLowerCase() === "doc") return true;
	return file.name.toLowerCase().endsWith(".doc");
}

function versionedSourceUrl(file: WorkspaceFileDetail): string {
	if (!file.url) return "";
	const sep = file.url.includes("?") ? "&" : "?";
	const ver = encodeURIComponent(`${file.updatedAt ?? ""}:${file.size ?? ""}`);
	return `${file.url}${sep}v=${ver}`;
}

/**
 * Word preview:
 * - Modern .docx defaults to @silurus/ooxml (Rust/WASM + Web Worker Canvas + OMML math),
 *   requiring no LibreOffice installation.
 * - Legacy .doc (or explicit user toggle / error fallback) uses the existing LibreOffice PDF pipeline.
 */
export default function DocxPreview({ file }: { file: WorkspaceFileDetail }) {
	const legacyDoc = isLegacyDocFile(file);
	const fileKey = JSON.stringify([file.url, file.previewUrl, file.path, file.updatedAt, file.size]);
	const [pdfModeKey, setPdfModeKey] = useState<string | null>(null);
	const usePdfMode = legacyDoc || !file.url || pdfModeKey === fileKey;

	if (usePdfMode) {
		return (
			<WordPdfPreview
				file={file}
				canSwitchToFast={!legacyDoc && !!file.url}
				onSwitchToFast={() => setPdfModeKey(null)}
			/>
		);
	}
	return (
		<OoxmlDocxPreview
			file={file}
			onSwitchToPdf={file.previewUrl ? () => setPdfModeKey(fileKey) : undefined}
		/>
	);
}

function OoxmlDocxPreview({
	file,
	onSwitchToPdf,
}: {
	file: WorkspaceFileDetail;
	onSwitchToPdf?: () => void;
}) {
	const { t } = useTranslation();
	const [attempt, setAttempt] = useState(0);
	const [ready, setReady] = useState(false);
	const [error, setError] = useState("");
	const [page, setPage] = useState(1);
	const [pageInput, setPageInput] = useState("1");
	const [pageCount, setPageCount] = useState(0);
	const [scale, setScale] = useState(1);

	const hostRef = useRef<HTMLDivElement>(null);
	const viewerRef = useRef<DocxScrollViewer | null>(null);
	const sourceUrl = useMemo(() => versionedSourceUrl(file), [file.url, file.updatedAt, file.size]);

	useEffect(() => {
		const container = hostRef.current;
		if (!container || !sourceUrl) {
			setError("DOCX_FAILED");
			setReady(false);
			return;
		}
		let disposed = false;
		const controller = new AbortController();
		setReady(false);
		setError("");
		setPage(1);
		setPageInput("1");
		setPageCount(0);
		setScale(1);

		const viewer = new DocxScrollViewer(container, {
			math,
			fonts: createOoxmlFontSources(),
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
			// Wait for authoritative pagination instead of provisional progressive pages,
			// and buffer 3 pages around the viewport to keep rapid scrolling stable.
			progressiveLayout: false,
			overscan: 3,
			enableTextSelection: true,
			enableZoom: true,
			refitOnResize: true,
			background: "transparent",
			gap: 16,
			paddingTop: 16,
			paddingBottom: 16,
			paddingLeft: 16,
			paddingRight: 16,
			onVisiblePageChange: (topIndex, total) => {
				if (disposed) return;
				const nextPage = topIndex + 1;
				setPage(nextPage);
				setPageInput(String(nextPage));
				if (total > 0) setPageCount(total);
			},
			onScaleChange: (nextScale) => {
				if (!disposed && Number.isFinite(nextScale)) setScale(nextScale);
			},
			onError: (err) => {
				if (!disposed) setError(err.message || "DOCX_FAILED");
			},
		});
		viewerRef.current = viewer;

		void fetch(sourceUrl, { signal: controller.signal })
			.then(async (res) => {
				if (!res.ok) throw new Error(res.statusText || "DOCX_FAILED");
				const raw = await res.arrayBuffer();
				if (disposed || controller.signal.aborted) return;
				const normalized = normalizeDocxForOoxmlPreview(raw);
				await viewer.load(normalized);
			})
			.then(() => {
				if (disposed || controller.signal.aborted) return;
				const total = viewer.pageCount;
				const current = Math.min(Math.max(1, viewer.topVisiblePage + 1), Math.max(1, total));
				setPageCount(total);
				setPage(current);
				setPageInput(String(current));
				const currentScale = viewer.getScale();
				if (Number.isFinite(currentScale) && currentScale > 0) setScale(currentScale);
				setReady(true);
			})
			.catch((err) => {
				if (disposed || controller.signal.aborted) return;
				setError(err instanceof Error ? err.message : "DOCX_FAILED");
			});

		return () => {
			disposed = true;
			controller.abort();
			viewerRef.current = null;
			viewer.destroy();
		};
	}, [sourceUrl, attempt]);

	const goToPage = useCallback((value: number) => {
		if (!Number.isInteger(value) || value < 1 || value > pageCount) {
			setPageInput(String(page));
			return;
		}
		setPage(value);
		setPageInput(String(value));
		viewerRef.current?.scrollToPage(value - 1, { behavior: "smooth" });
	}, [page, pageCount]);

	const zoomIn = useCallback(() => { viewerRef.current?.zoomIn(); }, []);
	const zoomOut = useCallback(() => { viewerRef.current?.zoomOut(); }, []);
	const resetZoom = useCallback(() => { viewerRef.current?.setScale(1); }, []);
	const fitWidth = useCallback(() => { viewerRef.current?.fitWidth(); }, []);

	const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (!ready || error || event.defaultPrevented || event.altKey || event.nativeEvent.isComposing) return;
		const target = event.target as HTMLElement;
		if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
		if (event.ctrlKey || event.metaKey) {
			if (event.key === "+" || event.key === "=") zoomIn();
			else if (event.key === "-" || event.key === "_") zoomOut();
			else if (event.key === "0") resetZoom();
			else return;
		} else if (!event.shiftKey) {
			if (event.key === "PageUp") goToPage(Math.max(1, page - 1));
			else if (event.key === "PageDown") goToPage(Math.min(pageCount, page + 1));
			else if (event.key === "Home") goToPage(1);
			else if (event.key === "End") goToPage(pageCount);
			else return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
	};

	return (
		<section className="inno-pdf-preview" aria-label={file.name} onKeyDownCapture={handleKeyDown}>
			<div className="inno-pdf-toolbar" role="group" aria-label={t("preview.pdfControls")}>
				<div className="inno-pdf-control-group">
					<IconButton
						size="xs"
						aria-label={t("preview.previousPage")}
						title={t("preview.previousPage")}
						disabled={!ready || !!error || page <= 1}
						onClick={() => goToPage(page - 1)}
					>
						<ChevronUp size={16} />
					</IconButton>
					<Input
						size="sm"
						className="inno-pdf-page-input"
						aria-label={t("preview.currentPage")}
						inputMode="numeric"
						value={pageInput}
						disabled={!ready || !!error}
						onChange={(event) => setPageInput(event.target.value)}
						onFocus={(event) => event.target.select()}
						onBlur={() => goToPage(Number(pageInput))}
						onKeyDown={(event) => {
							if (event.key === "Enter") { event.preventDefault(); goToPage(Number(pageInput)); }
							if (event.key === "Escape") setPageInput(String(page));
						}}
					/>
					<span className="inno-pdf-page-count" aria-live="polite">/ {pageCount || "—"}</span>
					<IconButton
						size="xs"
						aria-label={t("preview.nextPage")}
						title={t("preview.nextPage")}
						disabled={!ready || !!error || page >= pageCount}
						onClick={() => goToPage(page + 1)}
					>
						<ChevronDown size={16} />
					</IconButton>
				</div>
				<div className="inno-pdf-control-group">
					<IconButton
						size="xs"
						aria-label={t("preview.zoomOut")}
						title={`${t("preview.zoomOut")} (Ctrl/⌘ −)`}
						aria-keyshortcuts="Control+- Meta+-"
						disabled={!ready || !!error || scale <= 0.25}
						onClick={zoomOut}
					>
						<Minus size={16} />
					</IconButton>
					<Button
						variant="ghost"
						size="xs"
						className="inno-pdf-zoom"
						aria-label={t("preview.resetZoom")}
						title={`${t("preview.resetZoom")} (Ctrl/⌘ 0)`}
						aria-keyshortcuts="Control+0 Meta+0"
						disabled={!ready || !!error}
						onClick={resetZoom}
					>
						{ready ? `${Math.round(scale * 100)}%` : "—"}
					</Button>
					<IconButton
						size="xs"
						aria-label={t("preview.zoomIn")}
						title={`${t("preview.zoomIn")} (Ctrl/⌘ +)`}
						aria-keyshortcuts="Control+= Meta+="
						disabled={!ready || !!error || scale >= 4}
						onClick={zoomIn}
					>
						<Plus size={16} />
					</IconButton>
					<Button
						variant="ghost"
						size="xs"
						aria-label={t("preview.fitWidth")}
						title={t("preview.fitWidth")}
						disabled={!ready || !!error}
						onClick={fitWidth}
					>
						<Maximize size={16} />
						<span className="inno-pdf-fit-label">{t("preview.fitWidth")}</span>
					</Button>
					{onSwitchToPdf ? (
						<Button
							variant="ghost"
							size="xs"
							aria-label={t("preview.wordSwitchToPdf")}
							title={t("preview.wordSwitchToPdf")}
							onClick={onSwitchToPdf}
						>
							<FileText size={16} />
							<span className="inno-pdf-fit-label">{t("preview.wordPdfView")}</span>
						</Button>
					) : null}
				</div>
			</div>
			<div className="inno-pdf-body">
				<div className="inno-pdf-main">
					<div ref={hostRef} className="inno-ooxml-host workspace-scroll" tabIndex={0} aria-label={t("preview.documentPages")} />
					{!ready && !error ? (
						<div role="status" className="inno-pdf-status">
							<Spinner size={16} />
							{t("preview.wordOpening")}
						</div>
					) : null}
					{error ? (
						<div role="alert" className="inno-pdf-status flex-col text-center">
							<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
							<div>{t("preview.docxFailed")}</div>
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="xs" onClick={() => setAttempt((value) => value + 1)}>
									<RotateCcw size={14} />
									{t("preview.wordRetry")}
								</Button>
								{onSwitchToPdf ? (
									<Button variant="secondary" size="xs" onClick={onSwitchToPdf}>
										<FileText size={14} />
										{t("preview.wordPdfView")}
									</Button>
								) : null}
							</div>
						</div>
					) : null}
				</div>
			</div>
		</section>
	);
}

/** Fixed-page PDF fallback via LibreOffice for legacy .doc or explicit PDF view. */
function WordPdfPreview({
	file,
	canSwitchToFast,
	onSwitchToFast,
}: {
	file: WorkspaceFileDetail;
	canSwitchToFast: boolean;
	onSwitchToFast: () => void;
}) {
	const { t } = useTranslation();
	const [attempt, setAttempt] = useState(0);
	const key = JSON.stringify([file.previewUrl, file.path, file.updatedAt, file.size, attempt]);
	const [result, setResult] = useState({ key: "", url: "", errorCode: "" });

	useEffect(() => {
		const controller = new AbortController();

		(async () => {
			try {
				if (!file.previewUrl) throw new Error("WORD_PREVIEW_FAILED");
				const response = await fetch(`${file.previewUrl}&metadata=1`, { signal: controller.signal, cache: "no-store" });
				if (!response.ok) {
					const body = await response.json().catch(() => ({})) as { code?: string };
					throw new Error(body.code ?? "WORD_PREVIEW_FAILED");
				}
				const preview = await response.json() as { url?: string };
				if (!preview.url?.startsWith("/api/workspace/word-preview?")) throw new Error("WORD_PREVIEW_FAILED");
				if (controller.signal.aborted) return;
				// Let the browser stream/range-load the PDF instead of waiting for a full Blob copy.
				setResult({ key, url: preview.url, errorCode: "" });
			} catch (error) {
				if (!controller.signal.aborted) setResult({ key, url: "", errorCode: error instanceof Error ? error.message : "WORD_PREVIEW_FAILED" });
			}
		})();
		return () => {
			controller.abort();
		};
	}, [key, file.previewUrl]);

	if (result.key !== key) {
		return (
			<div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-[var(--inno-text-muted)]">
				<Spinner size={16} />
				{t("preview.wordOpening")}
			</div>
		);
	}
	if (result.errorCode) {
		const messageKey = result.errorCode === "WORD_ENGINE_UNAVAILABLE" ? "preview.wordEngineMissing"
			: result.errorCode === "WORD_ENGINE_INCOMPATIBLE" ? "preview.wordEngineIncompatible"
			: result.errorCode === "WORD_PREVIEW_BUSY" ? "preview.wordBusy"
			: result.errorCode === "WORD_PREVIEW_TOO_LARGE" ? "preview.wordTooLarge" : "preview.docxFailed";
		return (
			<div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--inno-text-muted)]">
				<div className="font-medium text-[var(--inno-text)]">{file.name}</div>
				<div>{t(messageKey)}</div>
				<div className="flex flex-wrap justify-center gap-2">
					<Button size="xs" onClick={() => setAttempt((value) => value + 1)}>
						<RotateCcw size={14} />
						{t("preview.wordRetry")}
					</Button>
					{canSwitchToFast ? (
						<Button variant="secondary" size="xs" onClick={onSwitchToFast}>
							{t("preview.wordSwitchToFast")}
						</Button>
					) : null}
				</div>
			</div>
		);
	}

	return (
		<div className="flex h-full flex-col min-h-0">
			{canSwitchToFast ? (
				<div className="inno-ooxml-mode-banner">
					<span>{t("preview.wordPdfView")}</span>
					<Button variant="ghost" size="compact" onClick={onSwitchToFast}>
						{t("preview.wordSwitchToFast")}
					</Button>
				</div>
			) : null}
			<div className="min-h-0 flex-1">
				<PdfPreview key={key} url={result.url} name={file.name} />
			</div>
		</div>
	);
}
