import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useReducedMotion } from "motion/react";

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
	const tier = sliderTierForIndex(index, count);
	const showMaxMotion = atMax && !disabled && !reducedMotion;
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
			className={`inno-ui-slider${dragging ? " is-dragging" : ""}${className ? ` ${className}` : ""}`}
			data-disabled={disabled || undefined}
			data-max={atMax && !disabled ? "true" : undefined}
			data-tier={disabled ? "off" : tier}
			data-option-count={count}
			style={sliderStyle}
		>
			{/* Keep the visual layer mounted across stop-list changes so switching models
			    glides smoothly between positions instead of remounting and replaying from 0. */}
			<div className="inno-ui-slider__visual" aria-hidden="true">
				<div className="inno-ui-slider__track">
					{/* Shift a full-width fill via GPU-composited translate3d so sliding never triggers layout;
					    translate fully out at the leftmost stop and flush to 0 at the top stop. */}
					<div
						className="inno-ui-slider__fill"
						data-empty={atMin || undefined}
						data-max={atMax || undefined}
						style={{ transform: fillTransform }}
					>
						<div className="inno-ui-slider__fill-mid" />
						<div className="inno-ui-slider__fill-max-wrap">
							<div className={`inno-ui-slider__fill-max${showMaxMotion ? " is-flowing" : ""}`} />
						</div>
					</div>
					{showMaxMotion ? (
						// Keyed by `optionsKey` so switching directly between two models that are
						// both at MAX remounts the arrow, conduit, sparkles, and cap charge on the
						// same frame; otherwise newly added stop keys would start sparkles at t=0
						// while the reused arrow stays mid-cycle (causing orphaned sparkles with no arrow).
						<>
							<div key={`conduit-${optionsKey}`} className="inno-ui-slider__conduit" />
							<div key={`arrow-${optionsKey}`} className="inno-ui-slider__arrow-lane">
								<div className="inno-ui-slider__arrow-carrier">
									<div className="inno-ui-slider__arrow-body">
										<svg className="inno-ui-slider__arrow-svg" viewBox="0 0 72 11" fill="none" aria-hidden="true">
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
					<div className="inno-ui-slider__stops">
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
									className="inno-ui-slider__stop"
									data-filled={filled ? "true" : undefined}
									data-active={active ? "true" : undefined}
									data-hovered={hovered === optionIndex || undefined}
									style={{
										"--inno-slider-rest-scale": restScale,
										"--inno-slider-hit-delay": hitDelay,
									} as CSSProperties}
								>
									<span className="inno-ui-slider__pin" />
									{showMaxMotion && filled && !active ? (
										<svg key={`sparkle-${optionsKey}`} className="inno-ui-slider__sparkle" viewBox="0 0 24 26" aria-hidden="true">
											<path fill="currentColor" d={SPARKLE_PATH} />
										</svg>
									) : null}
								</span>
							);
						})}
					</div>
				</div>
				<div
					className="inno-ui-slider__thumb-lane"
					style={{ transform: `translate3d(${progress}%, 0, 0)` }}
				>
					<span className="inno-ui-slider__thumb">
						<span className="inno-ui-slider__seat">
							{showMaxMotion ? <span key={`seat-${optionsKey}`} className="inno-ui-slider__seat-charge" /> : null}
							<span key={showMaxMotion ? `core-${optionsKey}` : "core"} className="inno-ui-slider__core" />
							{showMaxMotion ? <span key={`peak-${optionsKey}`} className="inno-ui-slider__core-peak" /> : null}
						</span>
					</span>
				</div>
			</div>
			<input
				type="range"
				className="inno-ui-slider__range"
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
