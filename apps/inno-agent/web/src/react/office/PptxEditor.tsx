/** PPTist bridge with correlated exports and deterministic teardown. */
import { forwardRef, memo, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRawFetch } from "../../api/client.js";
import { waitForWorkspaceSlide } from "./workspace-slide.js";
import type { OfficeEditorHandle, OfficeEditorProps } from "./office-editor-handle.js";

interface PendingExport {
    id: number;
    resolve(buffer: ArrayBuffer): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
}
const PptxEditor = memo(forwardRef<OfficeEditorHandle, OfficeEditorProps>(function PptxEditor({ file, onReadyChange, onInteract, onSaveRequest }, ref) {
    const { t } = useTranslation();
    const tRef = useRef(t);
    tRef.current = t;
    const iframe = useRef<HTMLIFrameElement>(null);
    const source = useRef<Uint8Array | null>(null);
    const pending = useRef<PendingExport | null>(null);
    const nextId = useRef(0);
    const callbacks = useRef({ onReadyChange, onInteract, onSaveRequest });
    callbacks.current = { onReadyChange, onInteract, onSaveRequest };
    const [loaded, setLoaded] = useState(false);
    const [error, setError] = useState("");
    const origin = window.location.origin;
    const url = `/pptist/index.html?embed=1&parentOrigin=${encodeURIComponent(origin)}`;

    useEffect(() => {
        let importStarted = false;
        let importComplete = false;
        const abort = new AbortController();
        // A failed import is terminal. Late iframe events must not make a
        // timed-out document writable or replace the original error.
        const failImport = (message: string) => {
            if (abort.signal.aborted || importComplete) return;
            clearTimeout(loadTimer);
            abort.abort();
            source.current = null;
            setError(message);
        };
        const loadTimer = setTimeout(() => failImport(tRef.current("officeEditor.pptxLoadTimeout", "演示文稿加载超时")), 90_000);
        setError("");
        setLoaded(false);
        callbacks.current.onReadyChange?.(false);
        const onMessage = async (event: MessageEvent) => {
            if (abort.signal.aborted || event.origin !== origin || event.source !== iframe.current?.contentWindow) return;
            const data = event.data;
            if (!data || typeof data !== "object") return;
            if (data.type === "pptist:ready" && !importStarted) {
                importStarted = true;
                try {
                    const response = await apiRawFetch(file.url ?? "", { signal: abort.signal });
                    if (!response.ok) throw new Error(`${tRef.current("officeEditor.pptxLoadFailed", "演示文稿加载失败")} (${response.status})`);
                    const buffer = await response.arrayBuffer();
                    if (abort.signal.aborted) return;
                    await waitForWorkspaceSlide(iframe.current);
                    if (abort.signal.aborted) return;
                    source.current = new Uint8Array(buffer.slice(0));
                    iframe.current?.contentWindow?.postMessage({ type: "pptist:load", buffer, name: file.name }, origin, [buffer]);
                } catch (err) {
                    failImport(err instanceof Error ? err.message : String(err));
                }
                return;
            }
            if (data.type === "pptist:loaded" && source.current && !importComplete) {
                if (!Number.isSafeInteger(data.slideCount) || data.slideCount < 0) {
                    failImport(tRef.current("officeEditor.pptxLoadFailed", "演示文稿加载失败"));
                    return;
                }
                if (data.slideCount === 0) {
                    failImport(tRef.current("officeEditor.pptxEmpty", "演示文稿中没有幻灯片"));
                    return;
                }
                importComplete = true;
                clearTimeout(loadTimer);
                setLoaded(true);
                callbacks.current.onReadyChange?.(true);
            }
            if (data.type === "pptist:save-request") callbacks.current.onSaveRequest?.();
            if (data.type === "pptist:change" && importComplete) callbacks.current.onInteract?.();
            if (data.type === "pptist:error") {
                const message = String(data.error || tRef.current("officeEditor.pptxFailed", "演示文稿编辑器异常"));
                const call = pending.current;
                if (data.requestId === undefined) {
                    if (importComplete) setError(message);
                    else failImport(message);
                } else if (call && call.id === data.requestId) {
                    clearTimeout(call.timer);
                    pending.current = null;
                    call.reject(new Error(message));
                }
                return;
            }
            const call = pending.current;
            if (data.type === "pptist:exported" && call && data.requestId === call.id && data.buffer instanceof ArrayBuffer) {
                clearTimeout(call.timer);
                pending.current = null;
                call.resolve(data.buffer);
            }
        };
        window.addEventListener("message", onMessage);
        return () => {
            abort.abort();
            source.current = null;
            clearTimeout(loadTimer);
            window.removeEventListener("message", onMessage);
            if (pending.current) { clearTimeout(pending.current.timer); pending.current.reject(new Error("Editor closed")); pending.current = null; }
        };
    }, [file.url, file.name, origin]);

    useImperativeHandle(ref, () => ({
        getSourceBytes: () => {
            if (!source.current) throw new Error(tRef.current("officeEditor.noSourcePptx", "未加载原始演示文稿"));
            return source.current;
        },
        exportBytes: async () => {
            if (!loaded || pending.current) throw new Error(tRef.current("officeEditor.notReady", "编辑器尚未就绪"));
            // A request id prevents an export that arrived after its timeout
            // from satisfying a later save with the wrong document bytes.
            const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
                const id = ++nextId.current;
                const timer = setTimeout(() => {
                    if (pending.current?.id !== id) return;
                    pending.current = null;
                    reject(new Error(tRef.current("officeEditor.exportTimeout", "导出超时")));
                }, 60_000);
                pending.current = { id, timer, resolve, reject };
                iframe.current?.contentWindow?.postMessage({ type: "pptist:export", requestId: id }, origin);
            });
            return new Uint8Array(buffer);
        },
    }), [loaded, origin, file.path, file.url]);

    return <div data-pptx-viewport className="flex h-full min-h-0 flex-col" style={{ contain: "strict" }}>
        {error ? <div role="alert" className="border-b border-[var(--inno-border)] px-3 py-2 text-xs text-[var(--inno-danger)]">{error}</div> : null}
        {/* Restrict popups, top-level navigation, modals, and forms; PPTist requires same-origin for IndexedDB & postMessage until embed bundle is rebuilt for opaque origin. */}
        <iframe ref={iframe} src={url} title={file.name} sandbox="allow-scripts allow-same-origin" className="min-h-0 flex-1 border-0" style={{ transform: "translateZ(0)" }} />
    </div>;
}));
export default PptxEditor;
