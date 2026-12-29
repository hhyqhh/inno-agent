import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MessageSquareText, X } from "lucide-react";
import { useLearnerStore } from "../../stores/learner-store.js";
import type { Misconception, MisconceptionStatus } from "../../types/learner.js";
import { Button, Dialog, filterPillClass, IconButton, Spinner } from "../ui/index.js";

const EDITABLE_STATUSES: readonly MisconceptionStatus[] = ["active", "repairing", "resolved"];

export function MisconceptionDetailDialog({
	item,
	conceptLabel,
	onClose,
	onLaunchRepair,
}: {
	item: Misconception;
	conceptLabel?: string;
	onClose: () => void;
	onLaunchRepair: (item: Misconception, conceptLabel?: string) => void;
}) {
	const { t } = useTranslation();
	const [status, setStatus] = useState<MisconceptionStatus>(item.status);
	const [saving, setSaving] = useState(false);

	async function handleSave() {
		if (status === item.status) {
			onClose();
			return;
		}
		setSaving(true);
		try {
			await useLearnerStore.getState().patchMisconception(item.misconception_id, { status });
			onClose();
		} finally {
			setSaving(false);
		}
	}

	return (
		<Dialog
			label={t("profile.sections.misconceptions")}
			onClose={onClose}
			className="m-auto flex max-h-[min(86vh,640px)] w-[min(500px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-border)] px-6 py-4">
				<h3 className="text-base font-semibold text-[var(--inno-text)]">
					{t("profile.sections.misconceptions")}
				</h3>
				<IconButton
					aria-label={t("common.close")}
					title={t("common.close")}
					size="xs"
					shape="pill"
					onClick={onClose}
				>
					<X size={16} />
				</IconButton>
			</div>

			<div className="inno-stable-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
				<div className="space-y-1">
					<h4 className="break-words text-base font-semibold leading-snug text-[var(--inno-text)]">
						{item.description}
					</h4>
					{conceptLabel ? (
						<p className="text-inno-caption text-[var(--inno-text-subtle)]">{conceptLabel}</p>
					) : null}
				</div>

				{item.repair_strategy ? (
					<div className="space-y-1.5">
						<div className="text-inno-caption font-medium text-[var(--inno-text-muted)]">
							{t("profile.misconceptions.repair")}
						</div>
						<p className="rounded-xl bg-[var(--inno-surface-muted)]/75 px-3.5 py-3 text-sm leading-relaxed text-[var(--inno-text)]">
							{item.repair_strategy}
						</p>
					</div>
				) : null}

				<div className="flex flex-wrap items-center gap-3">
					<span className="shrink-0 text-inno-caption font-medium text-[var(--inno-text-muted)]">
						{t("profile.misconceptions.status")}
					</span>
					<div
						role="group"
						aria-label={t("profile.misconceptions.status")}
						className="flex flex-wrap items-center gap-1.5"
					>
						{EDITABLE_STATUSES.map((opt) => {
							const active = status === opt;
							return (
								<Button
									key={opt}
									variant="ghost"
									size="sm"
									shape="pill"
									aria-pressed={active}
									onClick={() => setStatus(opt)}
									className={filterPillClass(active)}
								>
									{t(`profile.misconceptions.statusOptions.${opt}`)}
								</Button>
							);
						})}
					</div>
				</div>
			</div>

			<div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--inno-border)] px-6 py-4">
				<Button
					variant="ghost"
					size="sm"
					shape="pill"
					onClick={() => {
						onClose();
						onLaunchRepair(item, conceptLabel);
					}}
					className="text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
				>
					<MessageSquareText size={14} aria-hidden="true" />
					<span>{t("profile.actions.startRepair")}</span>
				</Button>
				<div className="flex items-center gap-2">
					<Button variant="secondary" size="sm" shape="pill" onClick={onClose} disabled={saving}>
						{t("common.cancel")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" onClick={() => void handleSave()} disabled={saving}>
						{saving ? <Spinner size={13} /> : null}
						<span>{t("common.save")}</span>
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
