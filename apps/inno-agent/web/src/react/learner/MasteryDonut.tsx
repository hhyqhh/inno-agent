import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgeState } from "../../types/learner.js";
import { Button } from "../ui/index.js";
import { closestMasteryTier, MASTERY_LEVELS, type MasteryTier } from "./profile-utils.js";

/**
 * Semantic ring colors kept crisp and vivid in both light and dark themes.
 * Order matches MASTERY_LEVELS reversed (mastered -> proficient -> familiar -> beginner).
 */
const TIER_RING_COLOR: Record<MasteryTier, string> = {
	mastered: "var(--inno-success)",
	proficient: "var(--inno-accent)",
	familiar: "var(--inno-brand-2)",
	beginner: "color-mix(in srgb, var(--inno-warning) 82%, var(--inno-danger))",
};

const DISPLAY_TIERS: readonly MasteryTier[] = ["mastered", "proficient", "familiar", "beginner"];

export function MasteryDonut({
	knowledge,
	onSelectTier,
	onSelectAll,
}: {
	knowledge: KnowledgeState[];
	onSelectTier: (tier: MasteryTier) => void;
	onSelectAll: () => void;
}) {
	const { t } = useTranslation();
	const total = knowledge.length;

	const segments = useMemo(() => {
		const counts: Record<MasteryTier, number> = {
			beginner: 0,
			familiar: 0,
			proficient: 0,
			mastered: 0,
		};
		for (const item of knowledge) {
			counts[closestMasteryTier(item.mastery)] += 1;
		}
		const nonZeroCount = DISPLAY_TIERS.filter((tier) => counts[tier] > 0).length;
		let offset = 0;
		return DISPLAY_TIERS.map((tier) => {
			const count = counts[tier];
			const pct = total > 0 ? (count / total) * 100 : 0;
			const start = offset;
			offset += pct;
			// Avoid negative dash lengths on tiny slices (<1%) and skip gaps when only one tier is populated.
			const gap = nonZeroCount <= 1 ? 0 : Math.min(1.4, pct * 0.35);
			const dash = Math.max(0, pct - gap);
			return {
				tier,
				count,
				pct,
				pctLabel: total > 0 ? `${Math.round(pct * 10) / 10}%` : "0%",
				dash,
				rest: Math.max(0, 100 - dash),
				offset: -start,
				color: TIER_RING_COLOR[tier],
			};
		});
	}, [knowledge, total]);

	// Keep `MASTERY_LEVELS` referenced cleanly so tier list stays aligned with profile-utils.
	void MASTERY_LEVELS;

	return (
		<div className="flex items-center justify-between gap-6 py-1">
			<div className="relative aspect-square w-[148px] shrink-0">
				<svg viewBox="0 0 140 140" className="h-full w-full" aria-hidden="true">
					<circle
						cx="70"
						cy="70"
						r="56"
						fill="none"
						stroke="var(--inno-surface-muted)"
						strokeWidth="13"
					/>
					{total > 0
						? segments.map((seg) =>
								seg.count > 0 ? (
									<circle
										key={seg.tier}
										pathLength={100}
										cx="70"
										cy="70"
										r="56"
										fill="none"
										stroke={seg.color}
										strokeWidth="13"
										strokeLinecap="butt"
										strokeDasharray={`${seg.dash} ${seg.rest}`}
										strokeDashoffset={seg.offset}
										transform="rotate(-90 70 70)"
										className="cursor-pointer transition-[stroke-width] duration-[var(--inno-dur-fast)] hover:stroke-[16]"
										onClick={() => onSelectTier(seg.tier)}
									>
										<title>
											{t(`profile.knowledge.levels.${seg.tier}`)} · {seg.count}
										</title>
									</circle>
								) : null,
							)
						: null}
				</svg>
				<Button
					variant="ghost"
					size="xs"
					shape="pill"
					onClick={onSelectAll}
					className="absolute inset-[24%] h-auto flex-col gap-0.5 rounded-full p-0 text-xs font-normal text-[var(--inno-text-subtle)] enabled:hover:bg-transparent enabled:hover:text-[var(--inno-accent)]"
				>
					<strong className="text-2xl font-semibold leading-tight tabular-nums text-[var(--inno-text)]">
						{total}
					</strong>
					<span>{t("profile.knowledge.conceptUnit")}</span>
				</Button>
			</div>

			<div className="min-w-0 flex-1 space-y-1">
				{segments.map((seg) => (
					<Button
						key={seg.tier}
						variant="ghost"
						size="xs"
						onClick={() => onSelectTier(seg.tier)}
						className="h-auto w-full justify-between gap-2 rounded-lg px-2 py-1.5 text-inno-caption font-normal text-[var(--inno-text-muted)]"
					>
						<span className="flex min-w-0 items-center gap-2">
							<span
								aria-hidden="true"
								className="h-2.5 w-2.5 shrink-0 rounded-sm"
								style={{ background: seg.color }}
							/>
							<span className="truncate">{t(`profile.knowledge.levels.${seg.tier}`)}</span>
						</span>
						<span className="flex shrink-0 items-center gap-3 tabular-nums">
							<span className="font-medium text-[var(--inno-text)]">{seg.count}</span>
							<span className="w-11 text-right text-xs text-[var(--inno-text-subtle)]">
								{seg.pctLabel}
							</span>
						</span>
					</Button>
				))}
			</div>
		</div>
	);
}
