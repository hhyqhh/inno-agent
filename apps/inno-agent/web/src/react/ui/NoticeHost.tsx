import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, BellRing, Check, Info, X, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, IconButton } from "./Button.js";

export type NoticeTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type NoticeKind = "toast" | "banner";

export interface NoticeAction {
	label: string;
	variant?: "primary" | "secondary" | "ghost" | "danger";
	disabled?: boolean;
	/** Automatically dismiss the notice when clicked (default: true for toasts, false for banners). */
	dismissOnClick?: boolean;
	onClick?: (uid: number) => void;
}

export interface NoticeOptions {
	/** Stable deduplication key. Pushing the same id bumps & increments the existing notice. */
	id?: string;
	kind?: NoticeKind;
	tone?: NoticeTone;
	title: string;
	description?: string;
	meta?: string;
	/** Auto-dismiss duration in ms. Pass 0 or Infinity for persistent notices. */
	duration?: number;
	/** Optional server-synchronized deadline timestamp (epoch ms) for countdown banners. */
	deadlineMs?: number;
	/** Pause countdown on mouse hover (default: true for toasts, false when deadlineMs is set). */
	pauseOnHover?: boolean;
	/** Show close button (default: true for toasts, false for banners). */
	dismissible?: boolean;
	action?: NoticeAction;
	secondaryAction?: NoticeAction;
	onExpire?: (uid: number) => void;
}

interface NoticeItem {
	uid: number;
	dedupeId: string | null;
	kind: NoticeKind;
	tone: NoticeTone;
	title: string;
	description: string;
	meta: string;
	duration: number;
	remaining: number;
	deadlineMs?: number;
	pauseOnHover: boolean;
	dismissible: boolean;
	paused: boolean;
	count: number;
	action?: NoticeAction;
	secondaryAction?: NoticeAction;
	onExpire?: (uid: number) => void;
	leaving: boolean;
	entering: boolean;
	bumpSeq: number;
	morphSeq: number;
}

const MAX_VISIBLE = 3;
const EXIT_DURATION_MS = 430;
const TICK_MS = 100;

let nextUid = 0;
let items: NoticeItem[] = [];
let expandOverflow = false;
const listeners = new Set<() => void>();
let tickTimer: number | null = null;

function emit() {
	for (const listener of listeners) listener();
}

function defaultDuration(tone: NoticeTone, kind: NoticeKind): number {
	if (kind === "banner") return 0;
	switch (tone) {
		case "danger":
			return 5500;
		case "success":
			return 3500;
		case "warning":
			return 2800;
		default:
			return 2600;
	}
}

function findItem(idOrUid: string | number): NoticeItem | undefined {
	if (typeof idOrUid === "number") return items.find((item) => item.uid === idOrUid);
	return items.find((item) => item.dedupeId === idOrUid && !item.leaving);
}

function insertOrdered(item: NoticeItem) {
	if (item.kind === "banner") {
		items = [item, ...items];
		return;
	}
	const firstToastIdx = items.findIndex((candidate) => candidate.kind !== "banner");
	if (firstToastIdx === -1) items = [...items, item];
	else items = [...items.slice(0, firstToastIdx), item, ...items.slice(firstToastIdx)];
}

function startTicker() {
	if (tickTimer !== null || typeof window === "undefined") return;
	tickTimer = window.setInterval(() => {
		if (items.length === 0) {
			stopTicker();
			return;
		}
		const now = Date.now();
		let mutated = false;
		const expired: NoticeItem[] = [];
		for (const item of items) {
			if (item.leaving || item.paused) continue;
			if (item.deadlineMs !== undefined) {
				const nextRemaining = Math.max(0, item.deadlineMs - now);
				if (nextRemaining !== item.remaining) {
					item.remaining = nextRemaining;
					mutated = true;
				}
				if (item.remaining <= 0 && item.onExpire) expired.push(item);
				continue;
			}
			if (item.duration > 0 && Number.isFinite(item.duration)) {
				item.remaining = Math.max(0, item.remaining - TICK_MS);
				mutated = true;
				if (item.remaining <= 0) expired.push(item);
			}
		}
		if (expired.length > 0) {
			for (const item of expired) {
				if (item.onExpire) {
					const cb = item.onExpire;
					item.onExpire = undefined;
					cb(item.uid);
				} else {
					dismissNotice(item.uid);
				}
			}
		}
		if (mutated) emit();
	}, TICK_MS);
}

function stopTicker() {
	if (tickTimer !== null && typeof window !== "undefined") {
		window.clearInterval(tickTimer);
		tickTimer = null;
	}
}

/** Push a new floating notice or bump/increment an existing one with the same `id`. */
export function pushNotice(options: NoticeOptions): number {
	const dedupeId = options.id ?? null;
	if (dedupeId) {
		const existing = items.find((item) => item.dedupeId === dedupeId && !item.leaving);
		if (existing) {
			const tone = options.tone ?? existing.tone;
			const kind = options.kind ?? existing.kind;
			const duration = options.duration ?? defaultDuration(tone, kind);
			existing.tone = tone;
			existing.title = options.title;
			existing.description = options.description ?? existing.description;
			existing.meta = options.meta ?? existing.meta;
			existing.action = options.action ?? existing.action;
			existing.secondaryAction = options.secondaryAction ?? existing.secondaryAction;
			existing.duration = duration;
			existing.remaining = options.deadlineMs !== undefined ? Math.max(0, options.deadlineMs - Date.now()) : duration;
			existing.deadlineMs = options.deadlineMs;
			existing.count += 1;
			existing.bumpSeq += 1;
			startTicker();
			emit();
			return existing.uid;
		}
	}

	const kind = options.kind ?? "toast";
	const tone = options.tone ?? "neutral";
	const duration = options.duration ?? defaultDuration(tone, kind);
	const remaining = options.deadlineMs !== undefined ? Math.max(0, options.deadlineMs - Date.now()) : duration;
	const item: NoticeItem = {
		uid: ++nextUid,
		dedupeId,
		kind,
		tone,
		title: options.title,
		description: options.description ?? "",
		meta: options.meta ?? "",
		duration: options.deadlineMs !== undefined ? Math.max(duration, remaining) : duration,
		remaining,
		deadlineMs: options.deadlineMs,
		pauseOnHover: options.pauseOnHover ?? (options.deadlineMs === undefined && kind === "toast"),
		dismissible: options.dismissible ?? (kind === "toast"),
		paused: false,
		count: 1,
		action: options.action,
		secondaryAction: options.secondaryAction,
		onExpire: options.onExpire,
		leaving: false,
		entering: true,
		bumpSeq: 0,
		morphSeq: 0,
	};
	insertOrdered(item);
	startTicker();
	emit();
	return item.uid;
}

/** Idempotently create or update a keyed notice without incrementing its duplicate counter. */
export function upsertNotice(id: string, options: Omit<NoticeOptions, "id">): number {
	const existing = items.find((item) => item.dedupeId === id && !item.leaving);
	if (!existing) return pushNotice({ ...options, id });
	const kind = options.kind ?? existing.kind;
	const tone = options.tone ?? existing.tone;
	existing.kind = kind;
	existing.tone = tone;
	existing.title = options.title;
	existing.description = options.description ?? "";
	existing.meta = options.meta ?? "";
	existing.action = options.action;
	existing.secondaryAction = options.secondaryAction;
	existing.deadlineMs = options.deadlineMs;
	if (options.deadlineMs !== undefined) {
		existing.remaining = Math.max(0, options.deadlineMs - Date.now());
		if (options.duration !== undefined) existing.duration = options.duration;
	}
	existing.onExpire = options.onExpire;
	startTicker();
	emit();
	return existing.uid;
}

/**
 * Plan A in-place morph: convert an existing banner/notice smoothly into a
 * compact receipt toast without removing and re-inserting DOM nodes.
 */
export function morphNotice(idOrUid: string | number, next: Partial<NoticeOptions> & { title: string }): void {
	const existing = findItem(idOrUid);
	if (!existing) {
		pushNotice(next);
		return;
	}
	const tone = next.tone ?? "neutral";
	const kind = next.kind ?? "toast";
	const duration = next.duration ?? 2200;
	existing.dedupeId = next.id ?? null;
	existing.kind = kind;
	existing.tone = tone;
	existing.title = next.title;
	existing.description = next.description ?? "";
	existing.meta = next.meta ?? "";
	existing.action = next.action;
	existing.secondaryAction = next.secondaryAction;
	existing.deadlineMs = next.deadlineMs;
	existing.duration = duration;
	existing.remaining = duration;
	existing.pauseOnHover = next.pauseOnHover ?? (kind === "toast");
	existing.dismissible = next.dismissible ?? (kind === "toast");
	existing.paused = false;
	existing.onExpire = next.onExpire;
	existing.morphSeq += 1;
	startTicker();
	emit();
}

/** Dismiss a notice with the two-stage non-clipping fade + height collapse animation. */
export function dismissNotice(idOrUid: string | number): void {
	const existing = findItem(idOrUid);
	if (!existing || existing.leaving) return;
	existing.leaving = true;
	emit();
	const uid = existing.uid;
	if (typeof window === "undefined") {
		items = items.filter((item) => item.uid !== uid);
		emit();
		return;
	}
	window.setTimeout(() => {
		items = items.filter((item) => item.uid !== uid);
		if (items.length <= MAX_VISIBLE) expandOverflow = false;
		if (items.length === 0) stopTicker();
		emit();
	}, EXIT_DURATION_MS);
}

/** Clear all notices immediately (primarily for tests/reset). */
export function clearNotices(): void {
	items = [];
	expandOverflow = false;
	stopTicker();
	emit();
}

function NoticeToneIcon({ tone, kind }: { tone: NoticeTone; kind: NoticeKind }) {
	if (tone === "accent") {
		return <BellRing size={16} className={kind === "banner" ? "inno-notice-bell-ring" : undefined} aria-hidden="true" />;
	}
	if (tone === "success") return <Check size={15} strokeWidth={2.2} aria-hidden="true" />;
	if (tone === "warning") return <AlertTriangle size={15} aria-hidden="true" />;
	if (tone === "danger") return <XCircle size={15} aria-hidden="true" />;
	return <Info size={15} aria-hidden="true" />;
}

function NoticeCard({ item }: { item: NoticeItem }) {
	const { t } = useTranslation();
	const cardRef = useRef<HTMLDivElement | null>(null);
	const prevHeightRef = useRef<number | null>(null);
	const lastMorphRef = useRef(item.morphSeq);
	const [entering, setEntering] = useState(item.entering);
	const [bumped, setBumped] = useState(false);

	useEffect(() => {
		if (item.bumpSeq === 0) return;
		setBumped(false);
		const raf = window.requestAnimationFrame(() => setBumped(true));
		const timer = window.setTimeout(() => setBumped(false), 300);
		return () => {
			window.cancelAnimationFrame(raf);
			window.clearTimeout(timer);
		};
	}, [item.bumpSeq]);

	// Smoothly animate height when morphing from a 2-line banner to a 1-line receipt.
	useLayoutEffect(() => {
		const el = cardRef.current;
		if (!el) return;
		if (item.morphSeq !== lastMorphRef.current && prevHeightRef.current !== null) {
			lastMorphRef.current = item.morphSeq;
			const fromH = prevHeightRef.current;
			el.style.height = "auto";
			const toH = el.offsetHeight;
			if (fromH !== toH) {
				el.style.height = `${fromH}px`;
				void el.offsetHeight;
				el.style.transition = "height 0.24s cubic-bezier(0.22, 1, 0.36, 1)";
				el.style.height = `${toH}px`;
				const timer = window.setTimeout(() => {
					el.style.height = "";
					el.style.transition = "";
				}, 260);
				prevHeightRef.current = toH;
				return () => window.clearTimeout(timer);
			}
		}
		prevHeightRef.current = el.offsetHeight;
	}, [item.morphSeq, item.kind]);

	const ratio = item.duration > 0 && Number.isFinite(item.duration)
		? Math.max(0, Math.min(1, item.remaining / item.duration))
		: 0;
	const showProgress = item.duration > 0 && Number.isFinite(item.duration);

	return (
		<div className={`inno-notice-slot ${item.leaving ? "is-collapsing" : ""}`} data-notice-uid={item.uid}>
			<div className="inno-notice-slot-inner">
				<div
					ref={cardRef}
					role={item.tone === "danger" ? "alert" : "status"}
					data-tone={item.tone}
					className={[
						"inno-notice",
						item.kind === "banner" ? "is-banner" : "",
						entering ? "is-entering" : "",
						bumped ? "is-bumped" : "",
						item.paused ? "is-paused" : "",
					].filter(Boolean).join(" ")}
					onAnimationEnd={() => {
						if (entering) {
							item.entering = false;
							setEntering(false);
						}
					}}
					onMouseEnter={() => {
						if (!item.pauseOnHover || item.leaving) return;
						item.paused = true;
						emit();
					}}
					onMouseLeave={() => {
						if (!item.pauseOnHover || item.leaving) return;
						item.paused = false;
						emit();
					}}
				>
					<div className="inno-notice-icon">
						<NoticeToneIcon tone={item.tone} kind={item.kind} />
					</div>

					<div className="inno-notice-content">
						<div className="inno-notice-title-row">
							<span className="inno-notice-title" title={item.title}>{item.title}</span>
							{item.count > 1 ? <span className="inno-notice-count">×{item.count}</span> : null}
							{item.kind === "toast" && item.pauseOnHover ? (
								<span className="inno-notice-paused-tag">{t("notice.paused", "已暂停")}</span>
							) : null}
						</div>

						{item.kind === "banner" && item.description ? (
							<div className="inno-notice-desc">{item.description}</div>
						) : null}

						{item.kind === "banner" ? (
							<div className="inno-notice-footer">
								<span className="inno-notice-meta">{item.meta}</span>
								<div className="inno-notice-actions">
									{item.secondaryAction ? (
										<Button
											size="xs"
											variant={item.secondaryAction.variant ?? "ghost"}
											disabled={item.secondaryAction.disabled}
											onClick={() => {
												if (item.secondaryAction?.dismissOnClick) dismissNotice(item.uid);
												item.secondaryAction?.onClick?.(item.uid);
											}}
										>
											{item.secondaryAction.label}
										</Button>
									) : null}
									{item.action ? (
										<Button
											size="xs"
											variant={item.action.variant ?? "primary"}
											disabled={item.action.disabled}
											onClick={() => {
												if (item.action?.dismissOnClick) dismissNotice(item.uid);
												item.action?.onClick?.(item.uid);
											}}
										>
											{item.action.label}
										</Button>
									) : null}
								</div>
							</div>
						) : null}
					</div>

					{item.kind === "toast" ? (
						<div className="inno-notice-actions">
							{item.action ? (
								<Button
									size="compact"
									variant={item.action.variant ?? "secondary"}
									disabled={item.action.disabled}
									onClick={() => {
										if (item.action?.dismissOnClick !== false) dismissNotice(item.uid);
										item.action?.onClick?.(item.uid);
									}}
								>
									{item.action.label}
								</Button>
							) : null}
							{item.dismissible ? (
								<IconButton
									size="compact"
									aria-label={t("common.close", "关闭")}
									onClick={() => dismissNotice(item.uid)}
								>
									<X size={13} />
								</IconButton>
							) : null}
						</div>
					) : null}

					{showProgress ? (
						<div className="inno-notice-progress" aria-hidden="true">
							<div
								className="inno-notice-progress-bar"
								style={{ transform: `scaleX(${ratio})` }}
							/>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}

/** Global top-center host for all floating banners and compact toasts. */
export function NoticeHost() {
	const { t } = useTranslation();
	const [, setVersion] = useState(0);
	const [anchorStyle, setAnchorStyle] = useState<{ left: number; top: number; maxWidth: number } | null>(null);
	const hasItems = items.length > 0;

	useEffect(() => {
		const listener = () => setVersion((v) => v + 1);
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}, []);

	// Anchor below the top chrome bar and centered over the active chat pane when
	// visible; automatically fall back to top-center on full-workspace / feature pages.
	useEffect(() => {
		if (!hasItems || typeof document === "undefined" || typeof window === "undefined") {
			setAnchorStyle(null);
			return;
		}
		const measure = () => {
			const chatEl = document.querySelector<HTMLElement>(".inno-desktop-chat-content, .inno-chat-shell");
			if (!chatEl) {
				setAnchorStyle(null);
				return;
			}
			const rect = chatEl.getBoundingClientRect();
			const style = window.getComputedStyle(chatEl);
			if (rect.width < 320 || rect.height < 120 || style.visibility === "hidden" || style.display === "none") {
				setAnchorStyle(null);
				return;
			}
			setAnchorStyle({
				left: Math.round(rect.left + rect.width / 2),
				top: Math.max(8, Math.round(rect.top + 6)),
				maxWidth: Math.min(560, Math.max(280, Math.round(rect.width - 24))),
			});
		};
		measure();
		const chatEl = document.querySelector<HTMLElement>(".inno-desktop-chat-content, .inno-chat-shell");
		const observer = typeof ResizeObserver !== "undefined" && chatEl ? new ResizeObserver(measure) : null;
		if (observer && chatEl) observer.observe(chatEl);
		window.addEventListener("resize", measure);
		return () => {
			observer?.disconnect();
			window.removeEventListener("resize", measure);
		};
	}, [hasItems]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const target = items.find((item) => item.dismissible && !item.leaving);
			if (!target) return;
			dismissNotice(target.uid);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	if (!hasItems || typeof document === "undefined") return null;

	const visible = expandOverflow ? items : items.slice(0, MAX_VISIBLE);
	const hiddenCount = items.length - visible.length;

	return createPortal(
		<div
			className="inno-notice-host"
			aria-live="polite"
			style={anchorStyle ? { left: `${anchorStyle.left}px`, top: `${anchorStyle.top}px`, width: `${anchorStyle.maxWidth}px` } : undefined}
		>
			{visible.map((item) => (
				<NoticeCard key={item.uid} item={item} />
			))}
			{hiddenCount > 0 ? (
				<button
					type="button"
					className="inno-notice-overflow"
					onClick={() => {
						expandOverflow = true;
						emit();
					}}
				>
					{t("notice.moreCount", "还有 {{count}} 条通知 · 点击展开", { count: hiddenCount })}
				</button>
			) : null}
		</div>,
		document.body,
	);
}
