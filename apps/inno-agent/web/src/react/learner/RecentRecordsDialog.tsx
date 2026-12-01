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
	return (
		<Dialog
			label="最近记录"
			onClose={onClose}
			className="m-auto w-full max-w-[540px] rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-0 text-[var(--inno-text)] shadow-xl backdrop:bg-black/40"
		>
			<div className="flex items-center justify-between border-b border-[var(--inno-border)] px-5 py-4">
				<div>
					<h3 className="text-base font-semibold text-[var(--inno-text)]">最近记录</h3>
					<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
						共 {records.length} 条自动沉淀的学习事件
					</p>
				</div>
				<IconButton aria-label="关闭" size="xs" onClick={onClose}>
					<X size={16} />
				</IconButton>
			</div>
			<div className="max-h-[62vh] overflow-y-auto px-5 py-3">
				{records.length === 0 ? (
					<p className="py-10 text-center text-sm text-[var(--inno-text-subtle)]">
						暂无最近记录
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
