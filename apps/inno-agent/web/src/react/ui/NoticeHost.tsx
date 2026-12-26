import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, BellRing, Check, Info, X, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isLiveLayoutResizing } from "../hooks.js";
import { Button, IconButton } from "./Button.js";

export type NoticeTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type NoticeKind = "toast" | "banner";
/** Visual region where the floating notice should anchor at top-center. */
export type NoticeScope = "auto" | "chat" | "workspace" | "btw" | "window";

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
	/** Target panel/region to anchor this notice above. Defaults to `"auto"`. */
	scope?: NoticeScope;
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
	scope: NoticeScope;
	kind: NoticeKind;
	tone: NoticeTone;
	title: string;
	description: string;
	meta: string;
	duration: number;
	remaining: number;
	progressInitialRemaining: number;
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
const exitTimers = new Map<number, number>();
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
		const expired: NoticeItem[] = [];
		for (const item of items) {
			if (item.leaving || item.paused) continue;
			if (item.deadlineMs !== undefined) {
				item.remaining = Math.max(0, item.deadlineMs - now);
				if (item.remaining <= 0 && item.onExpire) expired.push(item);
				continue;
			}
			if (item.duration > 0 && Number.isFinite(item.duration)) {
				item.remaining = Math.max(0, item.remaining - TICK_MS);
				if (item.remaining <= 0) expired.push(item);
			}
		}
		// Progress bar animates purely on the CSS compositor thread; only notify
		// React when a notice actually expires instead of re-rendering every 100ms.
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
			existing.scope = options.scope ?? existing.scope;
			existing.title = options.title;
			existing.description = options.description ?? existing.description;
			existing.meta = options.meta ?? existing.meta;
			existing.action = options.action ?? existing.action;
			existing.secondaryAction = options.secondaryAction ?? existing.secondaryAction;
			existing.duration = duration;
			existing.remaining = options.deadlineMs !== undefined ? Math.max(0, options.deadlineMs - Date.now()) : duration;
			existing.progressInitialRemaining = existing.remaining;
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
		scope: options.scope ?? "auto",
		kind,
		tone,
		title: options.title,
		description: options.description ?? "",
		meta: options.meta ?? "",
		duration: options.deadlineMs !== undefined ? Math.max(duration, remaining) : duration,
		remaining,
		progressInitialRemaining: remaining,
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
	existing.scope = options.scope ?? existing.scope;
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
	// Also reclaim a matching notice that just started leaving so morphing never
	// falls back to pushing a duplicate toast below a collapsing banner.
	const existing = findItem(idOrUid)
		?? (typeof idOrUid === "string"
			? items.find((item) => item.dedupeId === idOrUid)
			: items.find((item) => item.uid === idOrUid));
	if (!existing) {
		pushNotice(next);
		return;
	}
	if (existing.leaving) {
		const pendingTimer = exitTimers.get(existing.uid);
		if (pendingTimer !== undefined && typeof window !== "undefined") {
			window.clearTimeout(pendingTimer);
		}
		exitTimers.delete(existing.uid);
		existing.leaving = false;
	}
	const tone = next.tone ?? "neutral";
	const kind = next.kind ?? "toast";
	const duration = next.duration ?? 2200;
	existing.dedupeId = next.id ?? null;
	existing.scope = next.scope ?? existing.scope;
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
	existing.progressInitialRemaining = duration;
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
	const timer = window.setTimeout(() => {
		exitTimers.delete(uid);
		items = items.filter((item) => item.uid !== uid);
		if (items.length <= MAX_VISIBLE) expandOverflow = false;
		if (items.length === 0) stopTicker();
		emit();
	}, EXIT_DURATION_MS);
	exitTimers.set(uid, timer);
}

/** Clear all notices immediately (primarily for tests/reset). */
export function clearNotices(): void {
	if (typeof window !== "undefined") {
		for (const timer of exitTimers.values()) window.clearTimeout(timer);
	}
	exitTimers.clear();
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
	const [entering, setEntering] = useState(item.entering);
	const [settledMorphSeq, setSettledMorphSeq] = useState(item.morphSeq);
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

	const showProgress = item.duration > 0 && Number.isFinite(item.duration);
	const progressElapsedMs = showProgress
		? Math.max(0, Math.min(item.duration, item.duration - item.progressInitialRemaining))
		: 0;
	// Use a compositor-only enter animation on morph instead of forcing layout
	// reflows and animating height, which caused frame drops on banner -> toast.
	const isMorphing = item.morphSeq > 0 && settledMorphSeq < item.morphSeq;

	useEffect(() => {
		if (!isMorphing) return;
		// Fallback cleanup in case animationend does not fire (e.g. prefers-reduced-motion).
		const timer = window.setTimeout(() => setSettledMorphSeq(item.morphSeq), 240);
		return () => window.clearTimeout(timer);
	}, [isMorphing, item.morphSeq]);

	return (
		<div className={`inno-notice-slot ${item.leaving ? "is-collapsing" : ""}`} data-notice-uid={item.uid}>
			<div className="inno-notice-slot-inner">
				<div
					key={item.morphSeq}
					role={item.tone === "danger" ? "alert" : "status"}
					data-tone={item.tone}
					className={[
						"inno-notice",
						item.kind === "banner" ? "is-banner" : "",
						entering && item.morphSeq === 0 ? "is-entering" : "",
						isMorphing ? "is-morphing" : "",
						bumped ? "is-bumped" : "",
						item.paused ? "is-paused" : "",
					].filter(Boolean).join(" ")}
					onAnimationEnd={(event) => {
						if (event.target !== event.currentTarget) return;
						if (entering) {
							item.entering = false;
							setEntering(false);
						}
						if (isMorphing) {
							setSettledMorphSeq(item.morphSeq);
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
											shape="pill"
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
											shape="pill"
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
									shape="pill"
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
								key={`${item.morphSeq}-${item.bumpSeq}`}
								className="inno-notice-progress-bar"
								style={{
									animationDuration: `${item.duration}ms`,
									animationDelay: progressElapsedMs > 0 ? `-${progressElapsedMs}ms` : undefined,
								}}
							/>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}

interface AnchorBox {
	left: number;
	top: number;
	maxWidth: number;
}

const ANCHOR_WATCH_SELECTOR = [
	".inno-settings-dialog",
	"#workspace-preview",
	".inno-desktop-chat-content",
	".inno-chat-shell",
	".inno-desktop-notebook-content",
	".inno-btw-window",
	".inno-feature-page-panel",
].join(", ");

function isVisibleRegion(el: HTMLElement | null): el is HTMLElement {
	if (!el || !el.isConnected) return false;
	if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert") || el.hidden) return false;
	const style = window.getComputedStyle(el);
	if (style.display === "none" || style.visibility === "hidden") return false;
	const rect = el.getBoundingClientRect();
	return rect.width >= 240 && rect.height >= 120;
}

function resolveScopeAnchorElement(scope: NoticeScope): HTMLElement | null {
	if (typeof document === "undefined") return null;
	const findSettingsDialog = () => {
		const el = document.querySelector<HTMLElement>(".inno-settings-dialog");
		return isVisibleRegion(el) ? el : null;
	};
	const findWorkspace = () => {
		const el = document.querySelector<HTMLElement>('#workspace-preview[data-state="open"]');
		return isVisibleRegion(el) ? el : null;
	};
	const findChat = () => {
		const el = document.querySelector<HTMLElement>(".inno-desktop-chat-content, .inno-chat-shell");
		return isVisibleRegion(el) ? el : null;
	};
	const findNotebook = () => {
		const el = document.querySelector<HTMLElement>(".inno-desktop-notebook-content");
		return isVisibleRegion(el) ? el : null;
	};
	const findBtw = () => {
		const el = document.querySelector<HTMLElement>(".inno-btw-window");
		return isVisibleRegion(el) ? el : null;
	};
	const findFeaturePanel = () => {
		const el = document.querySelector<HTMLElement>(".inno-feature-page-panel");
		return isVisibleRegion(el) ? el : null;
	};

	if (scope === "workspace") return findWorkspace() ?? findChat();
	if (scope === "btw") return findBtw() ?? findWorkspace() ?? findChat();
	if (scope === "chat") return findChat();
	// When the centered settings modal is open, anchor to the full viewport so
	// notices stay centered over the modal instead of shifting right toward the
	// underlying chat/workbench region.
	if (findSettingsDialog()) return null;
	// Exclude the left navigation rail and session sidebar from global/auto
	// centering: anchor over the active main content pane (feature page, chat,
	// notebook, or full-screen workspace preview).
	return findFeaturePanel() ?? findChat() ?? findNotebook() ?? findWorkspace();
}

function nodeTouchesAnchor(node: Node): boolean {
	if (node.nodeType !== 1) return false;
	const el = node as Element;
	if (el.classList.contains("inno-notice-host") || el.closest(".inno-notice-host")) return false;
	if (el.matches(ANCHOR_WATCH_SELECTOR)) return true;
	return el.firstElementChild !== null && el.querySelector(ANCHOR_WATCH_SELECTOR) !== null;
}

function measureScopeAnchorBox(el: HTMLElement | null): AnchorBox | null {
	if (!el) return null;
	const rect = el.getBoundingClientRect();
	// Compute the exact left edge for the centered host instead of passing the
	// midpoint: .inno-notice-host avoids translateX(-50%) to keep CJK text crisp,
	// so passing a midpoint while CSS right:0 + margin-inline:auto remained active
	// shifted notices into the right half of the window.
	const maxWidth = Math.min(560, Math.max(220, Math.round(rect.width - 24)));
	const left = Math.round(rect.left + (rect.width - maxWidth) / 2);

	let topEdge = rect.top;
	if (el.id === "workspace-preview") {
		const bars = el.querySelectorAll<HTMLElement>(".inno-workspace-panel-header, .inno-workspace-content-toolbar");
		for (const bar of bars) {
			if (bar.hidden) continue;
			const barStyle = window.getComputedStyle(bar);
			if (barStyle.display === "none" || barStyle.visibility === "hidden") continue;
			const barRect = bar.getBoundingClientRect();
			if (barRect.height > 0 && barRect.bottom > topEdge && barRect.bottom < rect.top + 160) {
				topEdge = barRect.bottom;
			}
		}
	} else if (el.classList.contains("inno-btw-window")) {
		const titlebar = el.querySelector<HTMLElement>(".inno-btw-titlebar");
		if (titlebar) {
			const barRect = titlebar.getBoundingClientRect();
			if (barRect.height > 0 && barRect.bottom > topEdge) {
				topEdge = barRect.bottom;
			}
		}
	}

	return {
		left,
		top: Math.max(8, Math.round(topEdge + 10)),
		maxWidth,
	};
}

function NoticeScopeHost({ scope, scopeItems }: { scope: NoticeScope; scopeItems: NoticeItem[] }) {
	const { t } = useTranslation();
	const [anchorStyle, setAnchorStyle] = useState<AnchorBox | null>(null);

	useEffect(() => {
		if (typeof document === "undefined" || typeof window === "undefined") {
			setAnchorStyle(null);
			return;
		}
		let rafId: number | null = null;
		let deferTimer: number | null = null;
		let observedEl: HTMLElement | null = null;
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
		function measure() {
			rafId = null;
			const nextEl = resolveScopeAnchorElement(scope);
			// Re-bind ResizeObserver when route/modal switches swap the active anchor
			// while a notice stays mounted (same scope & count), e.g. chat → jobs.
			if (nextEl !== observedEl) {
				if (observedEl && observer) observer.unobserve(observedEl);
				observedEl = nextEl;
				if (observedEl && observer) observer.observe(observedEl);
			}
			const next = measureScopeAnchorBox(nextEl);
			setAnchorStyle((prev) => (
				prev === next || (
					prev !== null && next !== null
					&& prev.left === next.left
					&& prev.top === next.top
					&& prev.maxWidth === next.maxWidth
				)
					? prev
					: next
			));
		}
		function scheduleMeasure() {
			// Defer anchor layout reads (getComputedStyle/getBoundingClientRect)
			// while dragging a splitter or resizing the window.
			if (isLiveLayoutResizing()) {
				if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
					window.cancelAnimationFrame(rafId);
					rafId = null;
				}
				if (deferTimer !== null) window.clearTimeout(deferTimer);
				deferTimer = window.setTimeout(() => {
					deferTimer = null;
					scheduleMeasure();
				}, 150);
				return;
			}
			if (deferTimer !== null) {
				window.clearTimeout(deferTimer);
				deferTimer = null;
			}
			if (typeof window.requestAnimationFrame !== "function") {
				measure();
				return;
			}
			if (rafId !== null) return;
			rafId = window.requestAnimationFrame(measure);
		}
		measure();
		// Re-measure on the next frame in case the triggering action also switched
		// tabs or mounted a toolbar (e.g. "存为笔记" opening a preview file bar).
		scheduleMeasure();
		const mutationObserver = typeof MutationObserver !== "undefined"
			? new MutationObserver((mutations) => {
				if (rafId !== null) return;
				for (const mutation of mutations) {
					if (mutation.type === "attributes") {
						const target = mutation.target;
						if (!(target instanceof Element) || target.closest(".inno-notice-host")) continue;
						const attr = mutation.attributeName;
						// Ignore class toggles on body (e.g. resize-cursor classes) that
						// cannot change anchor selection.
						if (attr === "class" && target === document.body) continue;
						const isVisibilityAttr = attr === "aria-hidden" || attr === "inert" || attr === "hidden";
						if (
							target.matches(ANCHOR_WATCH_SELECTOR)
							|| (observedEl !== null && target.contains(observedEl))
							|| (observedEl === null && isVisibilityAttr && target.firstElementChild !== null && target.querySelector(ANCHOR_WATCH_SELECTOR) !== null)
						) {
							scheduleMeasure();
							return;
						}
						continue;
					}
					if (mutation.type === "childList") {
						for (const node of mutation.addedNodes) {
							if (nodeTouchesAnchor(node)) {
								scheduleMeasure();
								return;
							}
						}
						for (const node of mutation.removedNodes) {
							if (nodeTouchesAnchor(node)) {
								scheduleMeasure();
								return;
							}
						}
					}
				}
			})
			: null;
		mutationObserver?.observe(document.body, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["class", "data-state", "aria-hidden", "inert", "hidden"],
		});
		window.addEventListener("resize", scheduleMeasure);
		return () => {
			if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
				window.cancelAnimationFrame(rafId);
			}
			if (deferTimer !== null) {
				window.clearTimeout(deferTimer);
			}
			mutationObserver?.disconnect();
			observer?.disconnect();
			window.removeEventListener("resize", scheduleMeasure);
		};
	}, [scope, scopeItems.length]);

	const visible = expandOverflow ? scopeItems : scopeItems.slice(0, MAX_VISIBLE);
	const hiddenCount = scopeItems.length - visible.length;

	return (
		<div
			className="inno-notice-host"
			data-notice-scope={scope}
			aria-live="polite"
			style={anchorStyle ? {
				left: `${anchorStyle.left}px`,
				right: "auto",
				marginInline: 0,
				top: `${anchorStyle.top}px`,
				width: `${anchorStyle.maxWidth}px`,
			} : undefined}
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
		</div>
	);
}

/** Global top-center host for all floating banners and compact toasts. */
export function NoticeHost() {
	const [, setVersion] = useState(0);

	useEffect(() => {
		const listener = () => setVersion((v) => v + 1);
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	}, []);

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

	if (items.length === 0 || typeof document === "undefined") return null;

	const grouped = new Map<NoticeScope, NoticeItem[]>();
	for (const item of items) {
		const bucket = grouped.get(item.scope);
		if (bucket) bucket.push(item);
		else grouped.set(item.scope, [item]);
	}

	return createPortal(
		<>
			{Array.from(grouped.entries()).map(([scope, scopeItems]) => (
				<NoticeScopeHost key={scope} scope={scope} scopeItems={scopeItems} />
			))}
		</>,
		document.body,
	);
}
