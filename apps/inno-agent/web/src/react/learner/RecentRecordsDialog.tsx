import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Dialog, IconButton, useScrollEdgeFade } from "../ui/index.js";
import { EVENT_TYPE_LABELS, type ParsedRecord } from "./profile-utils.js";

export function RecentRecordsDialog({
	records,
	onClose,
}: {
	records: ParsedRecord[];
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const scrollBodyRef = useScrollEdgeFade<HTMLDivElement>();

	return (
		<Dialog
			label={t("profile.recentRecordsDialog.title", "最近记录")}
			onClose={onClose}
			className="m-auto flex max-h-[min(85vh,680px)] w-[min(500px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-2 pt-5">
				<div>
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
						{t("profile.recentRecordsDialog.title", "最近记录")}
					</h3>
					<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
						{t("profile.recentRecordsDialog.subtitle", "共 {{count}} 条自动沉淀的学习事件", {
							count: records.length,
						})}
					</p>
				</div>
				<IconButton
					aria-label={t("common.close", "关闭")}
					title={t("common.close", "关闭")}
					size="xs"
					shape="pill"
					onClick={onClose}
				>
					<X size={16} />
				</IconButton>
			</div>

			<div
				ref={scrollBodyRef}
				className="inno-stable-scroll inno-scroll-edge-fade min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-3 [--inno-scroll-fade-top-size:20px]"
			>
				{records.length === 0 ? (
					<p className="py-10 text-center text-sm text-[var(--inno-text-subtle)]">
						{t("profile.recentRecordsDialog.empty", "暂无最近记录")}
					</p>
				) : (
					<ul className="ml-1.5">
						{records.map((rec, idx) => {
							const meta = rec.eventType ? EVENT_TYPE_LABELS[rec.eventType] : undefined;
							const hasHeader = Boolean(rec.eventType || rec.date);
							return (
								<li
									key={`${rec.raw}-${idx}`}
									className="relative pb-5 pl-[22px] pt-1 last:pb-1 before:pointer-events-none before:absolute before:left-[-4.5px] before:top-[10px] before:z-[1] before:h-[9px] before:w-[9px] before:rounded-full before:bg-[var(--inno-accent)] before:ring-4 before:ring-[var(--inno-accent-soft)] before:content-[''] after:pointer-events-none after:absolute after:bottom-[-10px] after:left-0 after:top-[18px] after:w-px after:bg-[var(--inno-border)] after:content-[''] last:after:hidden"
								>
									{hasHeader ? (
										<div className="flex items-baseline justify-between gap-3">
											{rec.eventType ? (
												<span className="text-sm font-medium text-[var(--inno-text)]">
													{meta?.label ?? rec.eventType}
												</span>
											) : null}
											{rec.date ? (
												<time
													dateTime={rec.date}
													className="ml-auto shrink-0 text-xs tabular-nums text-[var(--inno-text-subtle)]"
												>
													{rec.date}
												</time>
											) : null}
										</div>
									) : null}
									<p
										className={`break-words leading-relaxed ${
											hasHeader
												? "mt-1 text-inno-caption text-[var(--inno-text-muted)]"
												: "text-sm text-[var(--inno-text)]"
										}`}
									>
										{rec.content}
									</p>
								</li>
							);
						})}
					</ul>
				)}
			</div>
		</Dialog>
	);
}
