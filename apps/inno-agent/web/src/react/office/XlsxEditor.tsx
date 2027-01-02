/** Inline XLSX editing with IronCalc (Rust/WASM engine + React workbook UI). */
import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { darkThemeVariables, init as initWorkbookWasm, IronCalc } from "@ironcalc/workbook";
import "@ironcalc/workbook/style.css";
import initXlsxWasm, { Model as XlsxModel } from "@ironcalc/wasm-xlsx";
import { apiRawFetch } from "../../api/client.js";
import { useThemeStore } from "../../stores/theme-store.js";
import type { OfficeEditorHandle, OfficeEditorProps } from "./office-editor-handle.js";

let wasmReadyPromise: Promise<void> | null = null;
function ensureIronCalcReady(): Promise<void> {
	wasmReadyPromise ??= Promise.all([initWorkbookWasm(), initXlsxWasm()])
		.then(() => undefined)
		.catch((err) => {
			// Clear cached rejection so a transient load error does not poison retries.
			wasmReadyPromise = null;
			throw err;
		});
	return wasmReadyPromise;
}

const XlsxEditor = memo(forwardRef<OfficeEditorHandle, OfficeEditorProps>(function XlsxEditor({ file, onReadyChange, onInteract }, ref) {
	const { t } = useTranslation();
	const tRef = useRef(t);
	tRef.current = t;
	const theme = useThemeStore((s) => s.current);
	const hostRef = useRef<HTMLDivElement | null>(null);
	const modelRef = useRef<XlsxModel | null>(null);
	const sourceRef = useRef<Uint8Array | null>(null);
	const callbacks = useRef({ onReadyChange, onInteract });
	callbacks.current = { onReadyChange, onInteract };

	const [model, setModel] = useState<XlsxModel | null>(null);
	const [error, setError] = useState("");

	useEffect(() => {
		let cancelled = false;
		const abort = new AbortController();
		setError("");
		setModel(null);
		modelRef.current = null;
		sourceRef.current = null;
		callbacks.current.onReadyChange?.(false);

		void (async () => {
			try {
				if (!file.url) throw new Error(tRef.current("officeEditor.workbookUrlMissing", "表格地址缺失"));
				const [res] = await Promise.all([
					apiRawFetch(file.url, { signal: abort.signal }),
					ensureIronCalcReady(),
				]);
				if (!res.ok) throw new Error(`${tRef.current("officeEditor.workbookLoadFailed", "表格加载失败")} (${res.status})`);
				const buf = await res.arrayBuffer();
				if (cancelled) return;
				const bytes = new Uint8Array(buf);
				const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
				const loaded = XlsxModel.fromXlsx(bytes, file.name, "en", tz, "en");
				// Drain any initial load queue so only subsequent user edits mark dirty.
				loaded.flushSendQueue();
				if (cancelled) {
					loaded.free();
					return;
				}
				sourceRef.current = bytes;
				modelRef.current = loaded;
				setModel(loaded);
				callbacks.current.onReadyChange?.(true);
			} catch (err) {
				if (!cancelled && !(err instanceof DOMException && err.name === "AbortError")) {
					setError(err instanceof Error ? err.message : String(err));
				}
			}
		})();

		return () => {
			cancelled = true;
			abort.abort();
			const active = modelRef.current;
			modelRef.current = null;
			sourceRef.current = null;
			// React runs parent effect cleanups before child cleanups; defer WASM free
			// until after <IronCalc> finishes unmounting and detaching from the model.
			if (active) queueMicrotask(() => active.free());
		};
	}, [file.url, file.name]);

	// IronCalc does not expose an onChange prop, and its UI never drains
	// `flushSendQueue()`. Poll after user gestures to detect genuine mutations
	// without firing on plain selection or scroll.
	const checkMutations = () => {
		const active = modelRef.current;
		if (!active) return;
		const queue = active.flushSendQueue();
		if (queue.length > 0) callbacks.current.onInteract?.();
	};

	useImperativeHandle(ref, () => ({
		getSourceBytes: () => {
			if (!sourceRef.current) throw new Error(tRef.current("officeEditor.noSourceWorkbook", "未加载原始表格"));
			return sourceRef.current;
		},
		exportBytes: async () => {
			if (!modelRef.current) throw new Error(tRef.current("officeEditor.notReady", "编辑器尚未就绪"));
			return modelRef.current.toXlsx();
		},
	}), []);

	return (
		<div
			ref={hostRef}
			data-xlsx-viewport
			className="flex h-full min-h-0 flex-col"
			onKeyUp={checkMutations}
			onPointerUp={checkMutations}
			onPaste={() => queueMicrotask(checkMutations)}
		>
			{error ? <div role="alert" className="border-b border-[var(--inno-border)] px-3 py-2 text-xs text-[var(--inno-danger)]">{error}</div> : null}
			{model ? (
				<div className="relative min-h-0 flex-1 overflow-hidden">
					<IronCalc
						model={model as unknown as Parameters<typeof IronCalc>[0]["model"]}
						themeVariables={theme === "dark" ? darkThemeVariables : undefined}
						rootContainer={hostRef.current}
					/>
				</div>
			) : null}
		</div>
	);
}));

export default XlsxEditor;
