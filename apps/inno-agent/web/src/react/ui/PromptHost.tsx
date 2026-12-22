import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ConfirmCard, PromptButton } from "./ConfirmCard.js";
import { Dialog } from "./Dialog.js";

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
			id: number;
			kind: "confirm";
			title?: string;
			message: string;
			confirmLabel?: string;
			cancelLabel?: string;
			danger?: boolean;
			resolve: (confirmed: boolean) => void;
	  }
	| {
			id: number;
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
let nextPromptId = 1;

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
		enqueue({ id: nextPromptId++, kind: "confirm", ...opts, resolve });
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
		enqueue({ id: nextPromptId++, kind: "alert", ...opts, resolve });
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
	const currentId = current?.id;
	const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (currentId === undefined) return;
		confirmBtnRef.current?.focus();
	}, [currentId]);

	if (!current || typeof document === "undefined") return null;

	const title =
		current.title ??
		(current.kind === "confirm" ? t("common.confirm", "确认") : t("common.notice", "提示"));
	const confirmLabel =
		current.confirmLabel ??
		(current.kind === "confirm" ? t("common.confirm", "确认") : t("common.ok", "知道了"));
	const cancelLabel = current.kind === "confirm" ? (current.cancelLabel ?? t("common.cancel", "取消")) : "";

	// Render via shared <Dialog> (Radix Dialog) for focus trapping, focus
	// restoration, Escape handling, and stacking above open dialogs.
	return (
		<Dialog
			role={current.danger ? "alertdialog" : "dialog"}
			label={title}
			className="inno-prompt-dialog"
			onClose={() => settleCurrent(false)}
		>
			<ConfirmCard
				icon={promptIcon(current)}
				title={title}
				description={<span className="whitespace-pre-line">{current.message}</span>}
				actions={
					<>
						{current.kind === "confirm" ? (
							<PromptButton variant="secondary" onClick={() => settleCurrent(false)}>
								{cancelLabel}
							</PromptButton>
						) : null}
						<PromptButton
							ref={confirmBtnRef}
							data-autofocus
							variant={current.danger ? "danger" : "primary"}
							onClick={() => settleCurrent(true)}
						>
							{confirmLabel}
						</PromptButton>
					</>
				}
			/>
		</Dialog>
	);
}
