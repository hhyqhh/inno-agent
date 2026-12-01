import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ConfirmCard, PromptButton } from "./ConfirmCard.js";

export interface PromptConfirmOptions {
	title?: string;
	message: string;
	confirmLabel?: string;
	cancelLabel?: string;
	danger?: boolean;
}

export interface PromptAlertOptions {
	title?: string;
	message: string;
	confirmLabel?: string;
	danger?: boolean;
	variant?: "info" | "success" | "danger";
}

type QueueItem =
	| {
			kind: "confirm";
			title?: string;
			message: string;
			confirmLabel?: string;
			cancelLabel?: string;
			danger?: boolean;
			resolve: (confirmed: boolean) => void;
	  }
	| {
			kind: "alert";
			title?: string;
			message: string;
			confirmLabel?: string;
			danger?: boolean;
			variant?: "info" | "success" | "danger";
			resolve: () => void;
	  };

const queue: QueueItem[] = [];
const listeners = new Set<() => void>();
let hostMountedCount = 0;

function notifyListeners() {
	for (const listener of listeners) listener();
}

function enqueue(item: QueueItem) {
	queue.push(item);
	notifyListeners();
}

function settleCurrent(confirmed: boolean) {
	const current = queue.shift();
	if (!current) return;
	if (current.kind === "confirm") current.resolve(confirmed);
	else current.resolve();
	notifyListeners();
}

/**
 * Unified replacement for `window.confirm`. Falls back to `window.confirm`
 * only when `<PromptHost />` is not mounted (e.g. isolated unit tests).
 */
export function promptConfirm(input: PromptConfirmOptions | string): Promise<boolean> {
	const opts: PromptConfirmOptions = typeof input === "string" ? { message: input } : input;
	if (hostMountedCount === 0 || typeof document === "undefined") {
		return Promise.resolve(typeof window === "undefined" ? true : window.confirm(opts.message));
	}
	return new Promise<boolean>((resolve) => {
		enqueue({ kind: "confirm", ...opts, resolve });
	});
}

/**
 * Unified replacement for `window.alert`. Falls back to `window.alert`
 * only when `<PromptHost />` is not mounted (e.g. isolated unit tests).
 */
export function promptAlert(input: PromptAlertOptions | string): Promise<void> {
	const opts: PromptAlertOptions = typeof input === "string" ? { message: input } : input;
	if (hostMountedCount === 0 || typeof document === "undefined") {
		if (typeof window !== "undefined") window.alert(opts.message);
		return Promise.resolve();
	}
	return new Promise<void>((resolve) => {
		enqueue({ kind: "alert", ...opts, resolve });
	});
}

function promptIcon(item: QueueItem) {
	if (item.kind === "alert") {
		if (item.danger || item.variant === "danger") {
			return <AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />;
		}
		if (item.variant === "success") {
			return <CheckCircle2 size={20} className="shrink-0 text-[var(--inno-success,var(--inno-accent))]" />;
		}
		return <Info size={20} className="shrink-0 text-[var(--inno-accent)]" />;
	}
	return (
		<AlertTriangle
			size={20}
			className={`shrink-0 ${item.danger ? "text-[var(--inno-danger)]" : "text-[var(--inno-warning,var(--inno-accent))]"}`}
		/>
	);
}

/** Global host rendering imperative `promptConfirm` and `promptAlert` modals. */
export function PromptHost() {
	const { t } = useTranslation();
	const [, setTick] = useState(0);

	useEffect(() => {
		hostMountedCount += 1;
		const listener = () => setTick((n) => n + 1);
		listeners.add(listener);
		return () => {
			hostMountedCount = Math.max(0, hostMountedCount - 1);
			listeners.delete(listener);
		};
	}, []);

	const current = queue[0] ?? null;
	const overlayRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (!current) return;
		const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		const container = overlayRef.current;
		const focusables = () => Array.from(
			container?.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])') ?? [],
		);
		focusables().at(-1)?.focus();

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				// Capture phase + stopImmediatePropagation prevents Escape from also
				// closing an underlying scoped <Dialog> beneath PromptHost.
				event.preventDefault();
				event.stopImmediatePropagation();
				settleCurrent(false);
				return;
			}
			if (event.key === "Tab") {
				const list = focusables();
				if (list.length === 0) return;
				const first = list[0];
				const last = list[list.length - 1];
				if (event.shiftKey && document.activeElement === first) {
					event.preventDefault();
					last.focus();
				} else if (!event.shiftKey && document.activeElement === last) {
					event.preventDefault();
					first.focus();
				}
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			previousFocus?.focus?.();
		};
	}, [current]);

	if (!current || typeof document === "undefined") return null;

	const title =
		current.title ??
		(current.kind === "confirm" ? t("common.confirm", "确认") : t("common.notice", "提示"));
	const confirmLabel =
		current.confirmLabel ??
		(current.kind === "confirm" ? t("common.confirm", "确认") : t("common.ok", "知道了"));
	const cancelLabel = current.kind === "confirm" ? (current.cancelLabel ?? t("common.cancel", "取消")) : "";

	return createPortal(
		<div
			ref={overlayRef}
			className="inno-modal-backdrop fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4"
			onClick={() => settleCurrent(false)}
		>
			<ConfirmCard
				role={current.danger ? "alertdialog" : "dialog"}
				ariaModal
				ariaLabel={title}
				icon={promptIcon(current)}
				title={title}
				description={<span className="whitespace-pre-line">{current.message}</span>}
				onClick={(event) => event.stopPropagation()}
				actions={
					<>
						{current.kind === "confirm" ? (
							<PromptButton variant="secondary" onClick={() => settleCurrent(false)}>
								{cancelLabel}
							</PromptButton>
						) : null}
						<PromptButton
							variant={current.danger ? "danger" : "primary"}
							onClick={() => settleCurrent(true)}
						>
							{confirmLabel}
						</PromptButton>
					</>
				}
			/>
		</div>,
		document.body,
	);
}
