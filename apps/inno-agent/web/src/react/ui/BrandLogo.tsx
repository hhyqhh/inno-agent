import { memo, useEffect, useRef } from "react";
import { useReducedMotion } from "motion/react";
import { cn } from "./cn.js";

const CYCLE_DURATION_MS = 4400;
const VIEW_X = 96;
const VIEW_Y = 43;
const VIEW_W = 126;
const VIEW_H = 96;
const CSS_WIDTH = 21;
const CSS_HEIGHT = 16;

interface Particle {
	x: number;
	y: number;
	xm: number;
	ym: number;
	xe: number;
	ye: number;
	r0: number;
	r1: number;
	r2: number;
	er: number;
	t1: number;
	t2: number;
	t3: number;
	t4: number;
}

type QuadCurve = readonly [number, number, number, number, number, number];
type SampledQuadCurve = readonly [number, number, number, number, number, number, number];

function mulberry32(seed: number): () => number {
	let state = seed;
	return () => {
		state += 0x6d2b79f5;
		let t = Math.imul(state ^ (state >>> 15), state | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Sample particles directly along a quadratic Bezier stroke so erosion and
 *  particle liftoff align cleanly with the curved ribbon paths. */
function sampleQuadCurve(
	[x0, y0, cx, cy, x1, y1, count]: SampledQuadCurve,
	rand: () => number,
	baseDelay: number,
	spreadDelay: number,
): Particle[] {
	const list: Particle[] = [];
	for (let i = 0; i < count; i++) {
		const u = count === 1 ? 0.5 : i / (count - 1);
		const inv = 1 - u;
		const bx = inv * inv * x0 + 2 * inv * u * cx + u * u * x1;
		const by = inv * inv * y0 + 2 * inv * u * cy + u * u * y1;
		const x = bx + (rand() - 0.5) * 3.2;
		const y = by + (rand() - 0.5) * 3.2;
		const wave = (bx - 108) / 98;
		const t1 = Math.max(0.01, Math.min(0.92, baseDelay + wave * spreadDelay + (rand() - 0.5) * 0.02));
		const angle = (rand() - 0.5) * 0.9;
		const dist = 5 + rand() * 8;
		const dx = Math.cos(angle) * dist;
		const dy = Math.sin(angle) * dist;
		const roll = rand();
		const r = roll < 0.45 ? 1.3 + rand() * 0.6 : roll < 0.82 ? 2.1 + rand() * 0.7 : 2.9 + rand() * 0.8;
		list.push({
			x,
			y,
			xm: x + dx * 0.62,
			ym: y + dy * 0.62,
			xe: x + dx,
			ye: y + dy,
			r0: r * 0.35,
			r1: r,
			r2: r * 0.6,
			er: 11.5 + r * 1.4,
			t1,
			t2: t1 + 0.06,
			t3: t1 + 0.14,
			t4: t1 + 0.2,
		});
	}
	return list;
}

function createStardust(): Particle[] {
	const rand = mulberry32(67);
	const iaCurves: ReadonlyArray<SampledQuadCurve> = [
		[144, 58, 128, 92, 111, 124, 8],
		[170, 58, 154, 92, 137, 124, 7],
		[170, 58, 188, 90, 201, 124, 7],
		[153, 105, 171, 96, 188, 105, 4],
	];
	const aiCurves: ReadonlyArray<SampledQuadCurve> = [
		[148, 58, 131, 94, 114, 124, 7],
		[148, 58, 166, 90, 179, 124, 7],
		[131, 105, 149, 96, 166, 105, 4],
		[199, 58, 195, 92, 199, 124, 8],
	];
	return [
		...iaCurves.flatMap((curve) => sampleQuadCurve(curve, rand, 0.02, 0.13)),
		...aiCurves.flatMap((curve) => sampleQuadCurve(curve, rand, 0.52, 0.13)),
	];
}

const PARTICLES = createStardust();

const MAIN_STROKES: ReadonlyArray<readonly [QuadCurve, QuadCurve]> = [
	[[144, 58, 128, 92, 111, 124], [148, 58, 131, 94, 114, 124]],
	[[170, 58, 154, 92, 137, 124], [148, 58, 166, 90, 179, 124]],
	[[170, 58, 188, 90, 201, 124], [199, 58, 195, 92, 199, 124]],
];
const BAR_IA: QuadCurve = [153, 105, 171, 96, 188, 105];
const BAR_MID: QuadCurve = [160, 104, 160, 104, 160, 104];
const BAR_AI: QuadCurve = [131, 105, 149, 96, 166, 105];

/** Exact 1D cubic-bezier evaluator (4 Newton iterations) matching SMIL keySplines. */
function makeCubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
	const cx = 3 * x1;
	const bx = 3 * (x2 - x1) - cx;
	const ax = 1 - cx - bx;
	const cy = 3 * y1;
	const by = 3 * (y2 - y1) - cy;
	const ay = 1 - cy - by;
	return (x: number): number => {
		if (x <= 0) return 0;
		if (x >= 1) return 1;
		let t = x;
		for (let i = 0; i < 4; i++) {
			const dx = ((ax * t + bx) * t + cx) * t - x;
			const d = (3 * ax * t + 2 * bx) * t + cx;
			if (Math.abs(d) < 1e-6) break;
			t -= dx / d;
		}
		t = Math.max(0, Math.min(1, t));
		return ((ay * t + by) * t + cy) * t;
	};
}

const EASE_STANDARD = makeCubicBezier(0.4, 0, 0.2, 1);
const EASE_LIFTOFF = makeCubicBezier(0.22, 1, 0.36, 1);

function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

function drawQuad(ctx: CanvasRenderingContext2D, a: QuadCurve, b: QuadCurve, t: number): void {
	ctx.beginPath();
	ctx.moveTo(lerp(a[0], b[0], t), lerp(a[1], b[1], t));
	ctx.quadraticCurveTo(
		lerp(a[2], b[2], t),
		lerp(a[3], b[3], t),
		lerp(a[4], b[4], t),
		lerp(a[5], b[5], t),
	);
	ctx.stroke();
}

function drawFrame(
	ctx: CanvasRenderingContext2D,
	progress: number,
	color: string,
	scaleX: number,
	scaleY: number,
	animate: boolean,
): void {
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
	ctx.setTransform(scaleX, 0, 0, scaleY, -VIEW_X * scaleX, -VIEW_Y * scaleY);

	let morph = 0;
	if (animate) {
		if (progress < 0.34) morph = 0;
		else if (progress < 0.48) morph = EASE_STANDARD((progress - 0.34) / 0.14);
		else if (progress < 0.84) morph = 1;
		else if (progress < 0.98) morph = 1 - EASE_STANDARD((progress - 0.84) / 0.14);
		else morph = 0;
	}

	// 1. Draw /A <-> AI ribbon strokes directly onto the small offscreen canvas.
	ctx.globalCompositeOperation = "source-over";
	ctx.globalAlpha = 1;
	ctx.strokeStyle = color;
	ctx.fillStyle = color;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.lineWidth = 11;

	for (const [ia, ai] of MAIN_STROKES) {
		drawQuad(ctx, ia, ai, morph);
	}

	// Crossbar morphs through center collapse with matching opacity fade.
	let barFrom = BAR_IA;
	let barTo = BAR_IA;
	let barT = 0;
	let barOpacity = 1;
	if (animate) {
		if (progress < 0.34) {
			barFrom = BAR_IA; barTo = BAR_IA; barT = 0; barOpacity = 1;
		} else if (progress < 0.41) {
			const u = (progress - 0.34) / 0.07;
			barFrom = BAR_IA; barTo = BAR_MID; barT = EASE_STANDARD(u); barOpacity = 1 - u;
		} else if (progress < 0.48) {
			const u = (progress - 0.41) / 0.07;
			barFrom = BAR_MID; barTo = BAR_AI; barT = EASE_STANDARD(u); barOpacity = u;
		} else if (progress < 0.84) {
			barFrom = BAR_AI; barTo = BAR_AI; barT = 0; barOpacity = 1;
		} else if (progress < 0.91) {
			const u = (progress - 0.84) / 0.07;
			barFrom = BAR_AI; barTo = BAR_MID; barT = EASE_STANDARD(u); barOpacity = 1 - u;
		} else if (progress < 0.98) {
			const u = (progress - 0.91) / 0.07;
			barFrom = BAR_MID; barTo = BAR_IA; barT = EASE_STANDARD(u); barOpacity = u;
		}
	}
	if (barOpacity > 0.01) {
		ctx.lineWidth = 8;
		ctx.globalAlpha = barOpacity;
		drawQuad(ctx, barFrom, barTo, barT);
	}

	if (!animate) return;

	// 2. Carve dissolve erosion wave using destination-out (replaces nested SVG <mask>).
	let hasActiveParticles = false;
	ctx.globalCompositeOperation = "destination-out";
	ctx.globalAlpha = 1;
	ctx.beginPath();
	for (let i = 0; i < PARTICLES.length; i++) {
		const p = PARTICLES[i]!;
		if (progress <= p.t1 || progress >= p.t4) continue;
		hasActiveParticles = true;
		let er = 0;
		if (progress < p.t2) er = p.er * EASE_STANDARD((progress - p.t1) / (p.t2 - p.t1));
		else if (progress < p.t3) er = p.er;
		else er = p.er * (1 - EASE_STANDARD((progress - p.t3) / (p.t4 - p.t3)));
		if (er > 0.2) {
			ctx.moveTo(p.x + er, p.y);
			ctx.arc(p.x, p.y, er, 0, Math.PI * 2);
		}
	}
	if (hasActiveParticles) ctx.fill();

	// 3. Draw active stardust particles on top.
	if (!hasActiveParticles) return;
	ctx.globalCompositeOperation = "source-over";
	for (let i = 0; i < PARTICLES.length; i++) {
		const p = PARTICLES[i]!;
		if (progress <= p.t1 || progress >= p.t4) continue;
		let px: number;
		let py: number;
		let opacity: number;
		let radius: number;
		if (progress < p.t2) {
			const u = (progress - p.t1) / (p.t2 - p.t1);
			const posU = EASE_LIFTOFF(u);
			const stdU = EASE_STANDARD(u);
			px = lerp(p.x, p.xm, posU);
			py = lerp(p.y, p.ym, posU);
			opacity = 0.95 * stdU;
			radius = lerp(p.r0, p.r1, stdU);
		} else if (progress < p.t3) {
			const u = EASE_STANDARD((progress - p.t2) / (p.t3 - p.t2));
			px = lerp(p.xm, p.xe, u);
			py = lerp(p.ym, p.ye, u);
			opacity = lerp(0.95, 0.55, u);
			radius = lerp(p.r1, p.r2, u);
		} else {
			const u = EASE_STANDARD((progress - p.t3) / (p.t4 - p.t3));
			px = lerp(p.xe, p.x, u);
			py = lerp(p.ye, p.y, u);
			opacity = lerp(0.55, 0, u);
			radius = lerp(p.r2, p.r0, u);
		}
		if (opacity <= 0.01 || radius <= 0.1) continue;
		ctx.globalAlpha = opacity;
		ctx.beginPath();
		ctx.arc(px, py, radius, 0, Math.PI * 2);
		ctx.fill();
	}
}

/**
 * Animated curved-ribbon /A <-> AI morphing mark with stardust dissolve,
 * rendered on a tiny HiDPI 2D canvas in one rAF loop instead of 265 SMIL
 * <animate> elements and nested SVG <mask> layers.
 */
export const WorkingLogo = memo(function WorkingLogo({ className = "" }: { className?: string }) {
	const reduceMotion = useReducedMotion();
	const canvasRef = useRef<HTMLCanvasElement | null>(null);

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		let ctx: CanvasRenderingContext2D | null = null;
		try {
			ctx = canvas.getContext("2d");
		} catch {
			return;
		}
		if (!ctx) return;

		const dpr = Math.min(3, Math.max(1, typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1));
		const cssW = canvas.clientWidth || CSS_WIDTH;
		const cssH = canvas.clientHeight || CSS_HEIGHT;
		const pixelW = Math.round(cssW * dpr);
		const pixelH = Math.round(cssH * dpr);
		if (canvas.width !== pixelW) canvas.width = pixelW;
		if (canvas.height !== pixelH) canvas.height = pixelH;
		const scaleX = pixelW / VIEW_W;
		const scaleY = pixelH / VIEW_H;

		let color = "#111827";
		const readColor = () => {
			if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return;
			const resolved = window.getComputedStyle(canvas).color;
			if (resolved) color = resolved;
		};
		readColor();

		const renderAt = (now: number) => {
			const progress = reduceMotion ? 0 : ((now % CYCLE_DURATION_MS) + CYCLE_DURATION_MS) % CYCLE_DURATION_MS / CYCLE_DURATION_MS;
			drawFrame(ctx!, progress, color, scaleX, scaleY, !reduceMotion);
		};

		// Keep theme color synchronized when light/dark theme toggles without
		// calling getComputedStyle on every animation frame.
		const themeObserver = typeof MutationObserver !== "undefined"
			? new MutationObserver(() => {
				readColor();
				if (reduceMotion) renderAt(0);
			})
			: null;
		if (themeObserver && typeof document !== "undefined") {
			themeObserver.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ["data-theme", "class", "style"],
			});
		}

		if (reduceMotion || typeof requestAnimationFrame !== "function") {
			renderAt(0);
			return () => {
				themeObserver?.disconnect();
			};
		}

		let frameId: number | null = null;
		const tick = (now: number) => {
			frameId = null;
			if (typeof document !== "undefined" && document.hidden) return;
			renderAt(now);
			frameId = requestAnimationFrame(tick);
		};
		const start = () => {
			if (frameId !== null) return;
			if (typeof document !== "undefined" && document.hidden) return;
			frameId = requestAnimationFrame(tick);
		};
		const stop = () => {
			if (frameId !== null) {
				cancelAnimationFrame(frameId);
				frameId = null;
			}
		};
		const onVisibilityChange = () => {
			if (document.hidden) stop();
			else start();
		};
		renderAt(typeof performance !== "undefined" ? performance.now() : 0);
		start();
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibilityChange);
		}
		return () => {
			stop();
			themeObserver?.disconnect();
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", onVisibilityChange);
			}
		};
	}, [reduceMotion]);

	return (
		<canvas
			ref={canvasRef}
			width={CSS_WIDTH * 2}
			height={CSS_HEIGHT * 2}
			aria-hidden="true"
			className={cn(
				"inno-trace-working-logo block flex-none w-[21px] h-4 text-inno-text [contain:layout_style_paint] [transform:translateZ(0)]",
				className,
			)}
		/>
	);
});

/** Static brand logo matching the canonical solid-triangle mark in build/icon.svg. */
export const BrandLogo = memo(function BrandLogo({
	className = "inno-windows-titlebar-logo w-5 h-5 flex-[0_0_20px] rounded-[5px] inline-flex items-center justify-center overflow-hidden [background:linear-gradient(155deg,#1b1f2e_0%,#10121c_56%,#090a10_100%)] shadow-[0_1px_3px_rgb(15_23_42/18%)]",
	svgClassName = "inno-windows-titlebar-logo-svg w-3.5 h-3.5 block",
}: {
	className?: string;
	svgClassName?: string;
}) {
	return (
		<span className={className} data-testid="app-logo" aria-hidden="true">
			<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className={svgClassName}>
				<defs>
					<linearGradient id="inno-brand-i-grad" x1="13" y1="47" x2="27" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#C7D7FF" />
						<stop offset="100%" stopColor="#FFFFFF" />
					</linearGradient>
					<linearGradient id="inno-brand-a-grad" x1="24" y1="47" x2="51" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#6B93FF" />
						<stop offset="52%" stopColor="#7B6CFF" />
						<stop offset="100%" stopColor="#C4B5FD" />
					</linearGradient>
					<linearGradient id="inno-brand-bridge-grad" x1="31" y1="48" x2="44" y2="38" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#85A6FF" />
						<stop offset="100%" stopColor="#B8A9FF" />
					</linearGradient>
					<linearGradient id="inno-brand-spark-grad" x1="45" y1="10" x2="56" y2="21" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#FFFFFF" />
						<stop offset="100%" stopColor="#BFD3FF" />
					</linearGradient>
				</defs>
				<path d="M13.1 46.9Q20.2 33.4 27.0 19.1" stroke="url(#inno-brand-i-grad)" strokeWidth="4.2" strokeLinecap="round" />
				<path d="M24.0 46.9Q31.2 33.4 37.9 19.1Q45.4 32.6 50.9 46.9" stroke="url(#inno-brand-a-grad)" strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
				<path d="M37.7 38.6L43.4 47.0Q44.0 47.9 42.9 47.9L32.5 47.9Q31.4 47.9 32.0 47.0Z" fill="url(#inno-brand-bridge-grad)" />
				<path d="M50.5 10.2L52.0 14.2L56.0 15.7L52.0 17.2L50.5 21.2L49.0 17.2L45.0 15.7L49.0 14.2L50.5 10.2Z" fill="url(#inno-brand-spark-grad)" />
			</svg>
		</span>
	);
});
