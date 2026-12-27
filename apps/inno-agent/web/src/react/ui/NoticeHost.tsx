import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Toast from "@radix-ui/react-toast";
import { motion } from "motion/react";
import { AlertTriangle, Bell, CalendarCheck, Check, CircleAlert, Info, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isLiveLayoutResizing } from "../hooks.js";
import { cn } from "./cn.js";
import { useUITransition } from "./motion.js";
import { PopoverSurface } from "./PopoverSurface.js";
import { ProgressRing } from "./ProgressRing.js";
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
	/** Allow Escape key to dismiss this notice (default: true for toasts, false for banners). */
	dismissOnEscape?: boolean;
	/** Invoked when the user explicitly dismisses the notice via its close button or Escape. */
	onDismiss?: (uid: number) => void;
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
	deadlineMs?: number;
	pauseOnHover: boolean;
	dismissible: boolean;
	dismissOnEscape: boolean;
	paused: boolean;
	count: number;
	action?: NoticeAction;
	secondaryAction?: NoticeAction;
	onDismiss?: (uid: number) => void;
	onExpire?: (uid: number) => void;
	leaving: boolean;
	entering: boolean;
	bumpSeq: number;
	morphSeq: number;
	bannerReceipt: boolean;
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
		// The countdown ring uses CSS; only notify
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
			if (options.dismissible !== undefined) existing.dismissible = options.dismissible;
			if (options.dismissOnEscape !== undefined) existing.dismissOnEscape = options.dismissOnEscape;
			if (options.onDismiss !== undefined) existing.onDismiss = options.onDismiss;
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
		scope: options.scope ?? "auto",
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
		dismissOnEscape: options.dismissOnEscape ?? (kind === "toast"),
		paused: false,
		count: 1,
		action: options.action,
		secondaryAction: options.secondaryAction,
		onDismiss: options.onDismiss,
		onExpire: options.onExpire,
		leaving: false,
		entering: true,
		bumpSeq: 0,
		morphSeq: 0,
		bannerReceipt: false,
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
	existing.dismissible = options.dismissible ?? existing.dismissible;
	existing.dismissOnEscape = options.dismissOnEscape ?? existing.dismissOnEscape;
	existing.onDismiss = options.onDismiss;
	existing.deadlineMs = options.deadlineMs;
	if (options.deadlineMs !== undefined) {
		existing.remaining = Math.max(0, options.deadlineMs - Date.now());
		if (options.duration !== undefined) existing.duration = options.duration;
	} else if (options.duration !== undefined) {
		existing.duration = options.duration;
		existing.remaining = options.duration;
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
	existing.bannerReceipt = kind === "toast" && (existing.kind === "banner" || existing.bannerReceipt);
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

const NOTICE_TONE_ICON_CLASS: Record<NoticeTone, string> = {
	neutral: "",
	accent: "",
	success: "text-inno-success",
	warning: "text-inno-warning",
	danger: "text-inno-danger",
};

function NoticeToneIcon({ tone, countdown, banner }: { tone: NoticeTone; countdown: boolean; banner: boolean }) {
	const Icon = countdown ? CalendarCheck : {
		accent: Bell, neutral: Info, success: Check, warning: AlertTriangle, danger: CircleAlert,
	}[tone];
	return (
		<Icon
			className={cn(
				"inno-notice-icon flex-none",
				banner ? "text-inno-text self-start mt-0.5" : "text-inno-text-muted",
				NOTICE_TONE_ICON_CLASS[tone],
			)}
			size={16}
			strokeWidth={tone === "success" ? 2.25 : 1.75}
			aria-hidden="true"
		/>
	);
}

function NoticeCountdown({ item }: { item: NoticeItem }) {
	// The scheduler already supplies localized seconds. Keep a stable animation
	// origin across its upserts, including reminders mounted partway through.
	const [initialRemaining] = useState(() => item.remaining);
	return (
		<span
			className="inno-notice-countdown flex flex-none items-center gap-[5px] max-w-[46%] text-xs leading-[20px] text-inno-text-muted tabular-nums whitespace-nowrap @max-[320px]:order-1 @max-[320px]:basis-full @max-[320px]:max-w-full @max-[320px]:whitespace-normal"
			role="timer"
		>
			<ProgressRing
				active
				ratio={Math.min(1, item.remaining / item.duration)}
				valueStyle={{
					animationDuration: `${item.duration}ms`,
					animationDelay: `${Math.min(0, initialRemaining - item.duration)}ms`,
					animationPlayState: item.paused ? "paused" : "running",
				}}
			/>
			{item.description}
		</span>
	);
}

function NoticeCard({ item, order }: { item: NoticeItem; order: number }) {
	const { t } = useTranslation();
	const banner = item.kind === "banner";
	const brief = !banner && !item.description;
	const countdown = banner && item.deadlineMs !== undefined && item.duration > 0 && Number.isFinite(item.duration);
	const transition = useUITransition(item.leaving ? "ui" : "modal");
	const isMorphing = item.morphSeq > 0;
	// A banner receipt must keep the same slot, even when another banner is
	// present. Moving it into Radix's portal would change both focus and order.
	const inline = banner || item.bannerReceipt;
	const icon = <NoticeToneIcon tone={item.tone} countdown={countdown} banner={banner} />;

	function close() {
		if (!item.dismissible || item.leaving) return;
		item.onDismiss?.(item.uid);
		dismissNotice(item.uid);
	}

	function actionButton(action: NoticeAction, secondary = false) {
		const variant = action.variant ?? (secondary ? "ghost" : banner ? "primary" : "secondary");
		return (
			<Button
				size="xs"
				shape="pill"
				variant={variant}
				disabled={action.disabled}
				className={cn(
					"whitespace-normal [overflow-wrap:anywhere] leading-[1.4]",
					variant === "ghost" ? "px-2" : "px-[11px]",
					!banner && variant === "secondary" && [
						"bg-[color-mix(in_srgb,var(--inno-text)_6%,transparent)] border-transparent text-inno-accent",
						"enabled:hover:bg-[color-mix(in_srgb,var(--inno-accent)_14%,transparent)] enabled:hover:border-transparent enabled:hover:text-inno-accent",
					],
				)}
				onClick={() => {
					if (action.dismissOnClick ?? !banner) dismissNotice(item.uid);
					action.onClick?.(item.uid);
				}}
			>
				{action.label}
			</Button>
		);
	}

	const closeButton = item.dismissible ? (
		<IconButton
			size="xs"
			shape="pill"
			className={banner ? "self-start -mt-1 -mr-1 -mb-1 ml-0" : undefined}
			aria-label={t("common.close", "关闭")}
			onClick={inline ? close : undefined}
		>
			<X size={14} />
		</IconButton>
	) : null;

	const card = (
		<motion.div
			key={item.morphSeq}
			className="inno-notice-slot-inner min-h-0 min-w-0"
			initial={transition.duration && (item.entering || isMorphing)
				? { opacity: 0, y: isMorphing ? -4 : -10, scale: 0.98 }
				: false}
			animate={item.leaving ? { opacity: 0, y: -6, scale: 0.98 } : { opacity: 1, y: 0, scale: 1 }}
			transition={transition}
			onAnimationComplete={() => { item.entering = false; }}
		>
			<PopoverSurface
				className={cn(
					"inno-notice pointer-events-auto flex items-center gap-2.5 min-h-[44px] py-2.5 pr-2.5 pl-3.5",
					"rounded-xl border-[color-mix(in_srgb,var(--inno-text)_10%,transparent)] bg-inno-surface-raised shadow-inno-soft [overflow-wrap:anywhere]",
					"@max-[320px]:px-3 @max-[320px]:py-2.5 @max-[320px]:gap-2",
					banner ? "is-banner px-3.5 pt-3 pb-[11px]" : "is-toast gap-2",
					brief && "min-h-9 py-1.5 pr-2 pl-3 @max-[320px]:py-1.5 @max-[320px]:pr-2 @max-[320px]:pl-2.5 @max-[320px]:gap-1.5",
					!banner && item.action && "@max-[320px]:flex-wrap",
					item.leaving && "pointer-events-none",
				)}
				data-tone={item.tone}
				role={inline ? (item.tone === "danger" ? "alert" : "status") : undefined}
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
				{!banner && icon}
				<div className={cn("inno-notice-content flex-1 min-w-0", !banner && item.action && "@max-[320px]:basis-1/2")}>
					<div className={cn("inno-notice-title-row flex items-center gap-2", banner && "items-start @max-[320px]:flex-wrap")}>
						{banner && icon}
						{inline ? (
							<span className={cn("inno-notice-title flex-1 min-w-0 text-balance text-inno-caption font-semibold leading-[18px]", banner && "text-sm leading-[20px]", brief && "font-medium")}>{item.title}</span>
						) : (
							<Toast.Title className={cn("inno-notice-title flex-1 min-w-0 text-balance text-inno-caption font-semibold leading-[18px]", brief && "font-medium")}>{item.title}</Toast.Title>
						)}
						{item.count > 1 && (
							<span key={item.bumpSeq} className="inno-notice-count text-inno-micro font-medium px-1.5 leading-[18px] rounded-full bg-inno-surface-muted text-inno-text-muted animate-[inno-notice-bump_var(--inno-dur-modal)_var(--inno-ease-out)] motion-reduce:animate-none">
								×{item.count}
							</span>
						)}
						{countdown && <NoticeCountdown key={item.deadlineMs} item={item} />}
						{banner && closeButton}
					</div>
					{!countdown && item.description && (inline ? (
						<div className={cn("inno-notice-desc text-xs leading-[18px] text-inno-text-muted mt-0.5", banner && "text-inno-caption mt-1 ms-6 @max-[320px]:ms-0")}>{item.description}</div>
					) : (
						<Toast.Description className="inno-notice-desc text-xs leading-[18px] text-inno-text-muted mt-0.5">{item.description}</Toast.Description>
					))}
					{banner && (item.meta || item.secondaryAction || item.action) && (
						<div className="inno-notice-footer flex items-center flex-wrap gap-x-3 gap-y-1.5 mt-2 ms-6 @max-[320px]:ms-0">
							{item.meta && (
								<div className={cn("inno-notice-meta flex-auto min-w-0 max-w-full mt-0 text-xs leading-[18px]", !countdown && item.description ? "text-inno-text-subtle" : "text-inno-text-muted")}>
									{item.meta}
								</div>
							)}
							{(item.secondaryAction || item.action) && (
								<div className="inno-notice-actions flex flex-none items-center justify-end flex-wrap max-w-full gap-1.5 ml-auto">
									{item.secondaryAction && actionButton(item.secondaryAction, true)}
									{item.action && actionButton(item.action)}
								</div>
							)}
						</div>
					)}
				</div>
				{!banner && (item.action || closeButton) && (
					<div className="inno-notice-actions flex items-center justify-end flex-wrap max-w-full gap-1.5 @max-[320px]:ml-auto">
						{item.action && actionButton(item.action)}
						{inline ? closeButton : closeButton && <Toast.Close asChild>{closeButton}</Toast.Close>}
					</div>
				)}
			</PopoverSurface>
		</motion.div>
	);

	// Radix appends portals in mount order. Keep the host's ordering for new
	// toasts and for receipts that replace a banner at its original position.
	const slotProps = {
		className: cn(
			"inno-notice-slot grid grid-rows-[1fr] w-[min(100%,340px)] mb-[10px]",
			"[transition:grid-template-rows_var(--inno-dur-modal)_var(--inno-ease-out)_var(--inno-dur-ui),margin-bottom_var(--inno-dur-modal)_var(--inno-ease-out)_var(--inno-dur-ui)] motion-reduce:transition-none",
			"focus-visible:outline-none [&:focus-visible_.inno-notice]:outline-2 [&:focus-visible_.inno-notice]:outline-inno-accent [&:focus-visible_.inno-notice]:outline-offset-2",
			"data-[swipe=move]:[transform:translateX(var(--radix-toast-swipe-move-x))] data-[swipe=end]:[transform:translateX(var(--radix-toast-swipe-end-x))]",
			banner ? "is-banner-slot w-[min(100%,400px)]" : brief ? "is-brief w-max max-w-[min(100%,400px)]" : undefined,
			item.action && "has-action",
			item.leaving && "is-collapsing grid-rows-[0fr] mb-0",
		),
		"data-notice-uid": item.uid,
	};
	if (inline) return <div {...slotProps}>{card}</div>;
	return (
		<Toast.Root
			key={`${item.morphSeq}-${item.tone}`}
			{...slotProps}
			style={{ order }}
			open
			type={item.tone === "danger" ? "foreground" : "background"}
			onOpenChange={(open) => { if (!open) close(); }}
			// One global Escape handler respects dismissOnEscape across all scopes.
			onEscapeKeyDown={(event) => event.preventDefault()}
			onSwipeStart={(event) => { if (!item.dismissible) event.preventDefault(); }}
			onSwipeMove={(event) => { if (!item.dismissible) event.preventDefault(); }}
			onSwipeEnd={(event) => { if (!item.dismissible) event.preventDefault(); }}
		>
			{card}
		</Toast.Root>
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

function measureScopeAnchorBox(el: HTMLElement | null, reuseNestedTop?: number): AnchorBox | null {
	if (!el) return null;
	const rect = el.getBoundingClientRect();
	// Compute the exact left edge for the centered host instead of passing the
	// midpoint: .inno-notice-host avoids translateX(-50%) to keep CJK text crisp,
	// so passing a midpoint while CSS right:0 + margin-inline:auto remained active
	// shifted notices into the right half of the window.
	const maxWidth = Math.min(560, Math.max(220, Math.round(rect.width - 24)));
	const left = Math.round(rect.left + (rect.width - maxWidth) / 2);

	if (reuseNestedTop !== undefined && (el.id === "workspace-preview" || el.classList.contains("inno-btw-window"))) {
		return { left, top: reuseNestedTop, maxWidth };
	}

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

function applyHostAnchorBox(host: HTMLDivElement | null, box: AnchorBox | null): void {
	if (!host) return;
	if (!box) {
		host.style.left = "";
		host.style.right = "";
		host.style.marginInline = "";
		host.style.top = "";
		host.style.width = "";
		return;
	}
	host.style.left = `${box.left}px`;
	host.style.right = "auto";
	host.style.marginInline = "0";
	host.style.top = `${box.top}px`;
	host.style.width = `${box.maxWidth}px`;
}

type AnchorSlot = "primary" | "workspace" | "btw";

function resolveAnchorSlot(scope: NoticeScope): AnchorSlot {
	if (typeof document === "undefined") return "primary";
	const target = resolveScopeAnchorElement(scope);
	if (!target) return "primary";
	if (scope === "btw" && target.classList.contains("inno-btw-window")) return "btw";
	if ((scope === "workspace" || scope === "btw") && target.id === "workspace-preview") {
		// Merge into "primary" when primary (auto/window) resolves to the same
		// #workspace-preview pane (e.g. fullscreen workspace with chat hidden).
		if (resolveScopeAnchorElement("auto") !== target) return "workspace";
	}
	return "primary";
}

function NoticeScopeHost({
	scope,
	dataScope,
	scopeItems,
	hotkey,
}: {
	scope: NoticeScope;
	dataScope: NoticeScope;
	scopeItems: NoticeItem[];
	hotkey: boolean;
}) {
	const { t } = useTranslation();
	const hostRef = useRef<HTMLDivElement | null>(null);
	const anchorRef = useRef<AnchorBox | null>(null);

	useEffect(() => {
		if (typeof document === "undefined" || typeof window === "undefined") {
			anchorRef.current = null;
			applyHostAnchorBox(hostRef.current, null);
			return;
		}
		let rafId: number | null = null;
		let deferTimer: number | null = null;
		let observedEl: HTMLElement | null = null;
		function applyAnchor(next: AnchorBox | null) {
			const prev = anchorRef.current;
			if (
				prev === next || (
					prev !== null && next !== null
					&& prev.left === next.left
					&& prev.top === next.top
					&& prev.maxWidth === next.maxWidth
				)
			) {
				return;
			}
			anchorRef.current = next;
			applyHostAnchorBox(hostRef.current, next);
		}
		function schedulePostDragReconcile() {
			if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
				window.cancelAnimationFrame(rafId);
				rafId = null;
			}
			if (deferTimer !== null) window.clearTimeout(deferTimer);
			deferTimer = window.setTimeout(() => {
				deferTimer = null;
				scheduleMeasure();
			}, 150);
		}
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
			applyAnchor(measureScopeAnchorBox(nextEl));
		}
		// During splitter drags (sidebar/workspace) or window resizes, keep the host
		// centered live via a single post-layout rect read + direct DOM style write
		// (zero React re-renders, zero repeated querySelector/getComputedStyle), then
		// run a full anchor check after the drag settles.
		function handleObservedResize() {
			if (isLiveLayoutResizing()) {
				if (observedEl?.isConnected) {
					applyAnchor(measureScopeAnchorBox(observedEl, anchorRef.current?.top));
				}
				schedulePostDragReconcile();
				return;
			}
			scheduleMeasure();
		}
		const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(handleObservedResize) : null;
		function scheduleMeasure() {
			// Defer full anchor scans (querySelector/getComputedStyle) while dragging
			// a splitter or resizing the window; live position tracks via handleObservedResize.
			if (isLiveLayoutResizing()) {
				schedulePostDragReconcile();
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
			ref={hostRef}
			className="inno-notice-host @container fixed top-[calc(var(--inno-window-chrome-height,0px)+12px)] inset-x-0 mx-auto z-[110] w-[min(94vw,560px)] flex flex-col items-center pointer-events-none [&>[role=region]]:w-full"
			data-notice-scope={dataScope}
		>
			{/* NoticeHost alone owns expiry, including dedupe resets and server deadlines. */}
			<Toast.Provider duration={Infinity} label={t("notice.label", "通知")}>
				{visible.map((item, order) => (
					<NoticeCard key={item.uid} item={item} order={order} />
				))}
				{/* Radix intercepts Tab inside its viewport. Banner actions must stay
				    outside it to remain keyboard reachable alongside ordinary toasts. */}
				<Toast.Viewport
					className="inno-notice-stack w-full empty:hidden list-none m-0 p-0 flex flex-col items-center focus-visible:outline-none [&:focus-visible_.inno-notice]:outline-2 [&:focus-visible_.inno-notice]:outline-inno-accent [&:focus-visible_.inno-notice]:outline-offset-2"
					label={t("notice.label", "通知")}
					hotkey={hotkey ? ["F8"] : []}
				/>
			</Toast.Provider>
			{hiddenCount > 0 ? (
				<button
					type="button"
					className="inno-notice-overflow pointer-events-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-inno-surface border border-inno-border shadow-inno-soft text-xs text-inno-text-muted cursor-pointer transition-[color,border-color] duration-[140ms] ease-in-out hover:text-inno-text hover:border-inno-border-strong"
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
			const target = items.find((item) => item.dismissible && item.dismissOnEscape && !item.leaving);
			if (!target) return;
			target.onDismiss?.(target.uid);
			dismissNotice(target.uid);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	if (items.length === 0 || typeof document === "undefined") return null;

	// Group by resolved anchor slot rather than raw scope string so notices
	// targeting the same pane (e.g. an "auto" scheduled banner and a "chat"
	// copy toast) stack vertically in one host instead of overlapping.
	const grouped = new Map<AnchorSlot, NoticeItem[]>();
	for (const item of items) {
		const slot = resolveAnchorSlot(item.scope);
		const bucket = grouped.get(slot);
		if (bucket) bucket.push(item);
		else grouped.set(slot, [item]);
	}
	const hotkeyItem = items.find((item) => item.kind === "toast" && !item.bannerReceipt && !item.leaving);
	const hotkeySlot = hotkeyItem ? resolveAnchorSlot(hotkeyItem.scope) : undefined;

	return createPortal(
		<>
			{Array.from(grouped.entries()).map(([slot, scopeItems]) => {
				const anchorScope: NoticeScope = slot === "workspace" || slot === "btw"
					? slot
					: scopeItems.every((item) => item.scope === "chat") ? "chat" : "auto";
				const firstScope = scopeItems[0].scope;
				const dataScope = scopeItems.every((item) => item.scope === firstScope) ? firstScope : anchorScope;
				return (
					<NoticeScopeHost
						key={slot}
						scope={anchorScope}
						dataScope={dataScope}
						scopeItems={scopeItems}
						hotkey={slot === hotkeySlot}
					/>
				);
			})}
		</>,
		document.body,
	);
}
