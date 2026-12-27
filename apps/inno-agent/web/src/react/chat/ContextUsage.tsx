import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpDown, Gauge, Timer, X, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Tooltip, useTooltipDelay } from "../ui/index.js";
import { useContextUsage } from "./useContextUsage.js";

export function formatContextTokens(value: number): string {
	if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
	if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
	return String(Math.round(value));
}

export function formatLatencyMs(ms: number): string {
	if (ms >= 10_000) return `${(ms / 1_000).toFixed(1)}s`;
	if (ms >= 1_000) return `${(ms / 1_000).toFixed(2).replace(/0$/, "")}s`;
	return `${Math.round(ms)}ms`;
}

export function formatTokensPerSec(rate: number): string {
	if (rate >= 100) return String(Math.round(rate));
	return rate.toFixed(1);
}

function formatSummaryTokens(value: number): string {
	if (value >= 1_000_000) return `${Math.round(value / 1_000_000)}M`;
	if (value >= 1_000) return `${Math.round(value / 1_000)}k`;
	return String(Math.round(value));
}

const CONTEXT_CATEGORY_BG: Record<string, string> = {
	system: "bg-[#08b99a]",
	tools: "bg-[#e9b563]",
	messages: "bg-[#8657ff]",
	mcp: "bg-[#27c4d8]",
	skills: "bg-[#5383ff]",
};

/** Mount with a session/model key so an old session's numbers can never flash. */
export function ContextUsage({ sessionId, streaming, revision, modelKey, activating = false }: { sessionId: string; streaming: boolean; revision: string; modelKey?: string; activating?: boolean }) {
	const { t } = useTranslation();
	const { data, loading, failed, detailsLoaded, refresh } = useContextUsage(sessionId, streaming, revision, modelKey, activating);
	const [open, setOpen] = useState(false);
	const [hint, setHint] = useState(false);
	const hoverDelay = useTooltipDelay("info");
	const hintTimerRef = useRef<number | null>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLDivElement>(null);
	const closeButton = useRef<HTMLButtonElement>(null);
	const skipNextFocusHint = useRef(false);
	const clearHintTimer = () => {
		if (hintTimerRef.current !== null) {
			window.clearTimeout(hintTimerRef.current);
			hintTimerRef.current = null;
		}
	};
	const scheduleHint = () => {
		clearHintTimer();
		if (hoverDelay <= 0) {
			setHint(true);
			return;
		}
		hintTimerRef.current = window.setTimeout(() => {
			hintTimerRef.current = null;
			setHint(true);
		}, hoverDelay);
	};
	const hideHint = () => {
		clearHintTimer();
		setHint(false);
	};
	useEffect(() => () => clearHintTimer(), []);
	const id = useId();
	const [position, setPosition] = useState({ left: 8, top: 8, maxHeight: 480, width: 336 });
	const [side, setSide] = useState<"top" | "bottom">("top");
	const percent = data?.status === "ready" ? data.percent : null;
	const known = percent !== null && percent !== undefined && data?.tokens !== null;
	const percentage = known ? `${percent.toFixed(1)}%` : "—";
	const remainingPercentage = known ? `${Math.max(0, 100 - percent).toFixed(1)}%` : "—";
	const amount = data?.tokens != null && data.contextWindow != null
		? `${formatContextTokens(data.tokens)} / ${formatContextTokens(data.contextWindow)}` : "—";
	const summaryAmount = data?.tokens != null && data.contextWindow != null
		? `${formatSummaryTokens(data.tokens)} / ${formatSummaryTokens(data.contextWindow)}` : "—";
	const status = loading ? "loading" : failed ? "failed" : data?.status === "pending" ? "pending" : data?.status === "inactive" ? "inactive" : "unavailable";
	const summary = known ? t("contextUsage.summary", {
		percent: `${Number(percent.toFixed(1))}%`,
		remaining: remainingPercentage,
		amount: summaryAmount,
	}) : t(`contextUsage.${status}`);
	const close = () => {
		setOpen(false);
		hideHint();
		if (trigger.current) {
			skipNextFocusHint.current = true;
			trigger.current.focus({ preventScroll: true });
		}
	};
	const handleClick = () => {
		if (!known) return;
		hideHint();
		if (!detailsLoaded) {
			void refresh().then((latest) => {
				if (latest?.status === "ready" && latest.sessionId === sessionId) setOpen(true);
			});
			return;
		}
		setOpen(!open);
	};

	useLayoutEffect(() => {
		if (!open && !hint) return;
		const update = () => {
			if (!trigger.current) return;
			const rect = trigger.current.getBoundingClientRect();
			const view = window.visualViewport;
			const viewportLeft = view?.offsetLeft ?? 0;
			const viewportTop = view?.offsetTop ?? 0;
			const viewportWidth = view?.width ?? window.innerWidth;
			const width = Math.min(open ? 336 : known ? 240 : 180, viewportWidth - 16);
			const maxHeight = Math.max(0, (view?.height ?? window.innerHeight) - 16);
			const height = Math.min(panel.current?.offsetHeight || (open ? 480 : 40), maxHeight);
			const maxTop = viewportTop + maxHeight + 8 - height;
			const above = rect.top - height - 10;
			const maxLeft = viewportLeft + viewportWidth - width - 8;
			const left = rect.left + (rect.width - width) / 2;
			const placedAbove = above >= viewportTop + 8;
			setSide(placedAbove ? "top" : "bottom");
			setPosition({
				left: Math.max(viewportLeft + 8, Math.min(left, maxLeft)),
				top: Math.max(viewportTop + 8, Math.min(placedAbove ? above : rect.bottom + 10, maxTop)),
				width, maxHeight,
			});
		};
		update();
		const observer = new ResizeObserver(update);
		if (panel.current) observer.observe(panel.current);
		window.addEventListener("resize", update);
		window.addEventListener("scroll", update, true);
		window.visualViewport?.addEventListener("resize", update);
		window.visualViewport?.addEventListener("scroll", update);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", update);
			window.removeEventListener("scroll", update, true);
			window.visualViewport?.removeEventListener("resize", update);
			window.visualViewport?.removeEventListener("scroll", update);
		};
	}, [open, hint, known]);

	useEffect(() => {
		if (!open) return;
		closeButton.current?.focus({ preventScroll: true });
		const dismiss = (event: PointerEvent) => {
			if (!trigger.current?.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) {
				setOpen(false); setHint(false);
			}
		};
		const keyboard = (event: KeyboardEvent) => {
			if (event.key === "Escape") { event.preventDefault(); close(); }
			// The read-only dialog has one focusable control. Keep keyboard focus
			// here until dismissed; outside pointer clicks still close the popover.
			if (event.key === "Tab") { event.preventDefault(); closeButton.current?.focus(); }
		};
		document.addEventListener("pointerdown", dismiss);
		document.addEventListener("keydown", keyboard);
		return () => { document.removeEventListener("pointerdown", dismiss); document.removeEventListener("keydown", keyboard); };
	}, [open]);

	const fill = known ? Math.max(0, Math.min(100, percent)) : 0;
	const cache = data?.status === "ready" ? data.cache : undefined;
	const speed = data?.status === "ready" ? data.speed : undefined;
	const hasMetrics = Boolean(known && (cache || speed));
	const cacheHit = cache?.hitPercent ?? null;
	const latestCacheHit = cache?.latestHitPercent ?? null;
	const cacheTone = cacheHit === null ? "muted" : cacheHit >= 70 ? "good" : cacheHit < 30 ? "warn" : "neutral";
	const totalInputAll = cache ? cache.inputTokens + cache.readTokens + cache.writeTokens : 0;
	const totalCumulative = cache ? totalInputAll + cache.outputTokens : 0;

	const tooltipPerfParts: string[] = [];
	if (cacheHit !== null) {
		tooltipPerfParts.push(t("contextUsage.tooltipCache", { percent: `${cacheHit.toFixed(1)}%` }));
	}
	if (speed?.latestTokensPerSec != null) {
		tooltipPerfParts.push(t("contextUsage.tooltipSpeed", { speed: formatTokensPerSec(speed.latestTokensPerSec) }));
	}
	const tooltipPerfLine = tooltipPerfParts.join(" · ");

	// Only render token breakdown tooltip when cache telemetry was actually reported;
	// otherwise let the Tooltip fall back to `noCacheReported`.
	const cacheTooltipText = cache && cacheHit !== null
		? t("contextUsage.metrics.cacheDetail", {
			read: cache.readTokens.toLocaleString(),
			write: cache.writeTokens.toLocaleString(),
			fresh: cache.inputTokens.toLocaleString(),
		})
		: "";
	const cumulativeTooltipText = cache
		? t("contextUsage.metrics.cumulativeDetail", {
			input: totalInputAll.toLocaleString(),
			cached: cache.readTokens.toLocaleString(),
			output: cache.outputTokens.toLocaleString(),
		})
		: "";

	const cachePrimaryToneClass =
		cacheTone === "good"
			? "font-semibold text-inno-success"
			: cacheTone === "warn"
				? "font-semibold text-inno-warning"
				: cacheTone === "muted"
					? "font-normal text-inno-text-subtle"
					: "font-medium text-inno-text";

	return <>
		<button
			ref={trigger}
			type="button"
			className="inno-context-trigger inline-flex items-center justify-center shrink-0 w-9 h-9 border-0 rounded-full bg-transparent text-inno-text-muted cursor-pointer transition-[background-color,color] duration-[120ms] ease-out motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2 active:bg-[radial-gradient(circle_14px,var(--inno-surface-muted)_0_100%,transparent_100%)] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[radial-gradient(circle_14px,var(--inno-surface-muted)_0_100%,transparent_100%)] [@media(hover:hover)_and_(pointer:fine)]:hover:text-inno-text"
			aria-label={`${t("contextUsage.title")} · ${summary}`}
			aria-haspopup={known ? "dialog" : undefined} aria-expanded={known ? open : undefined} aria-controls={open ? id : undefined}
			onClick={handleClick} onMouseEnter={scheduleHint} onMouseLeave={hideHint}
			onFocus={() => {
				if (skipNextFocusHint.current) {
					skipNextFocusHint.current = false;
					return;
				}
				clearHintTimer();
				setHint(true);
			}} onBlur={hideHint} onKeyDown={(event) => { if (event.key === "Escape") hideHint(); }}>
			<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
				<circle cx="12" cy="12" r="9" fill="none" stroke="var(--inno-border)" strokeWidth="2.5" />
				<circle cx="12" cy="12" r="9" fill="none" stroke={fill >= 95 ? "#dc6464" : fill >= 80 ? "#d99a35" : "currentColor"}
					strokeWidth="2.5" strokeLinecap="round" pathLength="100" strokeDasharray={`${fill} 100`} transform="rotate(-90 12 12)" opacity={fill ? 1 : 0} />
			</svg>
		</button>
		{(open || hint) && createPortal(open ? <div ref={panel} id={id} role="dialog" aria-labelledby={`${id}-title`} className="inno-popover-surface border border-inno-border rounded-xl bg-inno-bg shadow-inno-soft text-inno-text inno-context-panel inno-stable-scroll fixed z-[180] box-border overflow-auto p-[18px] origin-bottom data-[side=bottom]:origin-top" data-side={side} style={position}>
			<div className="inno-context-header flex items-center justify-between gap-3 mb-3">
				<h3 id={`${id}-title`} className="m-0 text-sm font-medium text-inno-text">{t("contextUsage.title")}</h3>
				<button ref={closeButton} type="button" className="inno-context-close inline-flex items-center justify-center shrink-0 w-7 h-7 -mr-1.5 border-0 rounded-full bg-transparent text-inno-text-muted cursor-pointer transition-[background-color,color] duration-[120ms] ease-out motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-inno-accent focus-visible:outline-offset-2 active:bg-inno-surface-muted [@media(hover:hover)_and_(pointer:fine)]:hover:bg-inno-surface-muted [@media(hover:hover)_and_(pointer:fine)]:hover:text-inno-text" aria-label={t("contextUsage.close")} onClick={close}><X size={18} /></button>
			</div>
			<div className="inno-context-total flex flex-wrap items-baseline gap-2.5 tabular-nums">
				<strong className="text-[calc(var(--inno-ui-font-size)*2+2px)] leading-[1.2] font-semibold tracking-[-1px]">{percentage}</strong>
				<span className="text-inno-text-muted text-xs">{known ? t("contextUsage.used", { amount }) : t(`contextUsage.${status}`)}</span>
			</div>
			<div className="inno-context-bar flex h-2 mt-3 overflow-hidden rounded-full bg-inno-surface-muted [&>span]:shrink-0 [&>span+span]:shadow-[-1px_0_0_var(--inno-surface)]" role="meter" aria-label={t("contextUsage.title")} aria-valuemin={0} aria-valuemax={100}
				aria-valuenow={known ? fill : undefined} aria-valuetext={summary}>
				{known && data?.breakdown.map((part) => <span key={part.id} className={`inno-context-color-${part.id} ${CONTEXT_CATEGORY_BG[part.id] ?? ""}`}
					style={{ width: `${part.percent * (percent > 100 ? 100 / percent : 1)}%` }} />)}
			</div>
			{known && <ul className="inno-context-breakdown list-none p-0 mt-3.5 mb-0">{data?.breakdown.map((part) => <li key={part.id} className="flex items-center gap-2.5 py-[5px] text-sm">
				<span className={`inno-context-dot inno-context-color-${part.id} w-2 h-2 rounded-full shrink-0 ${CONTEXT_CATEGORY_BG[part.id] ?? ""}`} /><span>{t(`contextUsage.categories.${part.id}`)}</span>
				<Tooltip label={`${part.tokens.toLocaleString()} tokens`} tier="passive"><span className="inno-context-part-value ml-auto text-inno-text-muted tabular-nums">{part.percent.toFixed(1)}%</span></Tooltip>
			</li>)}</ul>}
			{hasMetrics && <section className="inno-context-metrics mt-3 pt-3 border-t border-inno-border" aria-labelledby={`${id}-metrics-title`}>
				<div className="inno-context-metrics-head flex items-center justify-between gap-2 mb-2">
					<h3 id={`${id}-metrics-title`} className="m-0 text-sm font-medium text-inno-text">{t("contextUsage.metrics.sectionTitle")}</h3>
					{cache && cache.turns > 0 && <span className="inno-context-metrics-turns text-inno-micro font-normal text-inno-text-subtle tabular-nums">{t("contextUsage.metrics.turns", { count: cache.turns })}</span>}
				</div>
				<ul className="inno-context-metrics-list list-none m-0 p-0">
					<li className="inno-context-metric-row flex items-center justify-between gap-2.5 py-[5px] text-sm" data-tone={cacheTone}>
						<span className="inno-context-metric-label inline-flex items-center gap-2 min-w-0 text-inno-text">
							<Zap size={13} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
							<span>{t("contextUsage.metrics.cacheHit")}</span>
						</span>
						<Tooltip label={cacheTooltipText || t("contextUsage.metrics.noCacheReported")} tier="passive">
							<span className="inno-context-metric-values inline-flex items-baseline gap-1.5 ml-auto tabular-nums whitespace-nowrap">
								<span className={`inno-context-metric-primary text-sm ${cachePrimaryToneClass}`}>
									{cacheHit !== null ? `${cacheHit.toFixed(1)}%` : "—"}
								</span>
								{latestCacheHit !== null && <span className="inno-context-metric-secondary text-inno-micro text-inno-text-subtle">
									{t("contextUsage.metrics.latestHit", { percent: `${latestCacheHit.toFixed(1)}%` })}
								</span>}
							</span>
						</Tooltip>
					</li>

					<li className="inno-context-metric-row flex items-center justify-between gap-2.5 py-[5px] text-sm">
						<span className="inno-context-metric-label inline-flex items-center gap-2 min-w-0 text-inno-text">
							<Gauge size={13} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
							<span>{t("contextUsage.metrics.outputSpeed")}</span>
						</span>
						<Tooltip label={speed?.latestTokensPerSec == null ? t("contextUsage.metrics.awaitingNext") : ""} tier="passive" disabled={speed?.latestTokensPerSec != null}>
							<span className="inno-context-metric-values inline-flex items-baseline gap-1.5 ml-auto tabular-nums whitespace-nowrap">
								{speed?.latestTokensPerSec != null ? <>
									<span className="inno-context-metric-primary text-sm font-medium text-inno-text">
										{formatTokensPerSec(speed.latestTokensPerSec)}
										<span className="inno-context-metric-unit text-inno-micro font-normal text-inno-text-muted"> tok/s</span>
									</span>
									{speed.avgTokensPerSec != null && speed.samples > 1 && <span className="inno-context-metric-secondary text-inno-micro text-inno-text-subtle">
										{t("contextUsage.metrics.avgSpeed", { speed: formatTokensPerSec(speed.avgTokensPerSec) })}
									</span>}
								</> : <span className="inno-context-metric-primary inno-context-metric-empty text-sm font-normal text-inno-text-subtle">—</span>}
							</span>
						</Tooltip>
					</li>

					<li className="inno-context-metric-row flex items-center justify-between gap-2.5 py-[5px] text-sm">
						<span className="inno-context-metric-label inline-flex items-center gap-2 min-w-0 text-inno-text">
							<Timer size={13} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
							<span>{t("contextUsage.metrics.ttft")}</span>
						</span>
						<Tooltip label={speed?.latestTtftMs == null ? t("contextUsage.metrics.awaitingNext") : ""} tier="passive" disabled={speed?.latestTtftMs != null}>
							<span className="inno-context-metric-values inline-flex items-baseline gap-1.5 ml-auto tabular-nums whitespace-nowrap">
								{speed?.latestTtftMs != null ? <>
									<span className="inno-context-metric-primary text-sm font-medium text-inno-text">
										{formatLatencyMs(speed.latestTtftMs)}
									</span>
									{speed.avgTtftMs != null && speed.samples > 1 && <span className="inno-context-metric-secondary text-inno-micro text-inno-text-subtle">
										{t("contextUsage.metrics.avgTtft", { latency: formatLatencyMs(speed.avgTtftMs) })}
									</span>}
								</> : <span className="inno-context-metric-primary inno-context-metric-empty text-sm font-normal text-inno-text-subtle">—</span>}
							</span>
						</Tooltip>
					</li>

					<li className="inno-context-metric-row flex items-center justify-between gap-2.5 py-[5px] text-sm">
						<span className="inno-context-metric-label inline-flex items-center gap-2 min-w-0 text-inno-text">
							<ArrowUpDown size={13} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
							<span>{t("contextUsage.metrics.cumulative")}</span>
						</span>
						<Tooltip label={cumulativeTooltipText || t("contextUsage.metrics.awaitingNext")} tier="passive">
							<span className="inno-context-metric-values inline-flex items-baseline gap-1.5 ml-auto tabular-nums whitespace-nowrap">
								{cache ? <>
									<span className="inno-context-metric-primary text-sm font-medium text-inno-text">
										{formatContextTokens(totalCumulative)}
									</span>
									<span className="inno-context-metric-secondary text-inno-micro text-inno-text-subtle">
										↑{formatContextTokens(totalInputAll)} ↓{formatContextTokens(cache.outputTokens)}
									</span>
								</> : <span className="inno-context-metric-primary inno-context-metric-empty text-sm font-normal text-inno-text-subtle">—</span>}
							</span>
						</Tooltip>
					</li>
				</ul>
			</section>}
			<p className="inno-context-note mt-3 mb-0 text-inno-micro leading-[1.55] text-inno-text-muted">{known
				? t(data?.postCompaction
					? "contextUsage.postCompactionNote"
					: data?.source === "estimated"
						? "contextUsage.estimatedNote"
						: "contextUsage.note")
				: t("contextUsage.unknownNote")}</p>
		</div> : <div ref={panel} role="tooltip" className="inno-context-tooltip fixed z-[180] box-border overflow-auto border border-inno-border bg-inno-surface text-inno-text shadow-inno-soft px-3 py-[9px] rounded-lg text-xs leading-[1.45] text-center whitespace-pre-line pointer-events-none" style={position}>
			<div>{summary}</div>
			{data?.postCompaction && <div className="inno-context-tooltip-perf mt-1.5 pt-1.5 border-t border-inno-border text-inno-micro text-inno-text-muted tabular-nums">{t("contextUsage.postCompactionTooltipHint")}</div>}
			{tooltipPerfLine && <div className="inno-context-tooltip-perf mt-1.5 pt-1.5 border-t border-inno-border text-inno-micro text-inno-text-muted tabular-nums">{tooltipPerfLine}</div>}
		</div>, document.body)}
	</>;
}
