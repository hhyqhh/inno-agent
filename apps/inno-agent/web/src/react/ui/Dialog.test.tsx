import { useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog.js";
import { Select, SelectContent, SelectOption, SelectTrigger, SelectValue } from "./Select.js";
import { Tooltip } from "./Tooltip.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";

const showModal = vi.fn(function(this: HTMLDialogElement) { this.open = true; });
const show = vi.fn(function(this: HTMLDialogElement) { this.open = true; });
beforeEach(() => {
 Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: { configurable: true, value: showModal },
  show: { configurable: true, value: show },
  close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
 });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
describe("Dialog", () => {
 it("reserves macOS Electron titlebar clearance on the overlay and clamps content with max-h-full", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");
  Object.defineProperty(window.navigator, "platform", { configurable: true, value: "MacIntel" });
  vi.stubGlobal("innoDesktop", {});
  try {
   const { unmount } = render(<Dialog label="Tall modal" onClose={vi.fn()}>Content</Dialog>);
   const overlay = document.querySelector(".inno-dialog-overlay") as HTMLElement;
   const dialog = screen.getByRole("dialog", { name: "Tall modal" });
   expect(overlay.className).toContain("pt-[var(--inno-window-chrome-height)]");
   expect(dialog.className).toContain("max-h-full");
   unmount();
  } finally {
   vi.unstubAllGlobals();
   if (originalPlatform) Object.defineProperty(window.navigator, "platform", originalPlatform);
  }
 });
 it("opens through Radix Dialog with accessible role, label, and overlay", () => {
  render(<Dialog label="Modal" onClose={vi.fn()}>Content</Dialog>);
  expect(showModal).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog", { name: "Modal" });
  expect(dialog.getAttribute("data-inno-dialog")).toBe("true");
  expect(dialog.classList.contains("inno-dialog")).toBe(true);
  expect(dialog.classList.contains("inno-dialog--scoped")).toBe(false);
  expect(document.querySelector(".inno-dialog-overlay")).toBeTruthy();
 });
 it("reports Escape through onClose", () => {
  const onClose = vi.fn();
  render(<Dialog label="Modal" onClose={onClose}>Content</Dialog>);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
 });
 it("closes on backdrop click only when pointerdown starts on the backdrop", () => {
  const onClose = vi.fn();
  render(<Dialog label="Modal" onClose={onClose}><button>Inside</button></Dialog>);
  const inside = screen.getByRole("button", { name: "Inside" });
  const overlay = document.querySelector(".inno-dialog-overlay") as HTMLElement;
  fireEvent.click(inside);
  expect(onClose).not.toHaveBeenCalled();
  // Dragging out from inside content onto the backdrop must not close the dialog.
  fireEvent.pointerDown(inside);
  fireEvent.click(overlay, { detail: 1 });
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.pointerDown(overlay);
  fireEvent.click(overlay, { detail: 1 });
  expect(onClose).toHaveBeenCalledOnce();
 });
 it("moves initial focus to [data-autofocus] without showing its tooltip", () => {
  render(
   <Dialog label="Modal" onClose={vi.fn()}>
    <Tooltip label="Close"><button type="button">Close</button></Tooltip>
    <input data-autofocus aria-label="Primary input" />
   </Dialog>,
  );
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Primary input" }));
  expect(screen.queryByRole("tooltip")).toBeNull();
 });
 it("shares DismissableLayer with nested Select: disables dialog pointer events, restores body pointer-events on unmount, and keeps Escape/backdrop scoped to the open Select", async () => {
  const onClose = vi.fn();
  function Harness({ open }: { open: boolean }) {
   const [dialogContainer, setDialogContainer] = useState<HTMLDivElement | null>(null);
   if (!open) return null;
   return (
    <Dialog label="Goal modal" onClose={onClose}>
     <div ref={setDialogContainer}>
      <Select defaultValue="skill">
       <SelectTrigger aria-label="Goal type"><SelectValue /></SelectTrigger>
       <SelectContent container={dialogContainer}>
        <SelectOption value="skill" label="Skill" />
        <SelectOption value="concept" label="Concept" />
       </SelectContent>
      </Select>
     </div>
    </Dialog>
   );
  }

  const { rerender } = render(<Harness open />);
  const dialog = screen.getByRole("dialog", { name: "Goal modal" });
  const overlay = document.querySelector(".inno-dialog-overlay") as HTMLElement;
  expect(document.body.style.pointerEvents).toBe("none");
  expect(dialog.style.pointerEvents).toBe("auto");

  // Open the nested Select. Because Dialog and Select share one DismissableLayer
  // instance, DialogContent drops to pointer-events: none while the listbox takes over.
  const trigger = screen.getByRole("combobox", { name: "Goal type" });
  fireEvent.keyDown(trigger, { key: "Enter" });
  const listbox = screen.getByRole("listbox");
  expect(dialog.style.pointerEvents).toBe("none");
  expect(listbox.style.pointerEvents).toBe("auto");

  // Escape must only dismiss the top-layer Select, never the underlying Dialog.
  fireEvent.keyDown(listbox, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(dialog.style.pointerEvents).toBe("auto");

  // Re-open the Select and click the dialog backdrop: only the Select closes.
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(screen.getByRole("listbox")).toBeTruthy();
  expect(dialog.style.pointerEvents).toBe("none");
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  fireEvent.pointerDown(overlay, { button: 0, pointerType: "mouse" });
  fireEvent.click(overlay, { detail: 1 });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(dialog.style.pointerEvents).toBe("auto");

  // Re-open the Select and unmount the Dialog directly while Select is still open.
  // Regression guard: body pointer-events must never get stuck at "none".
  fireEvent.keyDown(trigger, { key: "Enter" });
  expect(screen.getByRole("listbox")).toBeTruthy();
  rerender(<Harness open={false} />);
  expect(document.body.style.pointerEvents).not.toBe("none");
 });
});
describe("scoped Dialog", () => {
 it("renders in place with show() so CSS can anchor it to the surrounding panel", () => {
  const onClose = vi.fn();
  const { container } = render(<section data-testid="panel"><Dialog scoped label="Panel" onClose={onClose}><button>Confirm</button></Dialog></section>);
  const dialog = screen.getByRole("dialog", { name: "Panel" });
  expect(container.querySelector("[data-testid='panel']")?.contains(dialog)).toBe(true);
  expect(dialog.parentElement).not.toBe(document.body);
  expect(show).toHaveBeenCalledOnce();
  expect(showModal).not.toHaveBeenCalled();
  expect(dialog.getAttribute("tabindex")).toBe("-1");
  expect(dialog.classList.contains("inno-dialog")).toBe(true);
  expect(dialog.classList.contains("inno-dialog--scoped")).toBe(true);
 });
 it("mirrors showModal modality: outside content turns inert, the host panel stays interactive inside the dialog", () => {
  render(<><button>Outside</button><section data-testid="panel"><button>Panel trigger</button><Dialog scoped label="Panel" onClose={vi.fn()}><button>Confirm</button></Dialog></section></>);
  expect((screen.getByRole("button", { name: "Outside" }) as HTMLElement).inert).toBe(true);
  expect((screen.getByRole("button", { name: "Panel trigger" }) as HTMLElement).inert).toBe(true);
  expect((screen.getByRole("button", { name: "Confirm" }) as HTMLElement).inert).toBeFalsy();
 });
 it("restores outside inert states and the previous focus on close", () => {
  const open = <Dialog scoped label="Panel" onClose={vi.fn()}><button>Confirm</button></Dialog>;
  const triggerWithTooltip = <Tooltip label="Open settings"><button>Trigger</button></Tooltip>;
  const { unmount, rerender } = render(<>{triggerWithTooltip}</>);
  const trigger = screen.getByRole("button", { name: "Trigger" });
  act(() => trigger.focus());
  rerender(<>{triggerWithTooltip}{open}</>);
  expect((trigger as HTMLElement).inert).toBe(true);
  expect(document.activeElement?.textContent).toBe("Confirm");
  // Removing only the dialog runs the cleanup: inert states and focus return.
  rerender(<>{triggerWithTooltip}</>);
  expect((trigger as HTMLElement).inert).toBeFalsy();
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("tooltip")).toBeNull();
  unmount();
 });
 it("closes through Escape unless an unrelated dialog is already open", () => {
  const onClose = vi.fn();
  const { unmount } = render(<Dialog scoped label="Panel" onClose={onClose}><button>Confirm</button></Dialog>);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
  unmount();
  const blocked = vi.fn();
  render(<><dialog open><p>Other</p></dialog><Dialog scoped label="Panel" onClose={blocked}><button>Confirm</button></Dialog></>);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(blocked).not.toHaveBeenCalled();
 });
});
