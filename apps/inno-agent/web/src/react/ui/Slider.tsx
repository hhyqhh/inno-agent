import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export interface SliderOption<Value extends string> {
	value: Value;
	/** Display name read by `aria-valuetext`. */
	label: string;
}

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

const THUMB_SIZE = 24;

/**
 * Fixed seeds for subtle top-stop particles: each travels across the full
 * track width via its wrapper's GPU-composited translateX.
 */
const BUBBLES = [
	{ top: 3, size: 2, duration: 2.3, delay: -0.3, glow: true },
	{ top: 13, size: 3, duration: 2.8, delay: -1.4, glow: true },
	{ top: 7, size: 2, duration: 2.5, delay: -0.9, glow: false },
	{ top: 15, size: 2, duration: 3.1, delay: -2.1, glow: false },
	{ top: 5, size: 2.5, duration: 2.6, delay: -1.7, glow: true },
	{ top: 10, size: 3, duration: 2.4, delay: -0.6, glow: true },
	{ top: 14, size: 2, duration: 2.9, delay: -1.9, glow: false },
];

/**
 * Discrete slider for a short ordered set of named stops.
 *
 * A native range input owns keyboard, touch and assistive-tech behavior; the
 * capsule track, fill, stop dots and thumb are painted beneath it. Moving the
 * thumb only previews (`onValueChange`); releasing a drag or a navigation key
 * commits (`onValueCommit`), so a slow save never fires per pixel.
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
	const [hovered, setHovered] = useState<number | null>(null);

	const commit = (nextIndex: number) => {
		const option = options[nextIndex];
		if (!inert && option && option.value !== value) onValueCommit(option.value);
	};

	const handlePointerMove = (event: PointerEvent<HTMLInputElement>) => {
		if (inert || count < 2 || event.pointerType === "touch") {
			setHovered(null);
			return;
		}
		// The native range covers the dots, so hover is resolved from pointer x.
		const rect = event.currentTarget.getBoundingClientRect();
		const travel = rect.width - THUMB_SIZE;
		const nextIndex = Math.round(((event.clientX - rect.left - THUMB_SIZE / 2) / travel) * (count - 1));
		const center = rect.left + THUMB_SIZE / 2 + (travel * nextIndex) / (count - 1);
		setHovered(Math.abs(event.clientX - center) <= 10 ? nextIndex : null);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (inert && event.key !== "Tab" && event.key !== "Escape") event.preventDefault();
	};

	return (
		<div
			className={`inno-ui-slider${className ? ` ${className}` : ""}`}
			data-disabled={disabled || undefined}
			data-max={atMax && !disabled ? "true" : undefined}
			data-option-count={count}
		>
			{/* Keep the visual layer mounted across stop-list changes so switching models
			    glides smoothly between positions instead of remounting and replaying from 0. */}
			<div className="inno-ui-slider__visual" aria-hidden="true">
				<div className="inno-ui-slider__track">
					{/* Collapse fill to 0 at the leftmost stop so anti-aliased fill edges never bleed around the white thumb. */}
					<div
						className="inno-ui-slider__fill"
						data-empty={atMin || undefined}
						data-max={atMax || undefined}
						style={{ width: atMin ? "0px" : `calc(${THUMB_SIZE / 2}px + (100% - ${THUMB_SIZE}px) * ${progress / 100})` }}
					>
						{atMax && !disabled ? (
							<div className="inno-ui-slider__bubbles">
								{BUBBLES.map((bubble, bubbleIndex) => (
									<span
										key={bubbleIndex}
										className="inno-ui-slider__bubble-lane"
										style={{ animationDuration: `${bubble.duration}s`, animationDelay: `${bubble.delay}s` }}
									>
										<span
											className="inno-ui-slider__bubble"
											data-glow={bubble.glow || undefined}
											style={{ top: bubble.top, width: bubble.size, height: bubble.size }}
										/>
									</span>
								))}
							</div>
						) : null}
					</div>
				</div>
				<div className="inno-ui-slider__stops">
					{options.map((option, optionIndex) => (
						<span
							key={option.value}
							className="inno-ui-slider__stop"
							data-filled={optionIndex <= index && !atMin ? "true" : undefined}
							data-hovered={hovered === optionIndex || undefined}
						/>
					))}
				</div>
				<span className="inno-ui-slider__thumb" style={{ left: `calc((100% - ${THUMB_SIZE}px) * ${progress / 100})` }} />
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
				onPointerDown={(event) => {
					// Blocking the default keeps a disabled/busy slider from moving; the event must still bubble so an open popover dismisses on the same click.
					if (inert) event.preventDefault();
				}}
				onPointerMove={handlePointerMove}
				onPointerLeave={() => setHovered(null)}
				onKeyDown={handleKeyDown}
				// A missing or first-stop value does not always fire change on Home, so the key release confirms it.
				onKeyUp={(event) => {
					if (NAVIGATION_KEYS.has(event.key)) commit(Number(event.currentTarget.value));
				}}
				onPointerUp={(event) => commit(Number(event.currentTarget.value))}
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
