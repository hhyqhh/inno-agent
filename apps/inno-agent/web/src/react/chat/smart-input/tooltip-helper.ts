/**
 * Imperative tooltip helper for SmartInputEngine's hit layer.
 *
 * The engine renders keywords and chips outside React, so it cannot wrap them
 * in the Radix `<Tooltip>` component directly. This controller reuses the
 * exact `.inno-tooltip-content` classes and viewport placement semantics so
 * composer hints match the rest of the application instead of falling back to
 * native browser `title` attributes.
 */

const HOVER_DELAY_MS = 350;
const FOCUS_DELAY_MS = 120;
const EXIT_MS = 120;
const SIDE_OFFSET_PX = 6;
const VIEWPORT_MARGIN_PX = 8;

export interface SmartTooltipOptions {
	/** Suppress scheduling/showing tooltips while a higher-priority floating panel is open. */
	shouldSuppress?: (target: HTMLElement) => boolean;
}

export class SmartTooltipController {
	private el: HTMLDivElement | null = null;
	private timer: number | null = null;
	private exitTimer: number | null = null;
	private activeTarget: HTMLElement | null = null;
	private readonly options: SmartTooltipOptions;

	constructor(options: SmartTooltipOptions = {}) {
		this.options = options;
	}

	bind(target: HTMLElement, text: string | undefined): void {
		const content = text?.trim();
		if (!content) return;
		target.removeAttribute("title");
		target.addEventListener("mouseenter", (event) => { if (!event.buttons) this.schedule(target, content, HOVER_DELAY_MS); });
		target.addEventListener("mouseleave", () => this.hideIfTarget(target));
		target.addEventListener("focus", () => this.schedule(target, content, FOCUS_DELAY_MS));
		target.addEventListener("blur", () => this.hideIfTarget(target));
		target.addEventListener("pointerdown", () => this.hide(true));
		target.addEventListener("click", () => this.hide(true));
		target.addEventListener("contextmenu", () => this.hide(true));
	}

	hide(immediate = false): void {
		if (this.timer !== null) {
			window.clearTimeout(this.timer);
			this.timer = null;
		}
		if (this.exitTimer !== null) {
			window.clearTimeout(this.exitTimer);
			this.exitTimer = null;
		}
		this.activeTarget = null;
		const tip = this.el;
		if (!tip) return;
		if (immediate) {
			tip.remove();
			this.el = null;
			return;
		}
		tip.dataset.state = "closed";
		tip.classList.add("is-leaving");
		this.exitTimer = window.setTimeout(() => {
			this.exitTimer = null;
			if (this.el === tip) {
				tip.remove();
				this.el = null;
			}
		}, EXIT_MS);
	}

	destroy(): void {
		this.hide(true);
	}

	private hideIfTarget(target: HTMLElement): void {
		if (this.activeTarget === target) this.hide();
	}

	private schedule(target: HTMLElement, text: string, delay: number): void {
		this.hide(true);
		if (this.options.shouldSuppress?.(target)) return;
		this.activeTarget = target;
		this.timer = window.setTimeout(() => {
			this.timer = null;
			if (this.activeTarget !== target || !target.isConnected) return;
			if (this.options.shouldSuppress?.(target)) {
				this.activeTarget = null;
				return;
			}
			this.show(target, text);
		}, delay);
	}

	private show(target: HTMLElement, text: string): void {
		const doc = target.ownerDocument;
		const tip = doc.createElement("div");
		tip.className = "inno-tooltip-content inno-smart-tooltip fixed pointer-events-none whitespace-pre-line flex max-w-[min(320px,calc(100vw-16px))] items-center gap-3 px-2.5 py-2 border border-inno-border rounded-lg bg-inno-surface-raised shadow-inno-soft text-inno-text text-xs leading-[1.45] transition-opacity duration-[var(--inno-dur-fast)] ease-inno-out motion-reduce:transition-none [&.is-leaving]:opacity-0";
		tip.setAttribute("role", "tooltip");
		tip.dataset.state = "delayed-open";

		const copy = doc.createElement("div");
		copy.className = "inno-tooltip-content__copy min-w-0 [overflow-wrap:anywhere]";
		const label = doc.createElement("div");
		label.className = "inno-tooltip-content__label font-medium";
		label.textContent = text;
		copy.appendChild(label);
		tip.appendChild(copy);
		doc.body.appendChild(tip);

		this.el = tip;
		this.position(target, tip);
	}

	private position(target: HTMLElement, tip: HTMLElement): void {
		const rect = target.getBoundingClientRect();
		const width = tip.offsetWidth;
		const height = tip.offsetHeight;
		const centerLeft = rect.left + rect.width / 2 - width / 2;
		const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(centerLeft, window.innerWidth - width - VIEWPORT_MARGIN_PX));
		const aboveTop = rect.top - height - SIDE_OFFSET_PX;
		const belowTop = rect.bottom + SIDE_OFFSET_PX;
		const top = aboveTop >= VIEWPORT_MARGIN_PX
			? aboveTop
			: Math.max(VIEWPORT_MARGIN_PX, Math.min(belowTop, window.innerHeight - height - VIEWPORT_MARGIN_PX));
		tip.style.left = `${left}px`;
		tip.style.top = `${top}px`;
	}
}
