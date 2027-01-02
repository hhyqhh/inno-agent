import { useEffect, useId, useRef } from "react";
import { motion, useReducedMotionConfig } from "motion/react";
import { AssetIcon, cn, useUITransition } from "../ui/index.js";
import type { TFunction } from "i18next";
import type { SubagentRunStatus } from "../../types/subagent.js";
import { GitBranch } from "lucide-react";
import { SUBAGENT_MODE_ICONS } from "../workspace-tab-icons.js";
export const statusTone = {
	completed: "text-inno-success",
	failed: "text-inno-danger",
	paused: "text-inno-warning",
	waiting: "text-inno-warning",
	queued: "text-inno-text-subtle",
	stopped: "text-inno-text-subtle",
	running: "text-inno-accent",
};

export function subagentStatusLabel(status: SubagentRunStatus, t: TFunction) {
	switch (status) {
		case "running": return t("chat.subagent.status.running", "运行中");
		case "queued": return t("chat.subagent.status.queued", "排队中");
		case "waiting": return t("chat.subagent.status.waiting", "待回应");
		case "paused": return t("chat.subagent.status.paused", "已暂停");
		case "completed": return t("chat.subagent.status.completed", "已完成");
		case "failed": return t("chat.subagent.status.failed", "失败");
		case "stopped": return t("chat.subagent.status.stopped", "已停止");
	}
}

const statusShapes = {
	completed: <path d="m7.4 12.2 3.1 3.1 6.2-6.6" />,
	failed: <path d="m8.9 8.9 6.2 6.2m0-6.2-6.2 6.2" />,
	stopped: <rect x="8.5" y="8.5" width="7" height="7" rx="1.6" fill="currentColor" stroke="none" />,
	paused: <path d="M9.7 8.7v6.6m4.6-6.6v6.6" strokeWidth="2.6" />,
	queued: <path d="M12 6.8V12l3.5 2" />,
	waiting: <path d="M12 7v5.6m0 3.9v.1" strokeWidth="2.6" />,
};

/** Keep the central spark still while one satellite moves around it. */
export function SubagentRelayMark({ status, size = 18 }: { status: SubagentRunStatus; size?: number }) {
	const id = useId();
	const transition = useUITransition("modal");
	// Skip entrance scaling when historical settled cards first mount during a session switch;
	// animate only when the status genuinely transitions while mounted.
	const prevStatusRef = useRef(status);
	const statusChanged = prevStatusRef.current !== status;
	useEffect(() => {
		prevStatusRef.current = status;
	}, [status]);
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true"
			className={cn("shrink-0 overflow-visible", statusTone[status])}>
			{status === "running" ? (
				<>
					<defs>
						<linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
							<stop stopColor="var(--inno-brand-1)" />
							<stop offset="1" stopColor="var(--inno-brand-2)" />
						</linearGradient>
					</defs>
					<circle cx="12" cy="12" r="9.4" stroke="currentColor" opacity=".18" strokeWidth="1.75" />
					<path fill={"url(#" + id + ")"} d="M11.3 5.9q.7-1.9 1.4 0c1 3.3 2.1 4.4 5.4 5.4q1.9.7 0 1.4c-3.3 1-4.4 2.1-5.4 5.4q-.7 1.9-1.4 0c-1-3.3-2.1-4.4-5.4-5.4q-1.9-.7 0-1.4c3.3-1 4.4-2.1 5.4-5.4Z" />
					<g className="origin-center motion-safe:animate-spin motion-safe:[animation-duration:calc(var(--inno-dur-modal)*12)]">
						<path d="M3.1 9a9.4 9.4 0 0 1 15.6-3.6" stroke={"url(#" + id + ")"} strokeWidth="1.9" strokeLinecap="round" />
						<circle cx="18.7" cy="5.4" r="2.55" fill="var(--inno-brand-2)" />
					</g>
				</>
			) : (
				<motion.g key={status} initial={statusChanged ? { opacity: 0.5, scale: 0.86 } : false} animate={{ opacity: 1, scale: 1 }}
					transition={transition} style={{ transformOrigin: "center" }} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.15">
					<circle cx="12" cy="12" r="9.6" strokeWidth="1.65" fill="currentColor" fillOpacity=".1"
						strokeDasharray={status === "queued" ? "3.4 2.65" : undefined} />
					{statusShapes[status]}
				</motion.g>
			)}
		</svg>
	);
}

/** Static multi-color glossy constellation icons matching `subagent.svg`. */
export function SubagentModeIcon({ mode, size = 24 }: { mode: "parallel" | "chain" | "workflow"; size?: number }) {
	return (
		<AssetIcon
			src={SUBAGENT_MODE_ICONS[mode]}
			size={size}
			fallback={<GitBranch size={Math.round(size * 0.72)} />}
		/>
	);
}

const segmentSurface: Record<SubagentRunStatus, string> = {
	running: "bg-[color-mix(in_srgb,var(--inno-brand-1)_22%,transparent)]",
	waiting: "bg-[linear-gradient(90deg,#fbbf24,#ea7026)] shadow-[0_1px_4px_color-mix(in_srgb,#f59e0b_28%,transparent)]",
	paused: "bg-[linear-gradient(90deg,#fbbf24,#ea7026)] shadow-[0_1px_4px_color-mix(in_srgb,#f59e0b_28%,transparent)]",
	completed: "bg-[linear-gradient(90deg,#34d399,#0d9488)] shadow-[0_1px_4px_color-mix(in_srgb,#10b981_28%,transparent)]",
	failed: "bg-[linear-gradient(90deg,#fb7185,#e11d48)] shadow-[0_1px_4px_color-mix(in_srgb,#e11d48_26%,transparent)]",
	queued: "bg-[color-mix(in_srgb,var(--inno-text)_11%,transparent)]",
	stopped: "bg-inno-text-faint/55",
};

/** Unclipped multi-segment capsule bar shared by subagent cards, status pill, and todo checklist. */
export function StatusProgressBar({ items }: { items: ReadonlyArray<{ key: string | number; status: SubagentRunStatus }> }) {
	const reduced = useReducedMotionConfig();
	return (
		<span aria-hidden="true" className={cn("flex h-1 w-full items-center", items.length > 8 ? "gap-1" : "gap-1.5")}>
			{items.map((item) => (
				<span
					key={item.key}
					className={cn(
						"relative h-full flex-1 rounded-full transition-[background-color,box-shadow,opacity] duration-[var(--inno-dur-modal)] motion-reduce:transition-none",
						item.status === "running" && "overflow-hidden",
						segmentSurface[item.status],
					)}
				>
					{item.status === "running" && (
						<>
							<span className={cn("absolute inset-0 rounded-full bg-[linear-gradient(90deg,var(--inno-brand-1),var(--inno-brand-2))]", !reduced && "hidden motion-reduce:block")} />
							{!reduced && (
								<motion.span
									className="motion-reduce:hidden absolute inset-y-0 left-0 w-1/2 rounded-full bg-[linear-gradient(90deg,transparent,var(--inno-brand-1),var(--inno-brand-2),transparent)]"
									initial={{ x: "-100%" }}
									animate={{ x: "200%" }}
									transition={{ duration: 1.35, repeat: Infinity, ease: "linear" }}
								/>
							)}
						</>
					)}
				</span>
			))}
		</span>
	);
}
