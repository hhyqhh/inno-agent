import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";
import { Button, filterPillClass, Tooltip } from "../ui/index.js";
import { WORKSPACE_TAB_ICONS } from "../workspace-tab-icons.js";
import type { FileFilter } from "./start-page-utils.js";
import { FILTER_ORDER, type ArtifactFilter } from "./workspace-file-utils.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const ALL_FILTER_ICON = `${prefix}tab-icons/all.svg`;

/** Bundled gradient SVG icon for each workspace artifact filter (mirrors `public/tab-icons/`). */
export const WORKSPACE_FILTER_ICONS: Record<ArtifactFilter, string> = {
	all: ALL_FILTER_ICON,
	docs: WORKSPACE_TAB_ICONS.doc,
	ppt: WORKSPACE_TAB_ICONS.slide,
	sheets: WORKSPACE_TAB_ICONS.sheet,
	images: WORKSPACE_TAB_ICONS.image,
	code: WORKSPACE_TAB_ICONS.code,
};

/** Same bundled gradient SVG icons keyed by the workspace start page's `FileFilter` ids. */
export const START_PAGE_FILTER_ICONS: Record<FileFilter, string> = {
	all: ALL_FILTER_ICON,
	doc: WORKSPACE_TAB_ICONS.doc,
	ppt: WORKSPACE_TAB_ICONS.slide,
	xls: WORKSPACE_TAB_ICONS.sheet,
	image: WORKSPACE_TAB_ICONS.image,
	code: WORKSPACE_TAB_ICONS.code,
};

export interface AdaptiveFilterItem<T extends string> {
	id: T;
	label: string;
	iconSrc: string;
}

export type WorkspaceFilterBarMode = "comfortable" | "compact" | "icon";

function resolveFilterBarMode(
	availableWidth: number,
	comfortableWidth: number,
	compactWidth: number,
): WorkspaceFilterBarMode {
	// Keep text pills in zero-width environments (collapsed sidebar, SSR, jsdom)
	// so hidden transitions never flash icons before a real width is measured.
	if (availableWidth <= 0 || compactWidth <= 0) return "comfortable";
	if (comfortableWidth > 0 && availableWidth >= comfortableWidth) return "comfortable";
	if (availableWidth >= compactWidth) return "compact";
	return "icon";
}

function useUiScale(): string {
	const [scale, setScale] = useState(
		() => (typeof document !== "undefined" ? (document.documentElement.dataset.uiScale ?? "") : ""),
	);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		const sync = () => setScale(root.dataset.uiScale ?? "");
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-ui-scale"] });
		return () => observer.disconnect();
	}, []);
	return scale;
}

export interface AdaptiveFilterBarProps<T extends string> {
	items: ReadonlyArray<AdaptiveFilterItem<T>>;
	value: T;
	onChange: (filter: T) => void;
	align?: "start" | "center";
	className?: string;
}

/**
 * Single-row adaptive filter pill bar with soft accent active styling.
 * Adapts across three tiers as the pane narrows (`comfortable` text -> `compact` text ->
 * bundled gradient SVG icons with tooltips) so pills never wrap onto a second line.
 */
export function AdaptiveFilterBar<T extends string>({
	items,
	value,
	onChange,
	align = "start",
	className,
}: AdaptiveFilterBarProps<T>) {
	const uiScale = useUiScale();
	const containerRef = useRef<HTMLDivElement>(null);
	const comfortableProbeRef = useRef<HTMLDivElement>(null);
	const compactProbeRef = useRef<HTMLDivElement>(null);
	const requiredWidthsRef = useRef({ comfortable: 0, compact: 0 });
	const availableWidthRef = useRef(0);
	const [mode, setMode] = useState<WorkspaceFilterBarMode>("comfortable");

	const labelsKey = items.map((item) => item.label).join("\0");

	// Re-measure the hidden text probes only when locale text or UI scale changes,
	// avoiding forced synchronous layout reads on every ResizeObserver tick.
	useLayoutEffect(() => {
		const comfortable = comfortableProbeRef.current?.offsetWidth ?? 0;
		const compact = compactProbeRef.current?.offsetWidth ?? 0;
		if (comfortable > 0) requiredWidthsRef.current.comfortable = comfortable;
		if (compact > 0) requiredWidthsRef.current.compact = compact;
		setMode(
			resolveFilterBarMode(
				availableWidthRef.current,
				requiredWidthsRef.current.comfortable,
				requiredWidthsRef.current.compact,
			),
		);
	}, [labelsKey, uiScale]);

	useLayoutEffect(() => {
		const el = containerRef.current;
		const comfortableEl = comfortableProbeRef.current;
		const compactEl = compactProbeRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		let rafId = 0;
		let deferTimer = 0;
		const applyMode = () => {
			const { comfortable, compact } = requiredWidthsRef.current;
			setMode(resolveFilterBarMode(availableWidthRef.current, comfortable, compact));
		};
		const flushDeferred = () => {
			if (deferTimer === 0) return;
			window.clearTimeout(deferTimer);
			deferTimer = 0;
			applyMode();
		};
		const ro = new ResizeObserver((entries) => {
			const wasUnmeasured = availableWidthRef.current === 0;
			let changed = false;
			for (const entry of entries) {
				const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
				if (width <= 0) continue;
				if (entry.target === el) {
					availableWidthRef.current = width;
					changed = true;
				} else if (entry.target === comfortableEl) {
					requiredWidthsRef.current.comfortable = width;
					changed = true;
				} else if (entry.target === compactEl) {
					requiredWidthsRef.current.compact = width;
					changed = true;
				}
			}
			if (!changed) return;
			// Apply the initial measurement synchronously before first paint so narrow
			// panes never flash overflowing text pills for one frame; coalesce drag resizes.
			if (wasUnmeasured && availableWidthRef.current > 0) {
				applyMode();
				return;
			}
			if (isLiveLayoutResizing()) {
				if (rafId !== 0) {
					window.cancelAnimationFrame(rafId);
					rafId = 0;
				}
				if (deferTimer !== 0) window.clearTimeout(deferTimer);
				deferTimer = window.setTimeout(() => {
					deferTimer = 0;
					applyMode();
				}, 150);
				return;
			}
			if (deferTimer !== 0) {
				window.clearTimeout(deferTimer);
				deferTimer = 0;
			}
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			rafId = window.requestAnimationFrame(() => {
				rafId = 0;
				applyMode();
			});
		});
		const unsubResizeEnd = subscribeLiveLayoutResizeEnd(flushDeferred);
		ro.observe(el);
		if (comfortableEl) ro.observe(comfortableEl);
		if (compactEl) ro.observe(compactEl);
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			if (deferTimer !== 0) window.clearTimeout(deferTimer);
			unsubResizeEnd();
			ro.disconnect();
		};
	}, []);

	const isIconMode = mode === "icon";
	const gapClass = mode === "compact" ? "gap-0.5" : "gap-1";
	const justifyClass = !isIconMode && align === "center" ? "justify-center" : "";

	return (
		<div
			className={`min-w-0 shrink-0 overflow-hidden${className ? ` ${className}` : ""}`}
			data-filter-mode={mode}
		>
			<div ref={containerRef} className={`relative flex flex-nowrap items-center ${gapClass}${justifyClass ? ` ${justifyClass}` : ""}`}>
				{/* Off-flow width probes (pure spans, excluded from the a11y tree) let the bar
				    switch at the exact pixel where the active locale's labels stop fitting. */}
				<div
					ref={comfortableProbeRef}
					aria-hidden="true"
					data-filter-probe="comfortable"
					className="pointer-events-none invisible absolute left-0 top-0 flex w-max flex-nowrap items-center gap-1"
				>
					{items.map((item) => (
						<span key={item.id} className="shrink-0 whitespace-nowrap border border-transparent px-2.5 text-xs font-medium">
							{item.label}
						</span>
					))}
				</div>
				<div
					ref={compactProbeRef}
					aria-hidden="true"
					data-filter-probe="compact"
					className="pointer-events-none invisible absolute left-0 top-0 flex w-max flex-nowrap items-center gap-0.5"
				>
					{items.map((item) => (
						<span key={item.id} className="shrink-0 whitespace-nowrap border border-transparent px-1.5 text-xs font-medium">
							{item.label}
						</span>
					))}
				</div>

				{items.map((item) => {
					const active = value === item.id;
					const button = (
						<Button
							key={item.id}
							variant="ghost"
							size="compact"
							shape="pill"
							aria-label={isIconMode ? item.label : undefined}
							aria-pressed={active}
							onClick={() => onChange(item.id)}
							className={`inno-filter-button group/filter h-7 text-xs ${
								isIconMode
									? "min-w-0 flex-1 !px-0"
									: mode === "compact"
										? "shrink-0 !px-1.5"
										: "shrink-0 !px-2.5"
							} ${filterPillClass(active)}`}
						>
							{isIconMode ? (
								<img
									src={item.iconSrc}
									alt=""
									width={17}
									height={17}
									aria-hidden="true"
									draggable={false}
									className={`h-[17px] w-[17px] shrink-0 object-contain select-none transition-opacity ${
										active ? "opacity-100" : "opacity-80 group-hover/filter:opacity-100"
									}`}
								/>
							) : (
								item.label
							)}
						</Button>
					);

					return isIconMode ? (
						<Tooltip key={item.id} label={item.label} tier="action">
							{button}
						</Tooltip>
					) : button;
				})}
			</div>
		</div>
	);
}

export interface WorkspaceFilterBarProps {
	isSidebar: boolean;
	value: ArtifactFilter;
	onChange: (filter: ArtifactFilter) => void;
}

export function WorkspaceFilterBar({ isSidebar, value, onChange }: WorkspaceFilterBarProps) {
	const { t } = useTranslation();
	const items = useMemo<AdaptiveFilterItem<ArtifactFilter>[]>(
		() => FILTER_ORDER.map((filter) => ({
			id: filter,
			label: t(`workspace.filters.${filter}`),
			iconSrc: WORKSPACE_FILTER_ICONS[filter],
		})),
		[t],
	);

	return (
		<AdaptiveFilterBar
			items={items}
			value={value}
			onChange={onChange}
			align="center"
			className={`inno-workspace-filter-bar ${isSidebar ? "border-0 px-2.5 pt-0.5 pb-1.5" : "border-b border-[var(--inno-border)] px-2.5 py-2"}`}
		/>
	);
}
