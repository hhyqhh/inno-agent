import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Dialog, IconButton } from "../ui/index.js";
import { EVENT_TYPE_LABELS, type ParsedRecord, toneBadgeClass } from "./profile-utils.js";

export function RecentRecordsDialog({
	records,
	onClose,
}: {
	records: ParsedRecord[];
	onClose: () => void;
}) {
	const { t } = useTranslation();
	return (
		<Dialog
			label={t("profile.recentRecordsDialog.title", "最近记录")}
			onClose={onClose}
			className="m-auto w-[min(540px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex items-start justify-between px-6 pb-2 pt-5">
				<div>
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">{t("profile.recentRecordsDialog.title", "最近记录")}</h3>
					<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
						{t("profile.recentRecordsDialog.subtitle", "共 {{count}} 条自动沉淀的学习事件", { count: records.length })}
					</p>
				</div>
				<IconButton aria-label={t("common.close", "关闭")} size="xs" shape="pill" onClick={onClose}>
					<X size={16} />
				</IconButton>
			</div>
			<div className="inno-stable-scroll max-h-[62vh] overflow-y-auto px-6 pb-5 pt-2">
				{records.length === 0 ? (
					<p className="py-10 text-center text-sm text-[var(--inno-text-subtle)]">
						{t("profile.recentRecordsDialog.empty", "暂无最近记录")}
					</p>
				) : (
					<ul className="divide-y divide-[var(--inno-border)]">
						{records.map((rec, idx) => {
							const meta = rec.eventType ? EVENT_TYPE_LABELS[rec.eventType] : undefined;
							return (
								<li key={`${rec.raw}-${idx}`} className="py-2.5 first:pt-1 last:pb-1">
									<p className="break-words text-sm leading-relaxed text-[var(--inno-text)]">
										{rec.content}
									</p>
									{rec.eventType || rec.date ? (
										<div className="mt-1 flex items-center gap-2">
											{rec.eventType ? (
												<span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${toneBadgeClass(meta?.tone ?? "neutral")}`}>
													{meta?.label ?? rec.eventType}
												</span>
											) : null}
											{rec.date ? (
												<time dateTime={rec.date} className="ml-auto shrink-0 text-xs tabular-nums text-[var(--inno-text-subtle)]">
													{rec.date}
												</time>
											) : null}
										</div>
									) : null}
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</Dialog>
	);
}
