import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { ShieldAlert, Terminal, FileText, Wrench, Puzzle } from "lucide-react";
import type { PendingPermission, PermissionDecisionKind } from "../types/chat.js";
import { useChatStore } from "../stores/chat-store.js";
import { Button } from "./ui/index.js";

const HIGH_RISK_COMMAND_RE = /\b(rm\s+-[^\n]*r[^\n]*f|rm\s+-[^\n]*f[^\n]*r|git\s+reset\s+--hard|git\s+push\s+[^\n]*--force|mkfs\.|dd\s+if=|drop\s+table|truncate\s+table|chmod\s+-R\s+777)\b/i;

function isHighRiskPermission(pending: PendingPermission): boolean {
	const text = pending.command ?? pending.value ?? "";
	return Boolean(text && HIGH_RISK_COMMAND_RE.test(text));
}

function surfaceIcon(pending: PendingPermission) {
	if (pending.command) return <Terminal size={13} aria-hidden="true" />;
	if (pending.path) return <FileText size={13} aria-hidden="true" />;
	if (pending.source === "skill_input" || pending.source === "skill_read") return <Puzzle size={13} aria-hidden="true" />;
	return <Wrench size={13} aria-hidden="true" />;
}

/** Approval card for a parked pi-permission-system `ask`. Rendered as a trailing
 *  card inside `AgentTraceTimeline`; once decided, `permission_resolved` settles
 *  the corresponding trace row inside the timeline. */
export function PermissionDialog({ pending }: { pending: PendingPermission }) {
	const { t } = useTranslation();
	const [submitting, setSubmitting] = useState<PermissionDecisionKind | null>(null);
	// Keep the card from shrinking between decisions so the viewport does not
	// shift mid-interaction (same watermark mechanism as QuestionDialog).
	const heightWatermarkRef = useRef(0);
	const cardObserverRef = useRef<ResizeObserver | null>(null);
	const cardRef = useCallback((el: HTMLDivElement | null) => {
		cardObserverRef.current?.disconnect();
		cardObserverRef.current = null;
		if (!el) return;
		heightWatermarkRef.current = 0;
		el.style.minHeight = "";
		const observer = new ResizeObserver(() => {
			const height = el.offsetHeight;
			if (height > heightWatermarkRef.current) heightWatermarkRef.current = height;
			const minHeight = `${heightWatermarkRef.current}px`;
			if (el.style.minHeight !== minHeight) el.style.minHeight = minHeight;
		});
		observer.observe(el);
		cardObserverRef.current = observer;
	}, []);

	const decide = useCallback(
		(decision: PermissionDecisionKind) => {
			if (submitting) return;
			setSubmitting(decision);
			void useChatStore.getState().submitPermissionResponse(pending.requestId, decision);
		},
		[pending.requestId, submitting],
	);

	// Allow quick keyboard decision when the user is not typing inside an input/editor.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (submitting !== null) return;
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
			if (event.key === "Escape") {
				event.preventDefault();
				decide("deny");
			} else if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
				event.preventDefault();
				decide("allow_once");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [decide, submitting]);

	const highRisk = isHighRiskPermission(pending);
	const displayValue = pending.command ?? pending.path ?? pending.value ?? pending.toolName ?? "";
	const surfaceLabel = pending.command
		? "bash"
		: (pending.surface ?? pending.toolName ?? pending.source);

	return (
		<motion.div
			className="flex justify-start"
			initial={{ opacity: 0, y: 10 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.22, ease: "easeOut" }}
		>
			<div
				ref={cardRef}
				className={`w-full max-w-[36.5rem] overflow-hidden rounded-xl border bg-[var(--inno-surface)] ${
					highRisk
						? "border-[color-mix(in_srgb,var(--inno-danger)_36%,var(--inno-border))]"
						: "border-[color-mix(in_srgb,var(--inno-warning)_32%,var(--inno-border))]"
				}`}
			>
				<div className="flex items-center justify-between gap-2.5 border-b border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-3.5 py-2.5">
					<div className="flex min-w-0 items-center gap-2.5">
						<div
							className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${
								highRisk
									? "bg-[color-mix(in_srgb,var(--inno-danger)_14%,transparent)] text-[var(--inno-danger)]"
									: "bg-[color-mix(in_srgb,var(--inno-warning)_14%,transparent)] text-[var(--inno-warning)]"
							}`}
						>
							<ShieldAlert size={15} aria-hidden="true" />
						</div>
						<div className="min-w-0">
							<div className="truncate text-sm font-medium text-[var(--inno-text)]">
								{highRisk ? t("permission.highRiskTitle", "高危操作需要明确授权") : t("permission.title")}
							</div>
							<div className="flex items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
								{surfaceIcon(pending)}
								<span className="font-mono">{surfaceLabel}</span>
							</div>
						</div>
					</div>
					{pending.forwardedFrom ? (
						<span className="shrink-0 rounded-full bg-[var(--inno-surface-muted)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)]">
							{t("permission.fromSubagent", { name: pending.forwardedFrom })}
						</span>
					) : null}
				</div>

				{displayValue ? (
					<div className="px-3.5 py-2.5">
						<pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2 font-mono text-xs text-[var(--inno-text)]">{displayValue}</pre>
					</div>
				) : null}

				<div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-3.5 py-2.5">
					<span className="text-xs text-[var(--inno-text-subtle)]">
						{t("permission.shortcutHint", "Esc 拒绝 · Enter 允许一次")}
					</span>
					<div className="flex items-center gap-2">
						<Button
							variant="ghost"
							size="sm"
							shape="pill"
							disabled={submitting !== null}
							onClick={() => decide("deny")}
						>
							{t("permission.deny")}
						</Button>
						<Button
							variant="secondary"
							size="sm"
							shape="pill"
							disabled={submitting !== null}
							onClick={() => decide("allow_session")}
						>
							{t("permission.allowSession")}
						</Button>
						<Button
							variant={highRisk ? "danger" : "primary"}
							size="sm"
							shape="pill"
							disabled={submitting !== null}
							onClick={() => decide("allow_once")}
						>
							{t("permission.allowOnce")}
						</Button>
					</div>
				</div>
			</div>
		</motion.div>
	);
}
