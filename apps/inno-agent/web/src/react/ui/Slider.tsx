import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useReducedMotion } from "motion/react";
import { cn } from "./cn.js";

export interface SliderOption<Value extends string> {
	value: Value;
	/** Display name read by `aria-valuetext`. */
	label: string;
}

export type SliderTier = "off" | "low" | "mid" | "max";

export type SliderProps<Value extends string> = {
	options: readonly SliderOption<Value>[];
	value: Value;
	/** Live preview while the thumb moves. */
	onValueChange: (value: Value) => void;
	/** The user finished a drag or a key press. */
	onValueCommit: (value: Value) => void;
	disabled?: boolean;
	/** Locks interaction silently (e.g. during a brief save) without dimming or flickering the visual state. */
	busy?: boolean;
	/**
	 * The top-stop celebration (aurora fill, piercing arrow, sparkles, cap
	 * charge) belongs to the thinking-level MAX stop. Turn it off for plain
	 * numeric sliders, where the last stop should look like any other.
	 */
	maxMotion?: boolean;
	"aria-label": string;
	className?: string;
};

const NAVIGATION_KEYS = new Set(["Home", "End", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown"]);

// 18px machined cap + 2px breathing gap on both ends => travel span = trackWidth - 22px,
// placing cap centers at 11px and (trackWidth - 11px) aligned with the stop pillars.
const THUMB_TRAVEL_SPAN = 22;
const THUMB_HALF_SPAN = THUMB_TRAVEL_SPAN / 2;

// Exact timing sync with CSS `inno-ui-slider-arrow-flight` (1.8s cycle):
// release at 16.67% (0.300s) -> cap impact at 40% (0.720s) => flight = 0.420s.
// Pillar sparkle & cap core peak at 4.33% (0.078s) => hitDelay = 0.222s + progress * 0.420s.
const ARROW_RELEASE_OFFSET_SEC = 0.222;
const ARROW_FLIGHT_SEC = 0.42;

const SPARKLE_PATH = "M12 1 C12.45 9.4 14.3 12.35 22.5 13 C14.3 13.65 12.45 16.6 12 25 C11.55 16.6 9.7 13.65 1.5 13 C9.7 12.35 11.55 9.4 12 1 Z";

/** Normalized energy tier shared between Slider and callers (e.g. thinking value pill). */
export function sliderTierForIndex(index: number, count: number): SliderTier {
	if (count <= 1 || index <= 0) return "off";
	if (index === count - 1) return "max";
	return index / (count - 1) <= 0.45 ? "low" : "mid";
}

/**
 * Discrete slider for a short ordered set of named stops.
 *
 * A native range input owns keyboard, touch and assistive-tech behavior; the
 * recessed squircle channel, fill, sparse vertical stop pillars and machined cap
 * are painted beneath it. Moving the thumb only previews (`onValueChange`);
 * releasing a drag or a navigation key commits (`onValueCommit`), so a slow save
 * never fires per pixel.
 *
 * All top-stop motion layers (flowing 2-color aurora, piercing light arrow,
 * stop sparkles and cap core charge) are conditionally mounted only when
 * `atMax && !disabled && !reducedMotion` and animate strictly via compositor-only
 * `transform` and `opacity` to keep idle and dragging overhead at zero.
 */
export function Slider<Value extends string>({
	options,
	value,
	onValueChange,
	onValueCommit,
	disabled = false,
	busy = false,
	maxMotion = true,
	"aria-label": ariaLabel,
	className = "",
}: SliderProps<Value>) {
	const inert = disabled || busy;
	const reducedMotion = Boolean(useReducedMotion());
	const arrowGradId = useId();
	const count = options.length;
	const optionsKey = options.map((option) => option.value).join("\u0000");
	const committedIndex = Math.max(0, options.findIndex((option) => option.value === value));
	// The thumb holds the dragged position until the committed value arrives,
	// so it does not snap back while a save is pending.
	const [preview, setPreview] = useState<Value | null>(null);
	const wasBusyRef = useRef(busy);
	useEffect(() => {
		if (preview !== null && preview === value) setPreview(null);
	}, [preview, value]);
	useEffect(() => {
		// If a save finishes (busy: true -> false) without updating `value`, reset
		// the optimistic preview so the thumb reflects the persisted stop.
		if (wasBusyRef.current && !busy && preview !== null && preview !== value) {
			setPreview(null);
		}
		wasBusyRef.current = busy;
	}, [busy, preview, value]);
	useEffect(() => {
		setPreview(null);
	}, [optionsKey]);
	const previewIndex = preview === null ? -1 : options.findIndex((option) => option.value === preview);
	const index = previewIndex >= 0 ? previewIndex : committedIndex;
	const progress = count > 1 ? (index / (count - 1)) * 100 : 0;
	const current = options[index] ?? options[0];
	const atMin = index === 0;
	const atMax = count > 1 && index === count - 1;
	// The cap core animates off `data-tier="max"` in CSS alone, so a plain
	// slider must not carry that tier at its last stop either.
	const stopTier = sliderTierForIndex(index, count);
	const tier = !maxMotion && stopTier === "max" ? "mid" : stopTier;
	const showMaxMotion = maxMotion && atMax && !disabled && !reducedMotion;
	const [hovered, setHovered] = useState<number | null>(null);
	const [dragging, setDragging] = useState(false);
	const hoveredRef = useRef<number | null>(null);
	const draggingRef = useRef(false);
	const rectRef = useRef<{ left: number; width: number } | null>(null);

	const updateHovered = (next: number | null) => {
		if (hoveredRef.current === next) return;
		hoveredRef.current = next;
		setHovered(next);
	};

	const setDraggingState = (next: boolean) => {
		draggingRef.current = next;
		setDragging(next);
	};

	const commit = (nextIndex: number) => {
		const option = options[nextIndex];
		if (!inert && option && option.value !== value) onValueCommit(option.value);
	};

	const handlePointerEnter = (event: PointerEvent<HTMLInputElement>) => {
		if (inert || count < 2 || event.pointerType === "touch") return;
		const { left, width } = event.currentTarget.getBoundingClientRect();
		rectRef.current = { left, width };
	};

	const handlePointerMove = (event: PointerEvent<HTMLInputElement>) => {
		// Skip stop-pillar hover computation while dragging to avoid layout thrashing and extra renders.
		if (inert || count < 2 || event.pointerType === "touch" || draggingRef.current || event.buttons !== 0) {
			updateHovered(null);
			return;
		}
		// Cache rect on pointerenter so hovering never triggers forced synchronous layout per move.
		let rect = rectRef.current;
		if (!rect) {
			const measured = event.currentTarget.getBoundingClientRect();
			rect = { left: measured.left, width: measured.width };
			rectRef.current = rect;
		}
		const travel = rect.width - THUMB_TRAVEL_SPAN;
		if (travel <= 0) {
			updateHovered(null);
			return;
		}
		const nextIndex = Math.round(((event.clientX - rect.left - THUMB_HALF_SPAN) / travel) * (count - 1));
		const center = rect.left + THUMB_HALF_SPAN + (travel * nextIndex) / (count - 1);
		updateHovered(Math.abs(event.clientX - center) <= 14 ? nextIndex : null);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (inert && event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
	};

	const segments = Math.max(1, count - 1);
	const sliderStyle = {
		"--inno-slider-cap-hit-delay": `${(ARROW_RELEASE_OFFSET_SEC + ARROW_FLIGHT_SEC).toFixed(3)}s`,
	} as CSSProperties;

	const fillTransform = atMin
		? "translate3d(-100%, 0, 0)"
		: atMax
			? "translate3d(0, 0, 0)"
			: `translate3d(calc((100% - ${THUMB_TRAVEL_SPAN}px) * ${progress / 100 - 1} - ${THUMB_HALF_SPAN}px), 0, 0)`;

	return (
		<div
			className={cn(
				"inno-ui-slider group/slider relative w-full h-[28px] [contain:layout_style] select-none",
				"[--inno-slider-cycle:1.8s] [--inno-slider-detent-ease:cubic-bezier(0.18,1.2,0.32,1)]",
				"data-[disabled=true]:opacity-50",
				dragging && "is-dragging",
				className,
			)}
			data-disabled={disabled || undefined}
			data-max={atMax && !disabled && maxMotion ? "true" : undefined}
			data-tier={disabled ? "off" : tier}
			data-option-count={count}
			style={sliderStyle}
		>
			{/* Keep the visual layer mounted across stop-list changes so switching models
			    glides smoothly between positions instead of remounting and replaying from 0. */}
			<div className="inno-ui-slider__visual absolute inset-0 pointer-events-none" aria-hidden="true">
				<div
					className={cn(
						"inno-ui-slider__track absolute inset-y-[3px] inset-x-0 overflow-hidden [contain:layout_style_paint] rounded-[7px] bg-[var(--inno-slider-track-bg)]",
						"shadow-[inset_0_1.5px_2.5px_color-mix(in_srgb,var(--inno-text)_8%,transparent),inset_0_0_0_1px_color-mix(in_srgb,var(--inno-text)_9%,transparent)]",
						"dark:shadow-[inset_0_1.5px_2.5px_rgba(0,0,0,0.62),inset_0_0_0_1px_rgba(255,255,255,0.08),0_1px_0_rgba(255,255,255,0.045)]",
						"group-data-[max=true]/slider:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--inno-slider-fill-max)_26%,transparent)]",
						"transition-shadow duration-[var(--inno-dur-modal)] ease-inno-out motion-reduce:transition-none",
					)}
				>
					{/* Shift a full-width fill via GPU-composited translate3d so sliding never triggers layout;
					    translate fully out at the leftmost stop and flush to 0 at the top stop. */}
					<div
						className={cn(
							"inno-ui-slider__fill absolute inset-0 overflow-hidden rounded-[inherit]",
							"bg-[linear-gradient(90deg,var(--inno-slider-fill-low-start)_0%,var(--inno-slider-fill-low-end)_100%)]",
							"shadow-[inset_0_1px_0_rgba(255,255,255,0.24)] will-change-[transform,opacity]",
							"transition-[transform,opacity] duration-[195ms] ease-[var(--inno-slider-detent-ease)]",
							"data-[empty=true]:opacity-0 motion-reduce:transition-none",
						)}
						data-empty={atMin || undefined}
						data-max={atMax || undefined}
						style={{ transform: fillTransform }}
					>
						<div className="inno-ui-slider__fill-mid absolute inset-0 opacity-0 bg-[linear-gradient(90deg,var(--inno-slider-fill-mid-start)_0%,var(--inno-slider-fill-mid-end)_100%)] shadow-[inset_0_1px_0_rgba(255,255,255,0.24)] transition-opacity duration-[var(--inno-dur-modal)] ease-inno-out group-data-[tier=mid]/slider:opacity-100 motion-reduce:transition-none" />
						<div className="inno-ui-slider__fill-max-wrap absolute inset-0 overflow-hidden opacity-0 transition-opacity duration-[var(--inno-dur-modal)] ease-inno-out group-data-[max=true]/slider:opacity-100 motion-reduce:transition-none after:content-[''] after:absolute after:inset-0 after:shadow-[inset_0_1px_0_rgba(255,255,255,0.26)] after:pointer-events-none">
							<div
								className={cn(
									// Keep initial offset on `transform` (not Tailwind `-translate-x-1/2`, which uses
									// standalone CSS `translate:` and stacks on top of `@keyframes` `transform: translate3d`).
									"inno-ui-slider__fill-max absolute top-0 bottom-0 left-0 w-[200%] will-change-transform [transform:translate3d(-50%,0,0)]",
									"bg-[linear-gradient(90deg,var(--inno-slider-fill)_0%,var(--inno-slider-fill-max)_25%,var(--inno-slider-fill)_50%,var(--inno-slider-fill-max)_75%,var(--inno-slider-fill)_100%)]",
									showMaxMotion && "is-flowing",
								)}
							/>
						</div>
					</div>
					{showMaxMotion ? (
						// Keyed by `optionsKey` so switching directly between two models that are
						// both at MAX remounts the arrow, conduit, sparkles, and cap charge on the
						// same frame; otherwise newly added stop keys would start sparkles at t=0
						// while the reused arrow stays mid-cycle (causing orphaned sparkles with no arrow).
						<>
							<div key={`conduit-${optionsKey}`} className="inno-ui-slider__conduit absolute left-[11px] right-[11px] top-1/2 h-px [transform:translateY(-50%)] bg-[linear-gradient(90deg,rgba(255,255,255,0.14)_0%,rgba(255,255,255,0.28)_55%,rgba(255,255,255,0.36)_100%)]" />
							<div key={`arrow-${optionsKey}`} className="inno-ui-slider__arrow-lane absolute inset-y-0 inset-x-[11px] motion-reduce:hidden">
								<div className="inno-ui-slider__arrow-carrier absolute inset-0 w-full will-change-transform">
									<div className="inno-ui-slider__arrow-body absolute top-1/2 left-0 w-[72px] h-[11px] -mt-[5.5px] -ml-[72px] origin-right will-change-[transform,opacity]">
										<svg className="inno-ui-slider__arrow-svg w-[72px] h-[11px] block overflow-visible" viewBox="0 0 72 11" fill="none" aria-hidden="true">
											<defs>
												<linearGradient id={arrowGradId} x1="0%" y1="50%" x2="100%" y2="50%">
													<stop offset="0%" stopColor="#ffffff" stopOpacity="0" />
													<stop offset="55%" stopColor="#ffffff" stopOpacity="0.45" />
													<stop offset="100%" stopColor="#ffffff" stopOpacity="0.98" />
												</linearGradient>
											</defs>
											<path d="M0 5.5 L65.5 5.5" stroke={`url(#${arrowGradId})`} strokeWidth="1.4" strokeLinecap="round" />
											<path d="M71.5 5.5 L60.5 1.7 C63 4.2 63 6.8 60.5 9.3 Z" fill="#ffffff" />
										</svg>
									</div>
								</div>
							</div>
						</>
					) : null}
					<div className="inno-ui-slider__stops absolute inset-y-0 inset-x-[11px] flex items-center justify-between">
						{options.map((option, optionIndex) => {
							const filled = !atMin && optionIndex <= index;
							const active = optionIndex === index;
							const restScale = tier === "mid" && filled && !active && index > 0
								? (0.5 + (optionIndex / index) * 0.22).toFixed(2)
								: "0.50";
							const hitDelay = `${(ARROW_RELEASE_OFFSET_SEC + (optionIndex / segments) * ARROW_FLIGHT_SEC).toFixed(3)}s`;
							return (
								<span
									key={option.value}
									className="inno-ui-slider__stop group/stop relative w-[2px] h-[13px] flex-none flex items-center justify-center"
									data-filled={filled ? "true" : undefined}
									data-active={active ? "true" : undefined}
									data-hovered={hovered === optionIndex || undefined}
									style={{
										"--inno-slider-rest-scale": restScale,
										"--inno-slider-hit-delay": hitDelay,
									} as CSSProperties}
								>
									<span
										className={cn(
											"inno-ui-slider__pin relative z-[2] w-[2px] h-full rounded-full origin-center",
											"bg-[color-mix(in_srgb,var(--inno-text)_24%,transparent)] [transform:scaleY(var(--inno-slider-rest-scale,0.5))]",
											"transition-[transform,background-color,opacity] duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none",
											"group-data-[filled=true]/stop:bg-[color-mix(in_srgb,var(--inno-slider-thumb)_56%,transparent)]",
											"group-data-[hovered=true]/stop:[transform:scaleY(0.9)] group-data-[hovered=true]/stop:bg-[color-mix(in_srgb,var(--inno-text)_68%,transparent)]",
											"group-data-[filled=true]/stop:group-data-[hovered=true]/stop:bg-[var(--inno-slider-thumb)]",
											"group-data-[active=true]/stop:opacity-0",
										)}
									/>
									{showMaxMotion && filled && !active ? (
										<svg key={`sparkle-${optionsKey}`} className="inno-ui-slider__sparkle absolute z-[4] w-[14px] h-[16px] text-[var(--inno-slider-thumb)] opacity-0 origin-center will-change-[transform,opacity] motion-reduce:hidden" viewBox="0 0 24 26" aria-hidden="true">
											<path fill="currentColor" d={SPARKLE_PATH} />
										</svg>
									) : null}
								</span>
							);
						})}
					</div>
				</div>
				<div
					className="inno-ui-slider__thumb-lane absolute top-[5px] right-[20px] bottom-[5px] left-[2px] will-change-transform transition-transform duration-[195ms] ease-[var(--inno-slider-detent-ease)] motion-reduce:transition-none"
					style={{ transform: `translate3d(${progress}%, 0, 0)` }}
				>
					<span
						className={cn(
							"inno-ui-slider__thumb relative w-[18px] h-[18px] rounded-[5px] flex items-center justify-center origin-center",
							"bg-[linear-gradient(180deg,var(--inno-slider-thumb)_0%,var(--inno-slider-thumb-end)_100%)]",
							"shadow-[0_2px_5px_rgba(15,23,42,0.16),0_1px_1.5px_rgba(15,23,42,0.09),inset_0_1px_0_var(--inno-slider-thumb),inset_0_0_0_1px_rgba(15,23,42,0.12)]",
							"dark:shadow-[0_3px_9px_rgba(0,0,0,0.52),0_1px_2px_rgba(0,0,0,0.36),inset_0_1px_0_var(--inno-slider-thumb),inset_0_0_0_1px_rgba(255,255,255,0.45)]",
							"group-data-[max=true]/slider:shadow-[0_2px_6px_rgba(15,23,42,0.16),0_1px_1.5px_rgba(15,23,42,0.09),inset_0_1px_0_var(--inno-slider-thumb),inset_0_0_0_1px_color-mix(in_srgb,var(--inno-slider-fill-max)_34%,transparent)]",
							"dark:group-data-[max=true]/slider:shadow-[0_3px_9px_rgba(0,0,0,0.52),0_1px_2px_rgba(0,0,0,0.36),inset_0_1px_0_var(--inno-slider-thumb),inset_0_0_0_1px_color-mix(in_srgb,var(--inno-slider-fill-max)_48%,var(--inno-slider-thumb))]",
							"transition-[transform,box-shadow] duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none",
						)}
					>
						<span className="inno-ui-slider__seat relative w-[7px] h-[12px] rounded-[2.5px] overflow-hidden flex items-center justify-center bg-[rgba(25,29,38,0.055)] shadow-[inset_0_1px_1.5px_rgba(25,29,38,0.09)] dark:bg-[rgba(25,29,38,0.085)] dark:shadow-[inset_0_1px_1.5px_rgba(25,29,38,0.15)]">
							{showMaxMotion ? <span key={`seat-${optionsKey}`} className="inno-ui-slider__seat-charge absolute inset-0 rounded-[inherit] bg-[radial-gradient(ellipse_80%_72%_at_50%_50%,var(--inno-slider-seat-glow)_0%,transparent_100%)] opacity-0 [transform:scaleY(0.35)] will-change-[transform,opacity] motion-reduce:hidden" /> : null}
							<span
								key={showMaxMotion ? `core-${optionsKey}` : "core"}
								className={cn(
									"inno-ui-slider__core relative z-[2] w-[2px] h-[8.5px] rounded-full bg-[rgba(25,29,38,0.26)] origin-center",
									"transition-[background,transform] duration-[var(--inno-dur-modal)] ease-inno-out motion-reduce:transition-none",
									"group-data-[tier=low]/slider:bg-[var(--inno-slider-fill-low-end)]",
									"group-data-[tier=mid]/slider:bg-[var(--inno-slider-fill-mid-end)]",
									"group-data-[tier=max]/slider:bg-[linear-gradient(180deg,var(--inno-slider-fill)_0%,var(--inno-slider-fill-max)_100%)]",
								)}
							/>
							{showMaxMotion ? <span key={`peak-${optionsKey}`} className="inno-ui-slider__core-peak absolute z-[3] w-[2.2px] h-[10px] rounded-full bg-[linear-gradient(180deg,var(--inno-slider-core-peak)_0%,var(--inno-slider-thumb)_50%,var(--inno-slider-core-peak)_100%)] opacity-0 [transform:scaleY(0.25)] origin-center will-change-[transform,opacity] motion-reduce:hidden" /> : null}
						</span>
					</span>
				</div>
			</div>
			<input
				type="range"
				className="inno-ui-slider__range absolute inset-0 w-full h-[28px] m-0 appearance-none bg-transparent cursor-pointer outline-none aria-[disabled=true]:cursor-default"
				min={0}
				max={Math.max(0, count - 1)}
				step={1}
				value={index}
				aria-label={ariaLabel}
				aria-valuetext={current?.label ?? ""}
				aria-disabled={inert || undefined}
				onPointerEnter={handlePointerEnter}
				onPointerDown={(event) => {
					// Blocking the default keeps a disabled/busy slider from moving; the event must still bubble so an open popover dismisses on the same click.
					if (inert) {
						event.preventDefault();
						return;
					}
					setDraggingState(true);
					updateHovered(null);
				}}
				onPointerMove={handlePointerMove}
				onPointerLeave={() => {
					rectRef.current = null;
					updateHovered(null);
				}}
				onPointerCancel={() => {
					setDraggingState(false);
				}}
				onLostPointerCapture={() => {
					setDraggingState(false);
				}}
				onKeyDown={handleKeyDown}
				// A missing or first-stop value does not always fire change on Home, so the key release confirms it.
				onKeyUp={(event) => {
					if (NAVIGATION_KEYS.has(event.key)) commit(Number(event.currentTarget.value));
				}}
				onPointerUp={(event) => {
					setDraggingState(false);
					commit(Number(event.currentTarget.value));
				}}
				onChange={(event) => {
					if (inert) return;
					const next = options[Number(event.currentTarget.value)]?.value;
					if (!next) return;
					setPreview(next);
					onValueChange(next);
				}}
			/>
		</div>
	);
}
