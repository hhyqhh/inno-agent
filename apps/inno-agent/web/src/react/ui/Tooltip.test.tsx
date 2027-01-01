import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render as rawRender, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { Tooltip, TooltipProvider, focusWithoutTooltip, useTooltipDelay } from "./Tooltip.js";

afterEach(() => { cleanup(); delete document.documentElement.dataset.theme; vi.useRealTimers(); });

describe("Tooltip focus restoration", () => {
	it.each(["light", "dark"])("restores focus silently and retains ordinary focus hints in %s", async (theme) => {
		document.documentElement.dataset.theme = theme;
		render(<><button>Other</button><Tooltip label="Expand workspace"><button>Workspace</button></Tooltip></>);
		const target = screen.getByRole("button", { name: "Workspace" });
		act(() => focusWithoutTooltip(target));
		expect(document.activeElement).toBe(target);
		expect(screen.queryByRole("tooltip")).toBeNull();
		act(() => screen.getByRole("button", { name: "Other" }).focus());
		// A later keyboard focus is independent of the silent restoration.
		fireEvent.keyDown(document, { key: "Tab" });
		act(() => target.focus());
		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip.closest("[data-radix-popper-content-wrapper]")?.parentElement).toBe(document.body);
	});
});

describe("Tooltip portal", () => {
	it("keeps body-portaled hints above the context panel and dialog overlays", () => {
		const source = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8");
		const css = source("../../styles/ui-overlays.css");
		const tooltipZ = Number(css.match(/\.inno-tooltip-content\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
		const panelZ = Number(source("../chat/ContextUsage.tsx").match(/inno-context-panel[^"]*z-\[(\d+)\]/)?.[1]);
		const dialogLayers = [...source("Dialog.tsx").matchAll(/inno-dialog-overlay[^"]*z-\[(\d+)\]/g)];
		expect(dialogLayers.length).toBeGreaterThan(0);
		expect(tooltipZ).toBeGreaterThan(Math.max(panelZ, ...dialogLayers.map((match) => Number(match[1]))));

		render(<Tooltip label="Token count" open><span>5%</span></Tooltip>);
		const content = screen.getByRole("tooltip").closest(".inno-tooltip-content");
		expect(content?.className).not.toMatch(/\bz-(?:\[|\d|auto)/);
	});

	it.each(["light", "dark"])("renders at the dialog root in %s", (theme) => {
		document.documentElement.dataset.theme = theme;
		render(<dialog open aria-label="Workspace settings">
			<div style={{ overflow: "auto" }}>
				<Tooltip label="Skill description" open><button>Import skill</button></Tooltip>
			</div>
		</dialog>);
		const dialog = screen.getByRole("dialog", { name: "Workspace settings" });
		const tooltip = screen.getByRole("tooltip");
		expect(tooltip.closest("[data-radix-popper-content-wrapper]")?.parentElement).toBe(dialog);
	});
});

describe("Tooltip sensitivity tiers and truncation", () => {
	it("resolves distinct delays per tier under default provider and collapses to 0 in test provider", () => {
		function Probe() {
			return (
				<div
					data-action={useTooltipDelay("action")}
					data-info={useTooltipDelay("info")}
					data-passive={useTooltipDelay("passive")}
					data-override={useTooltipDelay("passive", 120)}
				/>
			);
		}
		const { container, unmount } = rawRender(<TooltipProvider delayDuration={220} skipDelayDuration={0}><Probe /></TooltipProvider>);
		const prod = container.firstElementChild as HTMLElement;
		expect(prod.dataset.action).toBe("220");
		expect(prod.dataset.info).toBe("380");
		expect(prod.dataset.passive).toBe("520");
		expect(prod.dataset.override).toBe("120");
		unmount();

		const { container: testContainer } = render(<Probe />);
		const testEl = testContainer.firstElementChild as HTMLElement;
		expect(testEl.dataset.action).toBe("0");
		expect(testEl.dataset.info).toBe("0");
		expect(testEl.dataset.passive).toBe("0");
		expect(testEl.dataset.override).toBe("120");
	});

	it("suppresses onlyWhenTruncated tooltips when the trigger does not overflow", async () => {
		render(
			<Tooltip label="Short file.md" tier="passive" onlyWhenTruncated>
				<button type="button">Short file.md</button>
			</Tooltip>,
		);
		const trigger = screen.getByRole("button", { name: "Short file.md" });
		Object.defineProperty(trigger, "clientWidth", { configurable: true, value: 120 });
		Object.defineProperty(trigger, "scrollWidth", { configurable: true, value: 120 });

		fireEvent.keyDown(document, { key: "Tab" });
		act(() => trigger.focus());
		expect(screen.queryByRole("tooltip")).toBeNull();

		act(() => trigger.blur());
		Object.defineProperty(trigger, "scrollWidth", { configurable: true, value: 240 });
		act(() => trigger.focus());
		expect(await screen.findByRole("tooltip")).toBeTruthy();
	});

	it("does not force synchronous layout on idle pointermove over triggers", () => {
		render(
			<Tooltip label="Settings">
				<button type="button">Settings</button>
			</Tooltip>,
		);
		const trigger = screen.getByRole("button", { name: "Settings" });
		const rectSpy = vi.spyOn(trigger, "getBoundingClientRect");
		fireEvent.pointerMove(trigger, { clientX: 10, clientY: 12 });
		fireEvent.pointerMove(trigger, { clientX: 18, clientY: 20 });
		expect(rectSpy).not.toHaveBeenCalled();
	});

	it("dismisses uncontrolled tooltips on resize and ignores opens while layout resizing", async () => {
		render(
			<Tooltip label="Settings">
				<button type="button">Settings</button>
			</Tooltip>,
		);
		const trigger = screen.getByRole("button", { name: "Settings" });
		fireEvent.keyDown(document, { key: "Tab" });
		act(() => trigger.focus());
		expect(await screen.findByRole("tooltip")).toBeTruthy();

		act(() => {
			window.dispatchEvent(new Event("resize"));
		});
		expect(screen.queryByRole("tooltip")).toBeNull();

		act(() => trigger.blur());
		document.body.setAttribute("data-window-layout-resizing", "");
		try {
			act(() => trigger.focus());
			expect(screen.queryByRole("tooltip")).toBeNull();
		} finally {
			document.body.removeAttribute("data-window-layout-resizing");
		}
	});

	it("resets open state when disabled toggles true while hoverable so it does not reopen on re-enable", async () => {
		const { rerender } = render(
			<Tooltip label="Preview" hoverable disabled={false}>
				<button type="button">Session row</button>
			</Tooltip>,
		);
		const trigger = screen.getByRole("button", { name: "Session row" });
		fireEvent.keyDown(document, { key: "Tab" });
		act(() => trigger.focus());
		expect(await screen.findByRole("tooltip")).toBeTruthy();

		// Leave while hoverable (open stays true until disabled resets it).
		fireEvent.pointerLeave(trigger);
		rerender(
			<Tooltip label="Preview" hoverable disabled>
				<button type="button">Session row</button>
			</Tooltip>,
		);
		expect(screen.queryByRole("tooltip")).toBeNull();

		// Re-enabling must keep the tooltip closed until the user interacts again.
		rerender(
			<Tooltip label="Preview" hoverable disabled={false}>
				<button type="button">Session row</button>
			</Tooltip>,
		);
		expect(screen.queryByRole("tooltip")).toBeNull();
	});

	it("keeps non-hoverable tooltips pointer-transparent while hoverable tooltips remain interactive", async () => {
		const { rerender } = render(
			<Tooltip label="Copy">
				<button type="button">Copy</button>
			</Tooltip>,
		);
		fireEvent.keyDown(document, { key: "Tab" });
		act(() => screen.getByRole("button", { name: "Copy" }).focus());
		expect((await screen.findByRole("tooltip")).className).toContain("pointer-events-none");

		rerender(
			<Tooltip label="Preview" hoverable>
				<button type="button">Copy</button>
			</Tooltip>,
		);
		expect((await screen.findByRole("tooltip")).className).not.toContain("pointer-events-none");
	});
});
