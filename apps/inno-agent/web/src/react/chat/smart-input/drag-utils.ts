import { POPOVER_SURFACE_CLASS } from "../../ui/PopoverSurface.js";
import type { EngineAttachmentItem } from "./types.js";

export type DropMatchState = "match" | "mismatch" | "partial";

/** One measurable chunk of visible mirror text/geometry used for hit-testing. */
export interface FlowAtom {
	start: number;
	end: number;
	left: number;
	right: number;
	top: number;
	bottom: number;
}

// Chromium/WebKit renders the native green copy badge around the pointer. Keep
// the app-owned feedback just outside that badge instead of leaving a visible gap.
/**
 * Resolve a caret offset from the pre-measured flow atoms. The textarea sits
 * above the mirror and makes caretRangeFromPoint unreliable, so line selection
 * and half-atom snapping happen over the mirror's own geometry.
 */
export function offsetAtPointInAtoms(atoms: FlowAtom[], clientX: number, clientY: number): number | null {
	if (atoms.length === 0) return null;
	const lines = new Map<number, FlowAtom[]>();
	for (const atom of atoms) {
		const lineKey = Math.round((atom.top + atom.bottom) / 2);
		const line = lines.get(lineKey) ?? [];
		line.push(atom);
		lines.set(lineKey, line);
	}
	const orderedLines = Array.from(lines.values()).sort((a, b) => (a[0]?.top ?? 0) - (b[0]?.top ?? 0));
	const line = orderedLines.find((candidate) => {
		const top = Math.min(...candidate.map((atom) => atom.top));
		const bottom = Math.max(...candidate.map((atom) => atom.bottom));
		return clientY >= top && clientY <= bottom;
	}) ?? (clientY < (orderedLines[0]?.[0]?.top ?? 0) ? orderedLines[0] : orderedLines[orderedLines.length - 1]);
	if (!line || line.length === 0) return null;
	line.sort((a, b) => a.left - b.left || a.start - b.start);
	if (clientX <= line[0]!.left) return line[0]!.start;
	for (const atom of line) {
		if (clientX <= (atom.left + atom.right) / 2) return atom.start;
		if (clientX <= atom.right) return atom.end;
	}
	return line[line.length - 1]!.end;
}

/**
 * Auto-scroll delta (px per step) while pointer-dragging near the textarea
 * edges; 0 when the pointer is inside the safe band.
 */
export function autoScrollDelta(
	clientY: number,
	rect: { top: number; bottom: number; height: number },
	maxScroll: number,
): number {
	if (maxScroll <= 0 || rect.height <= 0) return 0;
	const edge = Math.min(56, Math.max(28, rect.height * 0.24));
	if (clientY <= rect.top + edge) {
		const distance = rect.top + edge - clientY;
		return -Math.min(24, Math.max(6, distance * 0.65));
	}
	if (clientY >= rect.bottom - edge) {
		const distance = clientY - (rect.bottom - edge);
		return Math.min(24, Math.max(6, distance * 0.65));
	}
	return 0;
}

export type SmartPanelSide = "top" | "bottom";

/**
 * Compute floating panel coordinates and chosen vertical side.
 * Respects `lockedSide` once a panel is open so height tweaks (e.g. toggling
 * multi-select) never cause the popover to jump between above and below.
 */
export function computeSmartPanelPlacement(
	anchor: { left: number; top: number; bottom: number },
	panel: { width: number; height: number },
	viewport: { width: number; height: number },
	options: {
		gap?: number;
		margin?: number;
		preferredSide?: SmartPanelSide;
		lockedSide?: SmartPanelSide | null;
	} = {},
): { left: number; top: number; side: SmartPanelSide } {
	const gap = options.gap ?? 4;
	const margin = options.margin ?? 8;
	const preferredSide = options.preferredSide ?? "bottom";
	const left = Math.max(margin, Math.min(anchor.left, viewport.width - panel.width - margin));
	const belowTop = anchor.bottom + gap;
	const aboveTop = anchor.top - panel.height - gap;
	const fitsBelow = belowTop + panel.height <= viewport.height - margin;
	const fitsAbove = aboveTop >= margin;

	let side: SmartPanelSide;
	if (options.lockedSide) {
		side = options.lockedSide;
	} else if (preferredSide === "top") {
		if (fitsAbove) side = "top";
		else if (fitsBelow) side = "bottom";
		else side = (anchor.top - gap - margin) >= (viewport.height - margin - belowTop) ? "top" : "bottom";
	} else {
		if (fitsBelow) side = "bottom";
		else if (fitsAbove) side = "top";
		else side = (anchor.top - gap - margin) > (viewport.height - margin - belowTop) ? "top" : "bottom";
	}

	const rawTop = side === "top" ? aboveTop : belowTop;
	const top = Math.max(margin, Math.min(rawTop, viewport.height - panel.height - margin));
	return { left, top, side };
}

/**
 * Position a floating smart-input panel relative to its anchor bubble.
 * Prefers below the anchor when it fits; otherwise flips above the anchor so
 * bottom-docked composers and messages are not covered by their own popovers.
 */
export function computeSmartPanelPosition(
	anchor: { left: number; top: number; bottom: number },
	panel: { width: number; height: number },
	viewport: { width: number; height: number },
	gap = 4,
	margin = 8,
): { left: number; top: number } {
	const { left, top } = computeSmartPanelPlacement(anchor, panel, viewport, { gap, margin, preferredSide: "bottom" });
	return { left, top };
}

export function parseAttachmentTransfer(dataTransfer: DataTransfer | null | undefined): EngineAttachmentItem[] {
	if (!dataTransfer) return [];
	try {
		const raw = dataTransfer.getData("application/x-inno-file");
		if (!raw) return [];
		const parsed = JSON.parse(raw) as {
			name?: unknown;
			path?: unknown;
			source?: unknown;
			items?: unknown;
		};
		const candidates = Array.isArray(parsed.items) ? parsed.items : [parsed];
		return candidates.flatMap((candidate): EngineAttachmentItem[] => {
			if (!candidate || typeof candidate !== "object") return [];
			const item = candidate as { name?: unknown; path?: unknown; source?: unknown };
			if (typeof item.name !== "string" || typeof item.path !== "string") return [];
			if (item.source !== "workspace" && item.source !== "local") return [];
			return [{
				name: item.name,
				path: item.path,
				source: item.source,
			}];
		});
	} catch {
		return [];
	}
}

export function dropMatchState(files: EngineAttachmentItem[], accepts: (name: string) => boolean): DropMatchState {
	const matched = files.reduce((count, file) => count + (accepts(file.name) ? 1 : 0), 0);
	if (matched === 0) return "mismatch";
	if (matched === files.length) return "match";
	return "partial";
}

let hiddenImageEl: HTMLCanvasElement | null = null;

/**
 * Build the shared drag file panel (extension badge + name, multi-file count
 * pill, stacked-sheet shadow). Used by the smart-input live follower and by
 * the native drag-image snapshots so every drag mode looks identical.
 * Pass `snapshot: true` for setDragImage use (parked offscreen).
 */
export function buildDragFilePanel(
	items: ReadonlyArray<{ name: string }>,
	snapshot = false,
): HTMLElement {
	const panel = document.createElement("div");
	// Reuse POPOVER_SURFACE_CLASS so imperative drag previews stay visually aligned
	// with anchored/portal popovers; use raw box-shadow for stacked multi-file sheets
	// so CSS expands var(--inno-shadow-soft) cleanly.
	const multiShadow = items.length > 1
		? "is-multi [box-shadow:3px_3px_0_-1px_var(--inno-bg),3px_3px_0_0_var(--inno-border),6px_6px_0_-1px_var(--inno-bg),6px_6px_0_0_var(--inno-border),var(--inno-shadow-soft)]"
		: "";
	panel.className = `inno-drag-follower ${POPOVER_SURFACE_CLASS} fixed z-[220] box-border flex max-w-[260px] flex-col gap-1 px-2 py-[5px] text-xs leading-[18px] pointer-events-none ${multiShadow}${snapshot ? " is-snapshot" : ""}`;
	panel.setAttribute("aria-hidden", "true");
	if (items.length === 0) return panel;

	const files = document.createElement("div");
	files.className = "inno-drag-follower-files flex min-w-0 flex-col gap-0.5";
	// Multi-file drags collapse to one row (first file + count pill); a
	// stacked list reads as clutter next to the cursor.
	const shown = items.length > 1 ? items.slice(0, 1) : items.slice(0, 3);
	for (const item of shown) {
		const row = document.createElement("div");
		row.className = "inno-drag-follower-file flex min-w-0 max-w-[240px] items-center gap-1.5 whitespace-nowrap";
		const ext = document.createElement("span");
		ext.className = "inno-drag-follower-ext inline-flex h-4 min-w-[26px] flex-none items-center justify-center rounded border border-inno-border bg-inno-surface-muted px-1 text-inno-2xs font-semibold tracking-[0.03em] text-inno-text-subtle [&.is-hidden-by-dwell]:hidden";
		const dot = item.name.lastIndexOf(".");
		ext.textContent = dot > 0 ? item.name.slice(dot + 1).toUpperCase().slice(0, 4) : "FILE";
		row.appendChild(ext);
		const name = document.createElement("span");
		name.className = "inno-drag-follower-name min-w-0 overflow-hidden text-ellipsis";
		name.textContent = item.name;
		row.appendChild(name);
		files.appendChild(row);
	}
	if (items.length > 1) {
		const count = document.createElement("span");
		count.className = "inno-drag-follower-count ml-auto inline-flex h-4 min-w-[24px] flex-none items-center justify-center rounded-full bg-inno-accent-soft px-1.5 text-inno-2xs font-semibold leading-none text-inno-accent";
		count.textContent = `×${items.length}`;
		files.querySelector(".inno-drag-follower-file")!.appendChild(count);
	}
	panel.appendChild(files);
	if (snapshot) {
		panel.style.position = "fixed";
		panel.style.top = "-10000px";
		panel.style.left = "-10000px";
		document.body.appendChild(panel);
	}
	return panel;
}

/**
 * 1x1 transparent canvas used as the native drag image when the smart-input
 * engine owns the live drag follower, so only one drag panel is visible.
 */
export function hiddenDragImage(): HTMLCanvasElement {
	if (!hiddenImageEl) {
		hiddenImageEl = document.createElement("canvas");
		hiddenImageEl.width = 1;
		hiddenImageEl.height = 1;
		// Must live in the DOM (offscreen) or Chromium renders the drag image
		// as a visible dot at the cursor.
		hiddenImageEl.style.position = "fixed";
		hiddenImageEl.style.top = "-10000px";
		hiddenImageEl.style.left = "-10000px";
		document.body.appendChild(hiddenImageEl);
	}
	return hiddenImageEl;
}
