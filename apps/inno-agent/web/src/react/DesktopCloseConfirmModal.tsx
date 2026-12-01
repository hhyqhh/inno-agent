import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { settingsStore } from "../stores/settings-store.js";
import { Checkbox, ConfirmCard, PromptButton } from "./ui/index.js";

type CloseAction = "hide" | "quit" | "cancel";

/**
 * Unified confirmation modal for Electron's main-window close prompt
 * (`closeBehavior === "ask"`). Mirrors the risk-confirmation modal styling.
 */
export function DesktopCloseConfirmModal() {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [remember, setRemember] = useState(false);

	useEffect(() => {
		return window.innoDesktop?.onCloseRequest?.(() => {
			setRemember(false);
			setOpen(true);
		});
	}, []);

	const respond = useCallback((action: CloseAction) => {
		setOpen(false);
		const pending = window.innoDesktop?.respondCloseRequest?.(action, remember);
		if (remember && action === "hide") {
			// Wait for the main process to finish persisting closeBehavior before reloading settings.
			if (pending && typeof (pending as PromiseLike<unknown>).then === "function") {
				void (pending as PromiseLike<unknown>).then(() => settingsStore.load());
			} else {
				void settingsStore.load();
			}
		}
	}, [remember]);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				respond("cancel");
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, respond]);

	if (!open || typeof document === "undefined") return null;

	return createPortal(
		<div
			className="inno-modal-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4"
			onClick={() => respond("cancel")}
		>
			<ConfirmCard
				role="dialog"
				ariaModal
				ariaLabel={t("desktop.closeDialog.title")}
				icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-warning,var(--inno-accent))]" />}
				title={t("desktop.closeDialog.message")}
				description={t("desktop.closeDialog.detail")}
				onClick={(event) => event.stopPropagation()}
				actions={
					<>
						<PromptButton variant="secondary" onClick={() => respond("cancel")}>
							{t("desktop.closeDialog.buttons.cancel")}
						</PromptButton>
						<PromptButton variant="secondary" onClick={() => respond("hide")}>
							{t("desktop.closeDialog.buttons.hide")}
						</PromptButton>
						<PromptButton variant="danger" onClick={() => respond("quit")}>
							{t("desktop.closeDialog.buttons.quit")}
						</PromptButton>
					</>
				}
			>
				<label className="flex cursor-pointer select-none items-center gap-2 text-sm text-[var(--inno-text)]">
					<Checkbox
						className="h-[15px] w-[15px] accent-[var(--inno-send-bg)]"
						checked={remember}
						onChange={(event) => setRemember(event.target.checked)}
					/>
					{t("desktop.closeDialog.remember")}
				</label>
			</ConfirmCard>
		</div>,
		document.body,
	);
}
