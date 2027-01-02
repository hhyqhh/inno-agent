import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, ChevronRight, RefreshCw, X } from "lucide-react";
import { archiveRun, getRun, listRuns } from "../../api/terminal.js";
import { useNotebookStore } from "../../stores/notebook-store.js";
import type { RunRecord } from "../../types/terminal.js";
import { Button, IconButton, Tooltip } from "../ui/index.js";

interface RunsPanelProps {
	sessionId: string;
	onClose(): void;
	/** When rendered inside the terminal container, omit the duplicate header bar. */
	embedded?: boolean;
}

function statusBadge(code: number | null | undefined, incompleteLabel: string): { text: string; cls: string } {
	if (code === null || code === undefined) return { text: incompleteLabel, cls: "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]" };
	if (code === 0) return { text: "✓ 0", cls: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]" };
	return { text: `✗ ${code}`, cls: "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]" };
}

function formatDuration(start: string, end?: string): string {
	if (!end) return "—";
	const ms = Date.parse(end) - Date.parse(start);
	if (ms < 1000) return `${ms} ms`;
	return `${(ms / 1000).toFixed(1)} s`;
}

function formatTime(iso: string): string {
	const d = new Date(iso);
	return d.toLocaleTimeString();
}

export function RunsPanel(props: RunsPanelProps) {
	// A session change must drop the previous selection and output before paint.
	return <SessionRunsPanel key={props.sessionId} {...props} />;
}

function SessionRunsPanel({ sessionId, onClose, embedded = false }: RunsPanelProps) {
	const { t } = useTranslation();
	const [runs, setRuns] = useState<RunRecord[]>([]);
	const [loading, setLoading] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [loadedRun, setDetail] = useState<RunRecord | null>(null);
	const [error, setError] = useState("");
	const [archiveBusy, setArchiveBusy] = useState(false);
	const [archiveMsg, setArchiveMsg] = useState("");

	const listRequest = useRef<AbortController | null>(null);
	const detail = loadedRun?.id === selectedId ? loadedRun : null;

	const load = useCallback(async () => {
		if (!sessionId) return;
		listRequest.current?.abort();
		const request = new AbortController();
		listRequest.current = request;
		setLoading(true);
		setError("");
		try {
			const list = await listRuns(sessionId, 30, request.signal);
			if (request.signal.aborted) return;
			const current = list.filter((run) => run.sessionId === sessionId);
			setRuns(current);
			setSelectedId((id) => current.some((run) => run.id === id) ? id : current[0]?.id ?? null);
		} catch (err) {
			if (!request.signal.aborted) setError(err instanceof Error ? err.message : t("terminal.runs.loadFailed"));
		} finally {
			if (!request.signal.aborted) setLoading(false);
		}
	}, [sessionId, t]);

	useEffect(() => {
		void load();
		return () => listRequest.current?.abort();
	}, [load]);

	useEffect(() => {
		setDetail(null);
		setArchiveMsg("");
		if (!selectedId) return;
		const request = new AbortController();
		void getRun(selectedId, 500, request.signal)
			.then((run) => {
				if (request.signal.aborted) return;
				if (run.sessionId !== sessionId || run.id !== selectedId) {
					setError(t("terminal.runs.loadDetailFailed"));
					return;
				}
				setDetail(run);
			})
			.catch((err) => {
				if (!request.signal.aborted) setError(err instanceof Error ? err.message : t("terminal.runs.loadDetailFailed"));
			});
		return () => request.abort();
	}, [selectedId, sessionId, t]);

	const handleArchive = useCallback(async () => {
		if (!detail) return;
		setArchiveBusy(true);
		setArchiveMsg("");
		try {
			const r = await archiveRun(detail.id, { title: `Run: ${detail.command.slice(0, 40)}` });
			setArchiveMsg(t("terminal.runs.archivedTo", { path: r.path }));
			// Refresh the Notebook tab so the new page shows up immediately.
			void useNotebookStore.getState().loadAll();
		} catch (err) {
			setArchiveMsg(err instanceof Error ? err.message : t("terminal.runs.archiveFailed"));
		} finally {
			setArchiveBusy(false);
		}
	}, [detail, t]);

	return (
		<div className="flex h-full min-h-0 flex-1 flex-col bg-[var(--inno-terminal-bg,var(--inno-surface))] text-[var(--inno-text)]">
			{!embedded ? (
				<div className="flex h-9 items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-workspace-chrome)] px-2.5 text-xs text-[var(--inno-text-muted)]">
					<span className="font-medium text-[var(--inno-text)]">{t("terminal.runs.title")}</span>
					<span className="text-xs text-[var(--inno-text-subtle)]">{t("terminal.runs.count", { count: runs.length })}</span>
					<IconButton
						size="xs"
						aria-label={t("common.refresh")}
						title={t("common.refresh")}
						onClick={() => void load()}
						disabled={loading}
						className="ml-auto"
					>
						<RefreshCw size={14} className={loading ? "animate-spin" : ""} />
					</IconButton>
					<IconButton
						size="xs"
						aria-label={t("common.close")}
						title={t("common.close")}
						onClick={onClose}
					>
						<X size={14} />
					</IconButton>
				</div>
			) : null}

			<div className="grid min-h-0 flex-1 grid-cols-[220px_minmax(0,1fr)] divide-x divide-[var(--inno-border)]">
				{/* List */}
				<div className="inno-stable-scroll min-h-0 overflow-y-auto bg-[var(--inno-terminal-bg,var(--inno-workspace-bg))]">
					{runs.length === 0 && !loading ? (
						<div className="p-3 text-center text-xs text-[var(--inno-text-subtle)]">{t("terminal.runs.empty")}</div>
					) : null}
					{runs.map((r) => {
						const badge = statusBadge(r.exitCode, t("terminal.runs.incomplete"));
						const selected = r.id === selectedId;
						return (
							<button
								key={r.id}
								type="button"
								onClick={() => { setError(""); setSelectedId(r.id); }}
								className={`flex w-full items-start gap-2 px-2 py-1.5 text-left text-[length:var(--inno-font-size-micro)] transition-colors ${selected ? "bg-[var(--inno-surface)] ring-1 ring-inset ring-[var(--inno-border)]" : "hover:bg-[var(--inno-surface)]"}`}
							>
								<span className={`shrink-0 rounded px-1 py-0.5 font-mono ${badge.cls}`}>{badge.text}</span>
								<div className="min-w-0 flex-1">
									<Tooltip label={r.command}>
										<div className="truncate font-mono text-[var(--inno-text)]">{r.command}</div>
									</Tooltip>
									<div className="truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{formatTime(r.startedAt)} · {formatDuration(r.startedAt, r.endedAt)}{r.sourceFile ? ` · ${r.sourceFile}` : ""}</div>
								</div>
								<ChevronRight size={12} className="mt-0.5 shrink-0 text-[var(--inno-text-subtle)]" />
							</button>
						);
					})}
				</div>

				{/* Detail */}
				<div className="flex min-h-0 min-w-0 flex-col bg-[var(--inno-surface)]">
					{detail ? (
						<>
							<div className="border-b border-[var(--inno-border)] bg-[var(--inno-workspace-chrome)] p-2 text-[length:var(--inno-font-size-micro)]">
								<div className="mb-1 break-all font-mono text-[var(--inno-text)]">{detail.command}</div>
								<div className="text-[var(--inno-text-muted)]">
									exit={detail.exitCode ?? "(none)"} · {formatDuration(detail.startedAt, detail.endedAt)} · {detail.sourceFile ? t("terminal.runs.source", { file: detail.sourceFile }) : t("terminal.runs.noSource")}
								</div>
								<Tooltip label={`cwd: ${detail.cwd}`}>
									<div className="truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">cwd: {detail.cwd}</div>
								</Tooltip>
							</div>
							<div className="flex items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-2 py-1">
								<Button
									size="xs"
									variant="primary"
									shape="pill"
									onClick={() => void handleArchive()}
									disabled={archiveBusy}
								>
									<Archive size={12} />
									{archiveBusy ? t("terminal.runs.archiving") : t("terminal.runs.archiveAsNote")}
								</Button>
								{archiveMsg ? <span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]">{archiveMsg}</span> : null}
							</div>
							<pre className="inno-stable-scroll min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-[var(--inno-surface-muted)] p-3 font-mono text-[length:var(--inno-font-size-micro)] leading-snug text-[var(--inno-text)]">
								{detail.outputTail || t("terminal.runs.noOutput")}
							</pre>
						</>
					) : (
						<div className="flex h-full items-center justify-center text-xs text-[var(--inno-text-subtle)]">{t("terminal.runs.selectRecord")}</div>
					)}
				</div>
			</div>
			{error ? <div className="border-t border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)] p-2 text-[length:var(--inno-font-size-micro)] text-[var(--inno-danger)]">{error}</div> : null}
		</div>
	);
}
