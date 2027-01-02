import { buildDragFilePanel, type DropMatchState } from "./drag-utils.js";
import type { EngineAttachmentItem } from "./types.js";

const DROP_STATUS_FALLBACK_MS = 3000;

export interface DragFollowerHost {
	getDragMeta: () => { raw: string; files: EngineAttachmentItem[]; consumed?: boolean } | null;
	getLabels: () => Record<string, string>;
	onFallbackCancel: () => void;
}

/**
 * Owns the live drag-following DOM panel (`inno-drag-follower`), the 1s
 * keyword dwell progress ring, and the drop-match status row.
 */
export class DragFollowerController {
	private readonly host: DragFollowerHost;
	private dwellFollower: HTMLElement | null = null;
	private dwellRaf = 0;
	private dwellStart = 0;
	private dragFollower: HTMLElement | null = null;
	private dragFollowerStatus: HTMLElement | null = null;
	private dropStatusSlotId: number | null = null;
	private dropStatusTimer: number | null = null;
	private dragPos = { x: 0, y: 0 };

	constructor(host: DragFollowerHost) {
		this.host = host;
	}

	startDwellFollower(color: string): void {
		this.stopDwellFollower();
		// The dwell ring replaces the file-type badge in the first file row,
		// so it never crowds the file name text.
		const panel = this.ensureDragFollower();
		const ring = document.createElement("div");
		ring.className = "inno-smart-dwell-follower is-inline";
		ring.style.setProperty("--smart-ct", color);
		const firstFileRow = panel.querySelector<HTMLElement>(".inno-drag-follower-file");
		const ext = firstFileRow?.querySelector<HTMLElement>(".inno-drag-follower-ext") ?? null;
		if (ext) {
			ext.classList.add("is-hidden-by-dwell");
			ext.before(ring);
		} else if (firstFileRow) firstFileRow.prepend(ring);
		else panel.appendChild(ring);
		this.dwellFollower = ring;
		this.dwellStart = performance.now();
		const tick = () => {
			if (!this.dwellFollower) return;
			this.dwellFollower.style.setProperty("--dwell-p", `${Math.min(100, (performance.now() - this.dwellStart) / 10)}%`);
			this.dwellRaf = requestAnimationFrame(tick);
		};
		tick();
	}

	stopDwellFollower(): void {
		cancelAnimationFrame(this.dwellRaf);
		if (this.dwellFollower) {
			this.dwellFollower.remove();
			this.dwellFollower = null;
		}
		// Bring the file-type badge back once the ring is gone.
		this.dragFollower?.querySelector(".inno-drag-follower-ext.is-hidden-by-dwell")?.classList.remove("is-hidden-by-dwell");
	}

	stopDropStatusFollower(slotId?: number): void {
		if (slotId !== undefined && this.dropStatusSlotId !== slotId) return;
		if (this.dropStatusTimer !== null) {
			window.clearTimeout(this.dropStatusTimer);
			this.dropStatusTimer = null;
		}
		this.dragFollowerStatus?.remove();
		this.dragFollowerStatus = null;
		this.dragFollower?.classList.remove("has-status");
		this.dropStatusSlotId = null;
	}

	removeDragFollower(): void {
		this.stopDropStatusFollower();
		this.dragFollower?.remove();
		this.dragFollower = null;
	}

	trackDragPosition(x: number, y: number): void {
		this.dragPos = { x, y };
		const meta = this.host.getDragMeta();
		if (meta && !meta.consumed) this.ensureDragFollower();
		this.updateDropStatusPosition();
	}

	showDropStatus(target: { id: number; word: string }, state: DropMatchState, statusLabelOverride?: string): void {
		const follower = this.ensureDragFollower();
		const current = this.dragFollowerStatus;
		if (current?.dataset.slotId === String(target.id) && current.dataset.state === state) {
			const label = current.querySelector<HTMLElement>(".inno-drag-follower-label");
			if (label) label.textContent = statusLabelOverride ?? label.textContent;
			this.updateDropStatusPosition();
			return;
		}

		const labels = this.host.getLabels();
		const statusLabel = statusLabelOverride ?? (state === "match"
			? labels.dropMatch
			: state === "partial" ? labels.dropPartial : labels.dropMismatch);
		current?.remove();

		const status = document.createElement("div");
		const stateTone = state === "match"
			? "text-inno-success"
			: state === "partial"
				? "text-inno-warning"
				: "text-inno-danger";
		// Keep square corners so border-t renders a flat divider instead of curving downward.
		status.className = `inno-drag-follower-status is-${state} inline-flex min-h-[22px] items-center gap-1.5 px-1 py-0.5 text-inno-micro font-semibold whitespace-nowrap ${stateTone} [.has-status_&]:mt-0.5 [.has-status_&]:border-t [.has-status_&]:border-inno-border [.has-status_&]:pt-[5px]`;
		status.dataset.slotId = String(target.id);
		status.dataset.state = state;
		status.appendChild(this.buildDropStatusIcon(state, { id: target.id }));

		const name = document.createElement("span");
		name.className = "inno-drag-follower-word min-w-0 overflow-hidden text-ellipsis";
		name.textContent = target.word;
		status.appendChild(name);

		const label = document.createElement("span");
		label.className = "inno-drag-follower-label font-medium text-inno-text-subtle";
		label.textContent = statusLabel;
		status.appendChild(label);

		follower.appendChild(status);
		follower.classList.add("has-status");
		this.dragFollowerStatus = status;
		this.dropStatusSlotId = target.id;
		this.updateDropStatusPosition();
		if (statusLabelOverride) {
			// Auto-conversion removes the source attachment chip while the native
			// drag is still live, so its dragend event can be lost. Keep a bounded
			// cleanup path even when the browser never reports the terminal event.
			this.dropStatusTimer = window.setTimeout(() => {
				if (this.dropStatusSlotId === target.id) this.host.onFallbackCancel();
			}, DROP_STATUS_FALLBACK_MS);
		}
	}

	private ensureDragFollower(): HTMLElement {
		if (this.dragFollower) return this.dragFollower;
		const meta = this.host.getDragMeta();
		const items = meta && !meta.consumed ? meta.files : [];
		const follower = buildDragFilePanel(items);
		document.body.appendChild(follower);
		this.dragFollower = follower;
		this.updateDropStatusPosition();
		return follower;
	}

	private updateDropStatusPosition(): void {
		const follower = this.dragFollower;
		if (!follower) return;
		// The panel hugs the cursor's right side, vertically centered on the
		// pointer (clear of the OS copy badge).
		const left = Math.max(8, Math.min(this.dragPos.x + 16, window.innerWidth - follower.offsetWidth - 8));
		const top = Math.max(8, Math.min(
			this.dragPos.y - follower.offsetHeight / 2,
			window.innerHeight - follower.offsetHeight - 8,
		));
		follower.style.left = `${left}px`;
		follower.style.top = `${top}px`;
	}

	private buildDropStatusIcon(state: DropMatchState, target: { id: number }): HTMLElement {
		const icon = document.createElement("span");
		icon.className = `inno-drag-follower-icon is-${state} inline-flex h-4 w-4 flex-none items-center justify-center text-xs leading-none [&>svg]:h-3.5 [&>svg]:w-3.5 [&_.is-positive]:text-inno-success [&_.is-negative]:text-inno-danger`;
		if (state === "partial") {
			const svgNamespace = "http://www.w3.org/2000/svg";
			const svg = document.createElementNS(svgNamespace, "svg");
			svg.setAttribute("viewBox", "0 0 16 16");
			svg.setAttribute("aria-hidden", "true");

			const defs = document.createElementNS(svgNamespace, "defs");
			const leftClip = document.createElementNS(svgNamespace, "clipPath");
			const leftClipId = `inno-smart-drop-left-${target.id}`;
			leftClip.setAttribute("id", leftClipId);
			const leftRect = document.createElementNS(svgNamespace, "rect");
			leftRect.setAttribute("width", "8");
			leftRect.setAttribute("height", "16");
			leftClip.appendChild(leftRect);
			defs.appendChild(leftClip);

			const rightClip = document.createElementNS(svgNamespace, "clipPath");
			const rightClipId = `inno-smart-drop-right-${target.id}`;
			rightClip.setAttribute("id", rightClipId);
			const rightRect = document.createElementNS(svgNamespace, "rect");
			rightRect.setAttribute("x", "8");
			rightRect.setAttribute("width", "8");
			rightRect.setAttribute("height", "16");
			rightClip.appendChild(rightRect);
			defs.appendChild(rightClip);
			svg.appendChild(defs);

			const checkGroup = document.createElementNS(svgNamespace, "g");
			checkGroup.classList.add("is-positive");
			checkGroup.setAttribute("clip-path", `url(#${leftClipId})`);
			const checkPath = document.createElementNS(svgNamespace, "path");
			checkPath.setAttribute("d", "M2.25 8.25 6.1 12 13.75 4.25");
			checkPath.setAttribute("fill", "none");
			checkPath.setAttribute("stroke", "currentColor");
			checkPath.setAttribute("stroke-width", "2.2");
			checkPath.setAttribute("stroke-linecap", "round");
			checkPath.setAttribute("stroke-linejoin", "round");
			checkGroup.appendChild(checkPath);
			svg.appendChild(checkGroup);

			const crossGroup = document.createElementNS(svgNamespace, "g");
			crossGroup.classList.add("is-negative");
			crossGroup.setAttribute("clip-path", `url(#${rightClipId})`);
			const crossPath = document.createElementNS(svgNamespace, "path");
			crossPath.setAttribute("d", "M8.25 4.25 13.75 11.75 M13.75 4.25 8.25 11.75");
			crossPath.setAttribute("fill", "none");
			crossPath.setAttribute("stroke", "currentColor");
			crossPath.setAttribute("stroke-width", "2.2");
			crossPath.setAttribute("stroke-linecap", "round");
			crossPath.setAttribute("stroke-linejoin", "round");
			crossGroup.appendChild(crossPath);
			svg.appendChild(crossGroup);
			icon.appendChild(svg);
		} else {
			icon.textContent = state === "match" ? "✓" : "×";
		}
		return icon;
	}
}
