import { memo, useEffect, useId, useRef } from "react";
import { useReducedMotionConfig } from "motion/react";
import { cn } from "./cn.js";

const CYCLE_DURATION_MS = 5200;
const TAU = 2 * Math.PI;
const STROKE_WIDTH = 8.55;
const BAND_SAMPLES = 40;
const CURVE_SAMPLES_PER_SEG = 40;

type Point2D = readonly [number, number];
type CubicSegment = readonly [Point2D, Point2D, Point2D, Point2D];

interface WorkingLogoPathFrame {
	d: string;
	o: number;
}

const LETTER_SEGMENTS: readonly CubicSegment[] = [
	[[32, 11], [28.7, 18], [25.3, 25], [22, 32]],
	[[22, 32], [18.7, 39], [15.3, 46], [12, 53]],
	[[31.5, 53], [37.1, 41.1], [43.9, 26.7], [49, 15.6]],
	[[49, 15.6], [50, 13.4], [50.7, 12.3], [51.5, 12.3]],
	[[51.5, 12.3], [52.3, 12.3], [53, 13.4], [54, 15.6]],
	[[54, 15.6], [59.1, 26.7], [65.9, 41.1], [71.5, 53]],
];

const FACET_SEGMENTS: readonly CubicSegment[] = [
	[[-2, -6], [-1, -8], [1, -8], [2, -6]],
	[[2, -6], [4, -2], [6, 2], [8, 6]],
	[[8, 6], [8.9, 7.8], [8.1, 9], [6.1, 9]],
	[[6.1, 9], [2, 9], [-2, 9], [-6.1, 9]],
	[[-6.1, 9], [-8.1, 9], [-8.9, 7.8], [-8, 6]],
	[[-8, 6], [-6, 2], [-4, -2], [-2, -6]],
];

const GEM_RADIUS = 4.18;
const GEM_K = (4 / 3) * Math.tan(Math.PI / 12);
const ARC_SIGNS = [0, 1, -1, 0] as const;

function gemArcPoint(theta: number, s: number): Point2D {
	return [
		GEM_RADIUS * (Math.cos(theta) - s * GEM_K * Math.sin(theta)),
		GEM_RADIUS * (Math.sin(theta) + s * GEM_K * Math.cos(theta)),
	];
}

const ROUNDED_GEM_SEGMENTS: readonly CubicSegment[] = FACET_SEGMENTS.map(
	(_, i) => [
		gemArcPoint((i - 2) * (Math.PI / 3), ARC_SIGNS[0]),
		gemArcPoint((i - 2) * (Math.PI / 3), ARC_SIGNS[1]),
		gemArcPoint((i - 1) * (Math.PI / 3), ARC_SIGNS[2]),
		gemArcPoint((i - 1) * (Math.PI / 3), ARC_SIGNS[3]),
	],
);

function lerp(a: number, b: number, k: number): number {
	return a + (b - a) * k;
}

function blend(a: Point2D, b: Point2D, k: number): Point2D {
	return [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
}

function fmt(x: number): number {
	return +x.toFixed(2);
}

function pt(p: Point2D): string {
	return `${fmt(p[0])} ${fmt(p[1])}`;
}

function cubic(c: CubicSegment): string {
	return `C${pt(c[1])} ${pt(c[2])} ${pt(c[3])}`;
}

function pathOf(segs: readonly CubicSegment[]): string {
	return `M${pt(segs[0]![0])}${segs.map(cubic).join("")}`;
}

function splitCubic([a, b, c, d]: CubicSegment, k: number): readonly [CubicSegment, CubicSegment] {
	const e = blend(a, b, k);
	const f = blend(b, c, k);
	const g = blend(c, d, k);
	const h = blend(e, f, k);
	const i = blend(f, g, k);
	const j = blend(h, i, k);
	return [
		[a, e, h, j],
		[j, i, g, d],
	];
}

function smootherstep(t: number, a: number, b: number): number {
	const u = Math.min(1, Math.max(0, (t - a) / (b - a)));
	return u * u * u * (10 + u * (6 * u - 15));
}

function fadeWindow(t: number, a: number, b: number, c: number, d: number): number {
	return smootherstep(t, a, b) - smootherstep(t, c, d);
}

/** Integrals of cosine ramps keep the velocity and acceleration continuous. */
function glide(at: number): number {
	const x = at - 0.222;
	const duration = 0.48;
	const ramp = 0.123;
	const run = duration - ramp;
	const rampIn = (u: number) => (u - (ramp * Math.sin((Math.PI * u) / ramp)) / Math.PI) / (2 * run);
	if (x <= 0) return 0;
	if (x >= duration) return 1;
	if (x < ramp) return rampIn(x);
	if (x > run) return 1 - rampIn(duration - x);
	return (x - ramp / 2) / run;
}

function handlePoint(origin: Point2D, point: Point2D): Point2D {
	const x = point[0] - origin[0];
	const y = point[1] - origin[1];
	const scale = 14 / (Math.hypot(x, y) || 1);
	return [origin[0] + x * scale, origin[1] + y * scale];
}

function sampleCurve(segments: readonly CubicSegment[]): { at: (k: number) => Point2D; length: number } {
	let length = 0;
	const points: Point2D[] = [segments[0]![0]];
	const lengths: number[] = [0];
	for (const seg of segments) {
		for (let j = 1; j <= CURVE_SAMPLES_PER_SEG; j++) {
			// Sample the cubic directly. Splitting it here creates two unused
			// curve segments and six temporary points per sample.
			const t = j / CURVE_SAMPLES_PER_SEG;
			const u = 1 - t;
			const a = u * u * u;
			const b = 3 * u * u * t;
			const c = 3 * u * t * t;
			const d = t * t * t;
			const q: Point2D = [
				a * seg[0][0] + b * seg[1][0] + c * seg[2][0] + d * seg[3][0],
				a * seg[0][1] + b * seg[1][1] + c * seg[2][1] + d * seg[3][1],
			];
			const last = points[points.length - 1]!;
			length += Math.hypot(q[0] - last[0], q[1] - last[1]);
			lengths.push(length);
			points.push(q);
		}
	}
	const at = (k: number): Point2D => {
		const d = Math.max(0, Math.min(1, k)) * length;
		let l = 0;
		let h = points.length - 1;
		while (h > l + 1) {
			const m = (l + h) >> 1;
			if (lengths[m]! < d) l = m;
			else h = m;
		}
		const span = lengths[h]! - lengths[l]!;
		return blend(points[l]!, points[h]!, span > 0 ? (d - lengths[l]!) / span : 0);
	};
	return { at, length };
}

function movePoint(x: Point2D, n: Point2D, k: number): Point2D {
	return [x[0] + n[0] * k, x[1] + n[1] * k];
}

function computeSatinPose(t: number): readonly WorkingLogoPathFrame[] {
	const wave = fadeWindow(t, 0.086, 0.307, 0.705, 0.923);
	const p = (TAU * (t - 0.29)) / 0.417;
	const shift = wave * Math.sin(p);
	const tilt = 0.082 * wave * Math.cos(p - 0.52);
	const cosTilt = Math.cos(tilt);
	const sinTilt = Math.sin(tilt);
	const turn = ([x, y]: Point2D): Point2D => [
		42 + (x - 42) * cosTilt - (y - 32) * sinTilt,
		32 + (x - 42) * sinTilt + (y - 32) * cosTilt,
	];

	const lo = 15.8 + 2.35 * shift;
	const hi = 15.8 - 2.35 * shift;
	const ll = 23 + 1.1 * shift;
	const rr = 61 + 1.1 * shift;
	const left = 9.8 - 0.8 * shift;
	const right = 74.2 - 0.8 * shift;

	const a: Point2D = [ll, 32 - lo];
	const b: Point2D = [left, 32];
	const c: Point2D = [ll, 32 + lo];
	const d: Point2D = [rr, 32 - hi];
	const e: Point2D = [right, 32];
	const f: Point2D = [rr, 32 + hi];
	const across: CubicSegment = [c, [ll + 14, c[1]], [rr - 14, d[1]], d];
	const [acrossA, acrossB] = splitCubic(across, 0.66);

	const rawRibbon: readonly CubicSegment[] = [
		[a, [ll - 8.2, a[1]], [left, 32 - lo * 0.58], b],
		[b, [left, 32 + lo * 0.58], [ll - 8.2, c[1]], c],
		acrossA,
		acrossB,
		[d, [rr + 8.2, d[1]], [right, 32 - hi * 0.58], e],
		[e, [right, 32 + hi * 0.58], [rr + 8.2, f[1]], f],
	];
	const ribbon: readonly CubicSegment[] = rawRibbon.map(
		(seg) => [turn(seg[0]), turn(seg[1]), turn(seg[2]), turn(seg[3])],
	);

	// One shared timing value at each junction keeps the handles tangent.
	const gate = [
		fadeWindow(t, 0.009, 0.203, 0.755, 0.932),
		fadeWindow(t, 0.018, 0.217, 0.757, 0.946),
		fadeWindow(t, 0.034, 0.221, 0.765, 0.955),
		fadeWindow(t, 0.046, 0.222, 0.768, 0.965),
		fadeWindow(t, 0.052, 0.23, 0.77, 0.983),
		fadeWindow(t, 0.06, 0.24, 0.773, 0.984),
		fadeWindow(t, 0.068, 0.242, 0.776, 0.99),
	] as const;

	const lean = Math.sin(TAU * t) * Math.cos(TAU * t) * 1.8;
	const morph: readonly CubicSegment[] = LETTER_SEGMENTS.map((seg, i) => {
		const target = ribbon[i]!;
		const morphPoint = (point: Point2D, j: number): Point2D => {
			const s = gate[i + (j > 1 ? 1 : 0)]!;
			const [x, y] = point;
			return blend(
				[x + (lean * (32 - y)) / 24, y + 0.85 * Math.sin(TAU * (2 * t - (x - 12) / 165))],
				target[j]!,
				s,
			);
		};
		return [
			morphPoint(seg[0], 0),
			morphPoint(seg[1], 1),
			morphPoint(seg[2], 2),
			morphPoint(seg[3], 3),
		];
	});

	const start = morph[5]![3];
	const end = morph[0]![0];
	const soft = fadeWindow(t, 0.07, 0.187, 0.794, 0.925);
	const center = blend(
		[51.5, 47.6 + 0.85 * Math.sin(TAU * (2 * t - 0.24))],
		start,
		fadeWindow(t, 0.103, 0.222, 0.781, 0.893),
	);
	const gem: readonly CubicSegment[] = FACET_SEGMENTS.map((seg, i) => {
		const rounded = ROUNDED_GEM_SEGMENTS[i]!;
		const gemPoint = (j: 0 | 1 | 2 | 3): Point2D => {
			const p2 = blend(seg[j], rounded[j], soft);
			return [center[0] + p2[0], center[1] + p2[1]];
		};
		return [gemPoint(0), gemPoint(1), gemPoint(2), gemPoint(3)];
	});

	const visible = fadeWindow(t, 0.138, 0.182, 0.824, 0.871);
	const rest = 1 - fadeWindow(t, 0.179, 0.211, 0.794, 0.83);
	const gemOpacity = 1 - fadeWindow(t, 0.187, 0.236, 0.746, 0.813);

	const basePaths: readonly [WorkingLogoPathFrame, WorkingLogoPathFrame, WorkingLogoPathFrame] = [
		{ d: pathOf(morph.slice(0, 2)), o: fmt(rest) },
		{ d: pathOf(morph.slice(2)), o: fmt(rest) },
		{ d: `${pathOf(gem)}Z`, o: fmt(gemOpacity) },
	];

	if (visible <= 0) {
		return [
			...basePaths,
			{ d: "", o: 0 },
			{ d: "", o: 0 },
			{ d: "", o: 0 },
			{ d: "", o: 0 },
			{ d: "", o: 0 },
			{ d: "", o: 0 },
		];
	}

	// Two caps follow the actual endpoint tangents. The gap closes at almost zero speed.
	const outgoing = blend(start, morph[5]![2], -1);
	const incoming = blend(end, morph[0]![1], -1);
	const seam: CubicSegment = [start, handlePoint(start, outgoing), handlePoint(end, incoming), end];

	const g = fadeWindow(t, 0.188, 0.382, 0.624, 0.85);
	const travel = glide(t);
	const span = fadeWindow(t, 0.222, 0.352, 0.591, 0.702);

	const one = sampleCurve(morph.slice(0, 2));
	const two = sampleCurve(morph.slice(2));
	const three = sampleCurve([seam]);
	const total = one.length + two.length + three.length;
	const b1 = one.length / total;
	const b2 = (one.length + two.length) / total;
	const onLoop = (s: number): Point2D => {
		const k = s - Math.floor(s);
		if (k <= b1) return one.at(k / b1);
		if (k < b2) return two.at((k - b1) / (b2 - b1));
		return three.at((k - b2) / (1 - b2));
	};

	const q = (0.036 + 0.003 * Math.sin(TAU * travel)) * span;
	const center1 = b1 + travel;
	const begin1 = glide(t - 0.07);
	const end1 = center1 - q;
	const begin2 = center1 + q;
	const end2 = b2 + travel - q;

	const buildBand = (which: 0 | 1, from: number, to: number): readonly [string, string] => {
		const centers: Point2D[] = [];
		const normals: Point2D[] = [];
		const radii: number[] = [];
		const roll: number[] = [];

		for (let j = 0; j <= BAND_SAMPLES; j++) {
			const s = j / BAND_SAMPLES;
			const where = lerp(from, to, s);
			let pos: Point2D;
			if (travel === 0 || travel === 1) {
				if (which) pos = two.at(s);
				else if (begin1 === travel) pos = one.at(s);
				else pos = onLoop(where);
			} else {
				pos = onLoop(where);
			}
			centers.push(pos);
			const spin = TAU * (s * 0.6 - travel * 1.1 + which * 0.44 - 0.1);
			const angle = 1.08 * Math.sin(spin) * g;
			const side = Math.sin(angle);
			radii.push(4.275 + g * (1.05 - 2.56 * side * side + 0.32 * Math.cos(s * TAU)));
			roll.push(side);
		}

		for (let j = 0; j <= BAND_SAMPLES; j++) {
			const prev = centers[Math.max(j - 1, 0)]!;
			const next = centers[Math.min(BAND_SAMPLES, j + 1)]!;
			const dx = next[0] - prev[0];
			const dy = next[1] - prev[1];
			const n = Math.hypot(dx, dy) || 1;
			normals.push([-dy / n, dx / n]);
		}

		const buildStrip = (face: boolean): string => {
			const high: Point2D[] = [];
			const low: Point2D[] = [];
			const halfWidths: number[] = [];
			const axis: Point2D[] = [];

			for (let i = 0; i <= BAND_SAMPLES; i++) {
				const twist = roll[i]!;
				const wide = radii[i]!;
				const offset = face ? wide * (0.33 * twist) : 0;
				const size = face ? wide * (0.88 - 0.32 * Math.sqrt(twist * twist + 0.003)) : wide;
				const mid = movePoint(centers[i]!, normals[i]!, offset);
				high.push(movePoint(mid, normals[i]!, size));
				low.push(movePoint(mid, normals[i]!, -size));
				halfWidths.push(size);
				axis.push(mid);
			}

			const traceSide = (arr: readonly Point2D[]): string => {
				let result = "";
				for (let i = 1; i < BAND_SAMPLES; i++) {
					result += `Q${pt(arr[i]!)} ${pt(blend(arr[i]!, arr[i + 1]!, 0.5))}`;
				}
				return `${result}L${pt(arr[BAND_SAMPLES]!)}`;
			};

			const buildCap = (j: number, dir: 1 | -1, fromPt: Point2D, toPt: Point2D): string => {
				const n = normals[j]!;
				const u: Point2D = [n[1] * dir, -n[0] * dir];
				const radius = halfWidths[j]!;
				const mid = movePoint(axis[j]!, u, radius);
				const k = 0.55228 * radius;
				return (
					cubic([fromPt, movePoint(fromPt, u, k), movePoint(mid, n, k * dir), mid]) +
					cubic([mid, movePoint(mid, n, -k * dir), movePoint(toPt, u, k), toPt])
				);
			};

			return (
				`M${pt(high[0]!)}` +
				traceSide(high) +
				buildCap(BAND_SAMPLES, 1, high[BAND_SAMPLES]!, low[BAND_SAMPLES]!) +
				traceSide(low.slice().reverse()) +
				buildCap(0, -1, low[0]!, high[0]!) +
				"Z"
			);
		};

		return [buildStrip(false), buildStrip(true)];
	};

	const first = buildBand(0, begin1, end1);
	const second = buildBand(1, begin2, end2);
	const phase = ((b2 + 1) * 0.5 - center1 + 3) % 1;
	const lift = Math.max(0, Math.min(1, 0.5 - Math.sin(TAU * phase) * 5));
	const front = lift * lift * (3 - 2 * lift);
	const facing = 0.87 * fadeWindow(t, 0.155, 0.295, 0.698, 0.86);

	return [
		...basePaths,
		{ d: first[0], o: fmt(visible) },
		{ d: first[1], o: fmt(visible * facing) },
		{ d: second[0], o: fmt(visible) },
		{ d: second[1], o: fmt(visible * facing) },
		{ d: first[0], o: fmt(front * visible) },
		{ d: first[1], o: fmt(front * visible * facing) },
	];
}

const INITIAL_FRAME = computeSatinPose(0);

// A long task can display several marks at once. Their ribbon geometry is
// identical, so compute it once per display frame for all visible instances.
type PaintLogo = (frame: readonly WorkingLogoPathFrame[]) => void;
const visibleLogos = new Set<PaintLogo>();
let logoFrame: number | null = null;
let logoTime = 0;
let lastLogoTick = 0;

function tickLogos(now: number) {
	logoFrame = null;
	if (document.hidden || !visibleLogos.size) return;
	logoTime = (logoTime + Math.max(0, now - lastLogoTick)) % CYCLE_DURATION_MS;
	lastLogoTick = now;
	const pose = computeSatinPose(logoTime / CYCLE_DURATION_MS);
	for (const paint of visibleLogos) paint(pose);
	logoFrame = requestAnimationFrame(tickLogos);
}

function syncLogoPlayback() {
	if (document.hidden || !visibleLogos.size) {
		if (logoFrame !== null) cancelAnimationFrame(logoFrame);
		logoFrame = null;
	} else if (logoFrame === null) {
		lastLogoTick = performance.now();
		logoFrame = requestAnimationFrame(tickLogos);
	}
}

function observeLogo(svg: SVGSVGElement, paint: PaintLogo) {
	let disposed = false;
	const setVisible = (visible: boolean) => {
		if (visible) {
			if (!visibleLogos.size) document.addEventListener("visibilitychange", syncLogoPlayback);
			visibleLogos.add(paint);
		} else if (visibleLogos.delete(paint) && !visibleLogos.size) {
			document.removeEventListener("visibilitychange", syncLogoPlayback);
		}
		syncLogoPlayback();
	};
	const observer = typeof IntersectionObserver === "function"
		? new IntersectionObserver((entries) => {
			// A queued observation may still arrive after disconnect.
			if (!disposed && entries.length) setVisible(entries[entries.length - 1].isIntersecting);
		})
		: null;
	if (observer) observer.observe(svg);
	else setVisible(true);
	return () => {
		disposed = true;
		observer?.disconnect();
		setVisible(false);
	};
}

/**
 * Animated satin ribbon `/A <-> ∞` working mark, updating 9 SVG `<path>`
 * elements directly inside one rAF loop without React re-renders.
 */
export const WorkingLogo = memo(function WorkingLogo({ className = "" }: { className?: string }) {
	const reduceMotion = useReducedMotionConfig();
	const rawId = useId();
	const gradientPrefix = `inno-satin-${rawId.replace(/:/g, "")}`;
	const oceanId = `${gradientPrefix}-ocean`;
	const topAId = `${gradientPrefix}-topA`;
	const topBId = `${gradientPrefix}-topB`;
	const svgRef = useRef<SVGSVGElement | null>(null);

	useEffect(() => {
		const svg = svgRef.current;
		if (!svg) return;
		const pathNodes = Array.from(svg.querySelectorAll("path"));
		if (pathNodes.length !== INITIAL_FRAME.length) return;

		let previous: readonly WorkingLogoPathFrame[] | undefined;
		const applyFrame: PaintLogo = (frame) => {
			for (let i = 0; i < pathNodes.length; i++) {
				const node = pathNodes[i]!;
				const next = frame[i]!;
				const last = previous?.[i];
				if (next.o > 0 && next.d && (!last?.o || last.d !== next.d)) {
					node.setAttribute("d", next.d);
				}
				if (last?.o !== next.o) node.setAttribute("opacity", String(next.o));
			}
			previous = frame;
		};

		applyFrame(INITIAL_FRAME);
		if (reduceMotion || typeof requestAnimationFrame !== "function") return;
		return observeLogo(svg, applyFrame);
	}, [reduceMotion]);

	return (
		<svg
			ref={svgRef}
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 84 64"
			aria-hidden="true"
			className={cn(
				"inno-trace-working-logo block flex-none w-[21px] h-4 [contain:layout_style_paint] [transform:translateZ(0)]",
				className,
			)}
		>
			<defs>
				<linearGradient id={oceanId} x1="8" y1="15" x2="75" y2="46" gradientUnits="userSpaceOnUse">
					<stop stopColor="#489af9" />
					<stop offset="0.49" stopColor="#466ffc" />
					<stop offset="1" stopColor="#7465ec" />
				</linearGradient>
				<linearGradient id={topAId} x1="22" y1="12" x2="54" y2="52" gradientUnits="userSpaceOnUse">
					<stop stopColor="#7bdbff" />
					<stop offset="0.34" stopColor="#42aeff" />
					<stop offset="0.73" stopColor="#437afa" />
					<stop offset="1" stopColor="#6876ff" />
				</linearGradient>
				<linearGradient id={topBId} x1="13" y1="51" x2="64" y2="13" gradientUnits="userSpaceOnUse">
					<stop stopColor="#559fff" />
					<stop offset="0.49" stopColor="#6367f8" />
					<stop offset="0.8" stopColor="#816bff" />
					<stop offset="1" stopColor="#af96ff" />
				</linearGradient>
			</defs>
			<path
				d={INITIAL_FRAME[0]!.d}
				opacity={INITIAL_FRAME[0]!.o}
				fill="none"
				stroke={`url(#${oceanId})`}
				strokeWidth={STROKE_WIDTH}
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path
				d={INITIAL_FRAME[1]!.d}
				opacity={INITIAL_FRAME[1]!.o}
				fill="none"
				stroke={`url(#${oceanId})`}
				strokeWidth={STROKE_WIDTH}
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path d={INITIAL_FRAME[2]!.d} opacity={INITIAL_FRAME[2]!.o} fill={`url(#${oceanId})`} />
			<path d={INITIAL_FRAME[3]!.d} opacity={INITIAL_FRAME[3]!.o} fill={`url(#${oceanId})`} />
			<path d={INITIAL_FRAME[4]!.d} opacity={INITIAL_FRAME[4]!.o} fill={`url(#${topAId})`} />
			<path d={INITIAL_FRAME[5]!.d} opacity={INITIAL_FRAME[5]!.o} fill={`url(#${oceanId})`} />
			<path d={INITIAL_FRAME[6]!.d} opacity={INITIAL_FRAME[6]!.o} fill={`url(#${topBId})`} />
			<path d={INITIAL_FRAME[7]!.d} opacity={INITIAL_FRAME[7]!.o} fill={`url(#${oceanId})`} />
			<path d={INITIAL_FRAME[8]!.d} opacity={INITIAL_FRAME[8]!.o} fill={`url(#${topAId})`} />
		</svg>
	);
});

/** Transparent blue-violet gradient `/A` + sparkle mark matching the welcome hero logo. */
export const BrandMark = memo(function BrandMark({
	className = "h-[18px] w-[21px]",
}: {
	className?: string;
}) {
	const rawId = useId();
	const gradId = `inno-brand-mark-${rawId.replace(/:/g, "")}`;

	return (
		<svg
			aria-hidden="true"
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 52 44"
			className={cn("inno-brand-mark block shrink-0 overflow-visible", className)}
		>
			<defs>
				<linearGradient id={gradId} x1="1" y1="7" x2="45" y2="38" gradientUnits="userSpaceOnUse">
					<stop stopColor="#28a5fc" />
					<stop offset=".52" stopColor="#397bff" />
					<stop offset="1" stopColor="#6159f4" />
				</linearGradient>
			</defs>
			<path
				d="M4.5 36.6 17.8 8.3M17 36.6 28.95 11.15Q30.65 7.55 32.35 11.15L44.3 36.6"
				fill="none"
				stroke={`url(#${gradId})`}
				strokeWidth="5.1"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			<path fill="#5680ff" d="M29.18 27.9Q30.65 25.15 32.12 27.9L36.08 35.8Q37.15 38.05 34.58 38.05H26.72Q24.15 38.05 25.22 35.8Z" />
			<path fill="#6b6bfa" d="M43.6 1.5Q44 .25 44.4 1.5Q45.45 6.3 50.35 7.55Q51.55 7.99 50.35 8.4Q45.45 9.65 44.4 14.45Q44 15.7 43.6 14.45Q42.4 9.65 37.65 8.4Q36.45 8 37.65 7.55Q42.4 6.3 43.6 1.5Z" />
		</svg>
	);
});

/** Static brand logo matching the canonical solid-triangle mark in build/icon.svg. */
export const BrandLogo = memo(function BrandLogo({
	className,
	svgClassName,
	"data-testid": testId = "app-logo",
}: {
	className?: string;
	svgClassName?: string;
	"data-testid"?: string;
}) {
	const rawId = useId();
	const gradientPrefix = `inno-brand-${rawId.replace(/:/g, "")}`;
	const iGradId = `${gradientPrefix}-i`;
	const aGradId = `${gradientPrefix}-a`;
	const bridgeGradId = `${gradientPrefix}-bridge`;
	const sparkGradId = `${gradientPrefix}-spark`;

	return (
		<span
			className={cn(
				"inno-brand-logo inno-windows-titlebar-logo inline-flex h-5 w-5 flex-none select-none items-center justify-center overflow-hidden rounded-[5px] [background:linear-gradient(155deg,#1b1f2e_0%,#10121c_56%,#090a10_100%)] ring-1 ring-inset ring-white/10 shadow-[0_1px_3px_rgb(15_23_42/18%)]",
				className,
			)}
			data-testid={testId}
			aria-hidden="true"
		>
			<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className={cn("inno-windows-titlebar-logo-svg block h-[72%] w-[72%]", svgClassName)}>
				<defs>
					<linearGradient id={iGradId} x1="13" y1="47" x2="27" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#C7D7FF" />
						<stop offset="100%" stopColor="#FFFFFF" />
					</linearGradient>
					<linearGradient id={aGradId} x1="24" y1="47" x2="51" y2="19" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#6B93FF" />
						<stop offset="52%" stopColor="#7B6CFF" />
						<stop offset="100%" stopColor="#C4B5FD" />
					</linearGradient>
					<linearGradient id={bridgeGradId} x1="31" y1="48" x2="44" y2="38" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#85A6FF" />
						<stop offset="100%" stopColor="#B8A9FF" />
					</linearGradient>
					<linearGradient id={sparkGradId} x1="45" y1="10" x2="56" y2="21" gradientUnits="userSpaceOnUse">
						<stop offset="0%" stopColor="#FFFFFF" />
						<stop offset="100%" stopColor="#BFD3FF" />
					</linearGradient>
				</defs>
				<path d="M13.1 46.9Q20.2 33.4 27.0 19.1" stroke={`url(#${iGradId})`} strokeWidth="4.2" strokeLinecap="round" />
				<path d="M24.0 46.9Q31.2 33.4 37.9 19.1Q45.4 32.6 50.9 46.9" stroke={`url(#${aGradId})`} strokeWidth="4.2" strokeLinecap="round" strokeLinejoin="round" />
				<path d="M37.7 38.6L43.4 47.0Q44.0 47.9 42.9 47.9L32.5 47.9Q31.4 47.9 32.0 47.0Z" fill={`url(#${bridgeGradId})`} />
				<path d="M50.5 10.2L52.0 14.2L56.0 15.7L52.0 17.2L50.5 21.2L49.0 17.2L45.0 15.7L49.0 14.2L50.5 10.2Z" fill={`url(#${sparkGradId})`} />
			</svg>
		</span>
	);
});
