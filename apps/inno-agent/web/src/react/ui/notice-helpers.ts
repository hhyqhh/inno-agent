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

export interface NoticeItem {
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

export function defaultDuration(tone: NoticeTone, kind: NoticeKind): number {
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

export function needsNoticeTicker(list: readonly NoticeItem[]): boolean {
	return list.some(
		(item) => !item.leaving && (item.deadlineMs !== undefined || (item.duration > 0 && Number.isFinite(item.duration))),
	);
}

export function noticeActionVisuallyEqual(a: NoticeAction | undefined, b: NoticeAction | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.label === b.label
		&& a.variant === b.variant
		&& Boolean(a.disabled) === Boolean(b.disabled)
		&& a.dismissOnClick === b.dismissOnClick
	);
}

export function hasUpsertNoticeChanged(existing: NoticeItem, options: Omit<NoticeOptions, "id">): boolean {
	const kind = options.kind ?? existing.kind;
	const tone = options.tone ?? existing.tone;
	const scope = options.scope ?? existing.scope;
	const description = options.description ?? "";
	const meta = options.meta ?? "";
	const dismissible = options.dismissible ?? existing.dismissible;
	const dismissOnEscape = options.dismissOnEscape ?? existing.dismissOnEscape;
	const nextDuration = options.duration !== undefined ? options.duration : existing.duration;
	return (
		existing.kind !== kind
		|| existing.tone !== tone
		|| existing.scope !== scope
		|| existing.title !== options.title
		|| existing.description !== description
		|| existing.meta !== meta
		|| existing.dismissible !== dismissible
		|| existing.dismissOnEscape !== dismissOnEscape
		|| existing.deadlineMs !== options.deadlineMs
		|| existing.duration !== nextDuration
		|| !noticeActionVisuallyEqual(existing.action, options.action)
		|| !noticeActionVisuallyEqual(existing.secondaryAction, options.secondaryAction)
	);
}
