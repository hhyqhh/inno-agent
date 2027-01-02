import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../platform/desktop-bridge.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { Checkbox, ConfirmCard, Dialog, PromptButton, Radio, cn } from "./ui/index.js";

type CloseChoice = "hide" | "quit";
type CloseAction = CloseChoice | "cancel";

/**
 * Unified confirmation modal for Electron's main-window close prompt
 * (`closeBehavior === "ask"`). Presents two mutually exclusive choice cards
 * ("Close window" vs "Quit app") paired with a single dynamic primary CTA.
 */
export function DesktopCloseConfirmModal() {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [choice, setChoice] = useState<CloseChoice>("hide");
	const [remember, setRemember] = useState(false);

	useEffect(() => {
		return getDesktopBridge()?.onCloseRequest?.(() => {
			setChoice("hide");
			setRemember(false);
			setOpen(true);
		});
	}, []);

	const respond = useCallback((action: CloseAction) => {
		setOpen(false);
		const pending = getDesktopBridge()?.respondCloseRequest?.(action, remember);
		if (remember && action === "hide") {
			// Wait for the main process to finish persisting closeBehavior before reloading settings.
			if (pending && typeof (pending as PromiseLike<unknown>).then === "function") {
				void (pending as PromiseLike<unknown>).then(() => useSettingsStore.getState().load());
			} else {
				void useSettingsStore.getState().load();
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

	const isQuit = choice === "quit";
	const options: Array<{ value: CloseChoice; title: string; desc: string; risk?: boolean }> = [
		{
			value: "hide",
			title: t("desktop.closeDialog.buttons.hide", "关闭窗口"),
			desc: t("desktop.closeDialog.hideDesc", "保留后台服务，稍后可从托盘重新打开。"),
		},
		{
			value: "quit",
			title: t("desktop.closeDialog.buttons.quit", "退出应用"),
			desc: t("desktop.closeDialog.quitDesc", "停止后台服务，正在运行的任务可能中断。"),
			risk: true,
		},
	];

	return (
		<Dialog
			label={t("desktop.closeDialog.title")}
			className="inno-prompt-dialog"
			onClose={() => respond("cancel")}
		>
			<ConfirmCard
				title={t("desktop.closeDialog.message")}
				description={t("desktop.closeDialog.subtitle", "选择关闭窗口后，应用是否继续在后台运行。")}
				onClose={() => respond("cancel")}
				closeLabel={t("common.close", "关闭")}
				actions={
					<>
						<PromptButton variant="secondary" onClick={() => respond("cancel")}>
							{t("desktop.closeDialog.buttons.cancel")}
						</PromptButton>
						<PromptButton
							variant={isQuit ? "danger" : "primary"}
							onClick={() => respond(choice)}
						>
							{isQuit
								? t("desktop.closeDialog.buttons.quit")
								: t("desktop.closeDialog.buttons.hide")}
						</PromptButton>
					</>
				}
			>
				<div
					role="radiogroup"
					aria-label={t("desktop.closeDialog.message")}
					className="grid gap-2"
				>
					{options.map((opt) => {
						const selected = choice === opt.value;
						return (
							<label
								key={opt.value}
								className={cn(
									"flex cursor-pointer items-center gap-3 inno-corner-md border px-3.5 py-3 transition-[background-color,border-color,transform] duration-[var(--inno-dur-ui)] ease-inno-out motion-safe:active:scale-[0.992]",
									selected
										? opt.risk
											? "border-[color-mix(in_srgb,var(--inno-danger-solid,#cf3438)_48%,transparent)] bg-inno-danger-bg"
											: "border-inno-accent bg-inno-accent-soft/55"
										: "border-inno-border bg-inno-surface hover:bg-inno-surface-muted",
								)}
							>
								<span className="min-w-0 flex-1">
									<span className="block text-inno-caption font-semibold text-inno-text">
										{opt.title}
									</span>
									<span className="mt-0.5 block text-xs leading-relaxed text-inno-text-subtle">
										{opt.desc}
									</span>
								</span>
								<Radio
									name="desktop-close-choice"
									checked={selected}
									onChange={() => setChoice(opt.value)}
									className="shrink-0"
								/>
							</label>
						);
					})}
				</div>

				<div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
					<label className="flex cursor-pointer select-none items-center gap-2 text-inno-caption text-inno-text">
						<Checkbox
							checked={remember}
							onChange={(event) => setRemember(event.target.checked)}
						/>
						{t("desktop.closeDialog.remember")}
					</label>
					{remember ? (
						<span className="text-xs text-inno-text-subtle">
							{t("desktop.closeDialog.rememberHint", "可在「设置 › 通用」中修改")}
						</span>
					) : null}
				</div>
			</ConfirmCard>
		</Dialog>
	);
}
