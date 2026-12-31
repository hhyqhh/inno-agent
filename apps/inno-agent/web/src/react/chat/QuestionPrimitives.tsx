import { motion, useReducedMotion } from "motion/react";
import { isReducedMotionPreferred } from "../../utils/reduce-motion.js";
import { cn } from "../ui/index.js";

/** Pure props helpers shared by pending and archived questionnaire cards. */

export function optionLetter(index: number): string {
	if (!Number.isInteger(index) || index < 0) return "";
	let label = "";
	for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
		label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
	}
	return label;
}

export function resolveQuestionHeader(header: string, fallback: string): string {
	const trimmed = header.trim();
	return trimmed || fallback;
}

/** Find the next unanswered question wrapping around from `currentTab`.
 *  Returns `-1` when every question has an answer. */
export function buildNextBlankIndex(
	currentTab: number,
	total: number,
	isAnswered: (index: number) => boolean,
): number {
	for (let step = 1; step <= total; step++) {
		const candidate = (currentTab + step) % total;
		if (!isAnswered(candidate)) return candidate;
	}
	return -1;
}

/** Scoped light/dark palette tokens cloned 1:1 from Inno-Questions-Motion.html
 *  so the questionnaire card matches the prototype without altering global themes. */
export const QUESTION_THEME_VARS =
	"[--q-paper:#fff] [--q-line:#e6ecf5] [--q-dark:#18243c] [--q-second:#596984] [--q-muted:#74839b] [--q-accent:#366cf5] [--q-fill:#edf4ff] [--q-wash:#f6f8fc] [--q-hover:#f6f9fe] [--q-glow:#eef5ff] [--q-soft:#f5f3ff] [--q-sel:#e9f2ff] [--q-green:#098e72] [--q-green-bg:#e5f8ef] dark:[--q-paper:#1b202b] dark:[--q-line:#303949] dark:[--q-dark:#f3f6ff] dark:[--q-second:#bfcae0] dark:[--q-muted:#99aac4] dark:[--q-accent:#8baeff] dark:[--q-fill:#273958] dark:[--q-wash:#252d3c] dark:[--q-hover:#232d3e] dark:[--q-glow:#1e2c43] dark:[--q-soft:#262445] dark:[--q-sel:#293f65] dark:[--q-green:#69ddbb] dark:[--q-green-bg:#153c36]";

/** Exact prototype ease curves from Inno-Questions-Motion.html / Inno-Questions-ABCD.html. */
export const MOTION_EASE = [0.2, 0.78, 0.19, 1] as const;
export const MOTION_SHEET_EASE = [0.19, 0.78, 0.2, 1] as const;
export const MOTION_SHEET_EASE_CSS = "cubic-bezier(0.19, 0.78, 0.2, 1)";
export const MOTION_LEAF_EASE = [0.23, 0.8, 0.22, 1] as const;
export const MOTION_WASH_EASE = [0.19, 0.82, 0.22, 1] as const;
const MOTION_FLIGHT_EASE = "cubic-bezier(0.3, 0.07, 0.18, 1)";

/** Shared expanded header styling for single-/multi-question answered and cancelled
 *  cards; the gradient lives on background-image, so hover uses a ::before wash. */
export const EXPANDED_HEADER_CLASS =
	"relative isolate min-h-[52px] [html[data-ui-scale=compact]_&]:min-h-10 w-full justify-start gap-2.5 rounded-none rounded-t-[20px] px-4 py-[11px] transition-[background-color,border-color,color,box-shadow] duration-[170ms] ease-[cubic-bezier(0.2,0.78,0.19,1)] motion-reduce:transition-none before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:bg-[color-mix(in_srgb,var(--q-dark)_4%,transparent)] dark:before:bg-[color-mix(in_srgb,var(--q-dark)_7%,transparent)] before:opacity-0 before:transition-opacity before:duration-[170ms] before:ease-[cubic-bezier(0.2,0.78,0.19,1)] motion-reduce:before:transition-none enabled:hover:before:opacity-100 enabled:active:before:opacity-100 enabled:active:before:bg-[color-mix(in_srgb,var(--q-dark)_6%,transparent)]";

// Explicit DESIGN.md local exception: bundled 3D gradient A–Z artwork copied
// from Inno-Answer-Keys.zip into `public/answer-keys/`.
export function OptionLetterBadge({
	index,
	selected = false,
	size = "md",
	className,
	...rest
}: {
	index: number;
	selected?: boolean;
	size?: "xs" | "sm" | "md";
	className?: string;
	"data-option-badge"?: string;
	"data-flight-label"?: string;
}) {
	const letter = optionLetter(index);
	if (!letter) return null;

	if (index < 26) {
		const dimensionClass = size === "xs"
			? "h-[15px] w-[15px]"
			: size === "sm"
				? "h-[18px] w-[18px]"
				: "h-[30px] w-[30px]";
		return (
			<span
				aria-hidden="true"
				className={cn(
					"inline-flex shrink-0 select-none items-center justify-center drop-shadow-[0_2px_2px_rgba(25,49,106,0.09)]",
					dimensionClass,
					className,
				)}
				{...rest}
			>
				<img
					src={`/answer-keys/${letter}.svg`}
					alt=""
					aria-hidden="true"
					draggable={false}
					className="block h-full w-full select-none object-contain"
				/>
			</span>
		);
	}

	return (
		<span
			aria-hidden="true"
			className={cn(
				"inline-flex shrink-0 select-none items-center justify-center rounded-md border font-semibold leading-none tracking-tight tabular-nums transition-colors",
				size === "md"
					? "h-[30px] min-w-[30px] px-1 text-xs"
					: "h-[18px] min-w-[18px] px-1 text-[length:var(--inno-font-size-2xs)]",
				selected
					? "border-[color-mix(in_srgb,var(--inno-accent)_38%,var(--inno-border))] bg-inno-accent-soft text-inno-accent"
					: "border-inno-border bg-inno-surface-muted text-inno-text-muted",
				className,
			)}
			{...rest}
		>
			{letter}
		</span>
	);
}

/** Checkmark SVG with stroke-draw reveal matching the prototype's `draw` keyframe. */
export function DrawnCheck({
	size = 12,
	strokeWidth = 2.8,
	delay = 0,
	duration = 0.28,
	className,
}: {
	size?: number;
	strokeWidth?: number;
	delay?: number;
	duration?: number;
	className?: string;
}) {
	const reduced = useReducedMotion();
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={strokeWidth}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={cn("shrink-0", className)}
		>
			<motion.path
				d="M20 6 9 17l-5-5"
				initial={reduced ? false : { pathLength: 0, opacity: 0.4 }}
				animate={{ pathLength: 1, opacity: 1 }}
				transition={reduced ? { duration: 0 } : { duration, delay, ease: [0.23, 1, 0.32, 1] }}
			/>
		</svg>
	);
}

/** Circular progress meter replicating Motion's receipt pop, arc draw, and check stroke. */
export function QuestionMeter({
	count,
	total,
	size = "sm",
	animateReceipt = false,
	className,
}: {
	count: number;
	total: number;
	size?: "sm" | "md";
	/** Plays the initial spring pop + arc draw when mounted inside an archived receipt header. */
	animateReceipt?: boolean;
	className?: string;
}) {
	const reduced = useReducedMotion();
	const safeTotal = Math.max(total, 1);
	const clamped = Math.max(0, Math.min(count, safeTotal));
	const ratio = clamped / safeTotal;
	const full = clamped === safeTotal;
	const receiptDelay = animateReceipt ? 0.115 : 0;
	const containerClass = cn(
		"relative inline-grid shrink-0 place-items-center",
		size === "md" ? "h-5 w-5" : "h-[18px] w-[18px]",
		full ? "text-[var(--q-green,var(--inno-success))]" : "text-[var(--q-accent,var(--inno-accent))]",
		className,
	);

	// Skip Framer Motion wrappers on settled completed meters (collapsed cards /
	// history) so static rows never allocate idle compositor layers inside masked scroll views.
	if (!animateReceipt && full) {
		return (
			<span className={containerClass} aria-hidden="true">
				<svg viewBox="0 0 24 24" fill="none" strokeWidth="2.7" className="h-full w-full">
					<circle cx="12" cy="12" r="9" stroke="currentColor" opacity="0.17" />
					<circle cx="12" cy="12" r="9" stroke="currentColor" strokeLinecap="round" transform="rotate(-90 12 12)" />
					<path d="m8.1 12 2.6 2.6 5.2-5.5" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
				</svg>
			</span>
		);
	}

	return (
		<motion.span
			className={containerClass}
			initial={animateReceipt && !reduced ? { opacity: 0, scale: 0.75 } : false}
			animate={animateReceipt && !reduced ? { opacity: 1, scale: [0.75, 1.06, 1] } : { opacity: 1, scale: 1 }}
			transition={
				animateReceipt && !reduced
					? { duration: 0.3, delay: receiptDelay + 0.018, times: [0, 0.76, 1], ease: MOTION_EASE }
					: { duration: 0 }
			}
			aria-hidden="true"
		>
			<svg viewBox="0 0 24 24" fill="none" strokeWidth="2.7" className="h-full w-full">
				<circle cx="12" cy="12" r="9" stroke="currentColor" opacity="0.17" />
				<motion.circle
					cx="12"
					cy="12"
					r="9"
					stroke="currentColor"
					strokeLinecap="round"
					transform="rotate(-90 12 12)"
					// Drive arc via Motion's normalized pathLength (0–1); mixing raw SVG
					// pathLength={100} with strokeDashoffset caused Motion's buildSVGPath
					// normalization (pathLength=1) to collide and stall mid-arc.
					initial={animateReceipt && !reduced ? { pathLength: 0, opacity: 0 } : false}
					animate={{ pathLength: ratio, opacity: ratio > 0 ? 1 : 0 }}
					transition={
						reduced
							? { duration: 0 }
							: animateReceipt
								? { duration: 0.326, delay: receiptDelay, ease: MOTION_EASE }
								: { duration: 0.43, ease: MOTION_EASE }
					}
				/>
				{full ? (
					<motion.path
						d="m8.1 12 2.6 2.6 5.2-5.5"
						stroke="currentColor"
						strokeWidth="2.2"
						strokeLinejoin="round"
						strokeLinecap="round"
						initial={animateReceipt && !reduced ? { pathLength: 0, opacity: 0 } : false}
						animate={{ pathLength: 1, opacity: 1 }}
						transition={
							reduced
								? { duration: 0 }
								: {
									duration: animateReceipt ? 0.2 : 0.36,
									delay: animateReceipt ? receiptDelay + 0.13 : 0,
									ease: MOTION_EASE,
								}
						}
					/>
				) : null}
			</svg>
		</motion.span>
	);
}

interface PendingBadgeFlight {
	label: string;
	rect: DOMRect;
	cardRect: DOMRect | null;
	expiresAt: number;
}

const FLIGHT_TTL_MS = 1500;
let pendingFlight: PendingBadgeFlight | null = null;

/** Record the source badge position (and optional card geometry/ghost fade)
 *  immediately before a single-question single-select submit unmounts `QuestionDialog`. */
export function captureBadgeFlight(label: string, source: Element | null, cardEl?: HTMLElement | null): void {
	if (typeof window === "undefined" || !source) return;
	const rect = source.getBoundingClientRect();
	if (!rect.width || !rect.height) return;
	const cardRect = cardEl ? cardEl.getBoundingClientRect() : null;
	pendingFlight = {
		label,
		rect,
		cardRect: cardRect && cardRect.height > 0 ? cardRect : null,
		expiresAt: performance.now() + FLIGHT_TTL_MS,
	};

	if (cardEl && cardRect && cardRect.height > 0 && typeof cardEl.animate === "function") {
		const reduced = isReducedMotionPreferred();
		if (!reduced) {
			const ghost = cardEl.cloneNode(true) as HTMLElement;
			ghost.setAttribute("aria-hidden", "true");
			ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
			ghost.querySelectorAll<HTMLElement>("[data-option-badge]").forEach((node) => {
				if (node.getAttribute("data-option-badge") === label) {
					node.style.opacity = "0";
				}
			});
			ghost.style.position = "fixed";
			ghost.style.left = `${cardRect.left}px`;
			ghost.style.top = `${cardRect.top}px`;
			ghost.style.width = `${cardRect.width}px`;
			ghost.style.height = `${cardRect.height}px`;
			ghost.style.margin = "0";
			ghost.style.zIndex = "40";
			ghost.style.pointerEvents = "none";
			ghost.style.transformOrigin = "top center";
			ghost.style.border = "0";
			ghost.style.boxShadow = "none";
			ghost.style.background = "transparent";
			document.body.append(ghost);
			const fade = ghost.animate(
				[
					{ opacity: 1, transform: "translateY(0) scale(1)" },
					{ opacity: 0, transform: "translateY(-7px) scale(0.99)" },
				],
				{ duration: 150, easing: "cubic-bezier(0.2, 0.78, 0.19, 1)" },
			);
			const removeGhost = () => ghost.remove();
			fade.onfinish = removeGhost;
			fade.oncancel = removeGhost;
		}
	}
}

/** Play the one-shot glide (435ms, mid-arc scale 1.13) from the captured option
 *  badge into the archived summary badge and shrink the card height smoothly. */
export function consumeBadgeFlight(
	label: string,
	dest: HTMLElement | null,
	reducedMotion: boolean,
	destCard?: HTMLElement | null,
): void {
	if (!pendingFlight) return;
	if (performance.now() > pendingFlight.expiresAt) {
		pendingFlight = null;
		return;
	}
	if (pendingFlight.label !== label) return;
	const flight = pendingFlight;
	pendingFlight = null;

	if (reducedMotion || typeof window === "undefined" || !dest || typeof dest.animate !== "function") {
		return;
	}

	if (destCard && flight.cardRect && typeof destCard.animate === "function") {
		const targetHeight = destCard.offsetHeight;
		if (flight.cardRect.height > 5 && targetHeight > 0 && Math.abs(flight.cardRect.height - targetHeight) > 4) {
			destCard.animate(
				[{ height: `${flight.cardRect.height}px` }, { height: `${targetHeight}px` }],
				{ duration: 428, easing: "cubic-bezier(0.34, 0.08, 0.16, 1)" },
			);
		}
	}

	const end = dest.getBoundingClientRect();
	if (!end.width || !end.height) return;
	const dx = flight.rect.left - end.left + (flight.rect.width - end.width) / 2;
	const dy = flight.rect.top - end.top + (flight.rect.height - end.height) / 2;
	if (Math.abs(dy) > window.innerHeight * 0.85) return;

	const coin = dest.cloneNode(true) as HTMLElement;
	coin.setAttribute("aria-hidden", "true");
	coin.style.position = "fixed";
	coin.style.left = `${end.left}px`;
	coin.style.top = `${end.top}px`;
	coin.style.width = `${end.width}px`;
	coin.style.height = `${end.height}px`;
	coin.style.margin = "0";
	coin.style.zIndex = "50";
	coin.style.pointerEvents = "none";
	coin.style.transformOrigin = "center";
	document.body.append(coin);
	dest.style.visibility = "hidden";

	const scale = flight.rect.width / end.width;
	const anim = coin.animate(
		[
			{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
			{ offset: 0.56, transform: `translate(${dx * 0.55}px, ${dy * 0.25}px) scale(1.13)` },
			{ transform: "translate(0, 0) scale(1)" },
		],
		{ duration: 435, easing: MOTION_FLIGHT_EASE },
	);

	let settled = false;
	const cleanup = () => {
		if (settled) return;
		settled = true;
		coin.remove();
		dest.style.visibility = "";
		window.removeEventListener("scroll", stop, true);
		window.removeEventListener("resize", stop);
		document.removeEventListener("pointerdown", stop, true);
		document.removeEventListener("keydown", stop, true);
	};
	const stop = () => {
		anim.cancel();
		cleanup();
	};
	anim.onfinish = cleanup;
	anim.oncancel = cleanup;
	window.addEventListener("scroll", stop, true);
	window.addEventListener("resize", stop);
	document.addEventListener("pointerdown", stop, true);
	document.addEventListener("keydown", stop, true);
}

interface PendingDismissIntent {
	questionId: string;
	expiresAt: number;
}

interface PendingDismissExit {
	questionId: string;
	cardRect: DOMRect;
	startOpacity: number;
	ghost: HTMLElement | null;
	expiresAt: number;
	consumed: boolean;
}

const DISMISS_INTENT_TTL_MS = 10_000;
const DISMISS_EXIT_TTL_MS = 1_500;
let pendingDismissIntent: PendingDismissIntent | null = null;
let pendingDismissExit: PendingDismissExit | null = null;

export function cloneCardGhost(cardEl: HTMLElement): HTMLElement {
	const ghost = cardEl.cloneNode(true) as HTMLElement;
	ghost.setAttribute("aria-hidden", "true");
	ghost.setAttribute("inert", "");
	ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
	// Detach cloned form group names so a fading ghost never competes with active inputs.
	ghost.querySelectorAll("input[name]").forEach((node) => node.removeAttribute("name"));
	ghost.style.margin = "0";
	ghost.style.pointerEvents = "none";
	ghost.style.transformOrigin = "top center";
	return ghost;
}

function playDetachedGhostFade(exit: PendingDismissExit): void {
	const { ghost, cardRect, startOpacity } = exit;
	if (!ghost || typeof document === "undefined" || typeof ghost.animate !== "function") return;
	ghost.style.position = "fixed";
	ghost.style.left = `${cardRect.left}px`;
	ghost.style.top = `${cardRect.top}px`;
	ghost.style.width = `${cardRect.width}px`;
	ghost.style.height = `${cardRect.height}px`;
	ghost.style.zIndex = "40";
	document.body.append(ghost);
	const anim = ghost.animate(
		[
			{ opacity: startOpacity, transform: "translateY(0) scale(1)" },
			{ opacity: 0, transform: "translateY(-8px) scale(0.985)" },
		],
		{ duration: 180, easing: "cubic-bezier(0.2, 0.78, 0.19, 1)" },
	);
	let settled = false;
	const cleanup = () => {
		if (settled) return;
		settled = true;
		ghost.remove();
	};
	anim.onfinish = cleanup;
	anim.oncancel = cleanup;
}

/** Record user-initiated cancellation so unmount knows to animate only real
 *  dismissals and never session switches. */
export function markPendingQuestionDismiss(questionId: string): void {
	if (typeof window === "undefined" || !questionId) return;
	pendingDismissIntent = {
		questionId,
		expiresAt: performance.now() + DISMISS_INTENT_TTL_MS,
	};
}

/** Clear a stale dismiss intent when a restored cancel fails transiently. */
export function clearPendingQuestionDismiss(questionId: string): void {
	if (pendingDismissIntent?.questionId === questionId) {
		pendingDismissIntent = null;
	}
}

/** Capture the exiting pending card right before React removes it. If a
 *  `CancelledQuestionCard` mounts in the same commit it consumes this entry to
 *  morph seamlessly; otherwise a microtask falls back to a detached ghost fade. */
export function captureQuestionDismissExit(questionId: string, cardEl: HTMLElement | null): void {
	if (typeof window === "undefined" || !pendingDismissIntent) return;
	if (performance.now() > pendingDismissIntent.expiresAt) {
		pendingDismissIntent = null;
		return;
	}
	if (pendingDismissIntent.questionId !== questionId) return;
	pendingDismissIntent = null;

	if (!cardEl || isReducedMotionPreferred()) return;
	const cardRect = cardEl.getBoundingClientRect();
	if (cardRect.width <= 0 || cardRect.height <= 0) return;

	const opacitySource = cardEl.closest<HTMLElement>("[data-pending-question]") ?? cardEl;
	const parsedOpacity = Number.parseFloat(window.getComputedStyle(opacitySource).opacity);
	const startOpacity = Number.isFinite(parsedOpacity) ? Math.max(0, Math.min(1, parsedOpacity)) : 1;
	const entry: PendingDismissExit = {
		questionId,
		cardRect,
		startOpacity,
		ghost: cloneCardGhost(cardEl),
		expiresAt: performance.now() + DISMISS_EXIT_TTL_MS,
		consumed: false,
	};
	pendingDismissExit = entry;

	queueMicrotask(() => {
		if (pendingDismissExit !== entry || entry.consumed) return;
		pendingDismissExit = null;
		playDetachedGhostFade(entry);
	});
}

/** Morph a newly mounted `CancelledQuestionCard` from the dismissed pending
 *  card's size down to its collapsed bar while cross-fading the old content out. */
export function consumeQuestionDismissExit(
	questionId: string,
	destCard: HTMLElement | null,
	reducedMotion: boolean,
): void {
	if (!pendingDismissExit) return;
	if (performance.now() > pendingDismissExit.expiresAt) {
		pendingDismissExit = null;
		return;
	}
	if (pendingDismissExit.questionId !== questionId) return;
	const exit = pendingDismissExit;
	exit.consumed = true;
	pendingDismissExit = null;

	if (reducedMotion || typeof window === "undefined" || !destCard || typeof destCard.animate !== "function") {
		return;
	}
	const ghost = exit.ghost;
	const targetHeight = destCard.offsetHeight;
	const targetWidth = destCard.offsetWidth;
	const morphWidth = targetWidth > 0 && Math.abs(exit.cardRect.width - targetWidth) > 4;
	const morphHeight = targetHeight > 0 && Math.abs(exit.cardRect.height - targetHeight) > 4;

	let heightAnim: Animation | null = null;
	if (morphHeight || morphWidth) {
		const fromFrame: Keyframe = { height: `${exit.cardRect.height}px` };
		const toFrame: Keyframe = { height: `${targetHeight}px` };
		if (morphWidth) {
			fromFrame.maxWidth = `${exit.cardRect.width}px`;
			toFrame.maxWidth = `${targetWidth}px`;
		}
		heightAnim = destCard.animate(
			[fromFrame, toFrame],
			{ duration: 340, easing: "cubic-bezier(0.28, 0.08, 0.16, 1)" },
		);
	}

	const summaryTrigger = destCard.querySelector<HTMLElement>("button[aria-expanded]");
	const summaryAnim = summaryTrigger && typeof summaryTrigger.animate === "function"
		? summaryTrigger.animate(
			[{ opacity: 0 }, { opacity: 0, offset: 0.34 }, { opacity: 1 }],
			{ duration: 320, easing: "cubic-bezier(0.2, 0.78, 0.19, 1)" },
		)
		: null;

	let ghostAnim: Animation | null = null;
	if (ghost && typeof ghost.animate === "function") {
		// Keep the ghost anchored inside the clipping rounded card so scrolling
		// and scrollTop anchor compensation never desync the exiting overlay.
		ghost.style.position = "absolute";
		ghost.style.top = "0";
		ghost.style.left = "0";
		ghost.style.width = `${exit.cardRect.width}px`;
		ghost.style.height = `${exit.cardRect.height}px`;
		ghost.style.zIndex = "1";
		ghost.style.border = "0";
		ghost.style.boxShadow = "none";
		ghost.style.background = "transparent";
		destCard.append(ghost);
		ghostAnim = ghost.animate(
			[
				{ opacity: exit.startOpacity, transform: "translateY(0)" },
				{ opacity: 0, transform: "translateY(-6px)" },
			],
			{ duration: 155, easing: "cubic-bezier(0.2, 0.78, 0.19, 1)" },
		);
	}

	let settled = false;
	const removeGhost = () => {
		ghost?.remove();
	};
	const cleanup = () => {
		if (settled) return;
		settled = true;
		removeGhost();
		destCard.removeEventListener("pointerdown", stop);
	};
	const stop = () => {
		heightAnim?.cancel();
		summaryAnim?.cancel();
		ghostAnim?.cancel();
		cleanup();
	};
	if (ghostAnim) {
		ghostAnim.onfinish = removeGhost;
		ghostAnim.oncancel = removeGhost;
	}
	if (heightAnim) {
		heightAnim.onfinish = cleanup;
		heightAnim.oncancel = cleanup;
	} else if (summaryAnim) {
		summaryAnim.onfinish = cleanup;
		summaryAnim.oncancel = cleanup;
	} else {
		cleanup();
	}
	destCard.addEventListener("pointerdown", stop, { once: true });
}
