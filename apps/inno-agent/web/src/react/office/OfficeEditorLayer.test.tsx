import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OfficeEditorLayer } from "./OfficeEditorLayer.js";

afterEach(() => vi.unstubAllGlobals());

it("pins the last positive viewport without measuring the newly opened start page", () => {
	let report!: (width: number, height: number) => void;
	const disconnect = vi.fn();
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: (entries: { contentRect: { width: number; height: number } }[]) => void) {
			report = (width, height) => callback([{ contentRect: { width, height } }]);
		}
		observe() {}
		disconnect = disconnect;
	});
	const view = render(<OfficeEditorLayer active>Editor</OfficeEditorLayer>);
	const layer = view.container.firstElementChild as HTMLElement;
	const read = vi.fn();
	Object.defineProperties(layer, { clientWidth: { get: read }, clientHeight: { get: read } });
	report(523.5, 720);
	report(0, 0);
	view.rerender(<OfficeEditorLayer active={false}>Editor</OfficeEditorLayer>);
	expect(disconnect).toHaveBeenCalledOnce();
	expect(read).not.toHaveBeenCalled();
	expect(layer.style.width).toBe("523.5px");
	expect(layer.style.height).toBe("720px");
	view.unmount();
});

it("keeps a hidden editor at its last size until reactivation without losing its draft", () => {
	const editor = (active: boolean) => <OfficeEditorLayer active={active}><textarea defaultValue="draft" /></OfficeEditorLayer>;
	const view = render(editor(true));
	const layer = view.container.firstElementChild as HTMLElement;
	const draft = layer.firstElementChild as HTMLTextAreaElement;
	draft.value = "unsaved";
	Object.defineProperties(layer, { clientWidth: { value: 540 }, clientHeight: { value: 700 } });
	view.rerender(editor(false));
	expect(layer.hasAttribute("inert")).toBe(true);
	expect(layer.style.width).toBe("540px");
	expect(layer.style.height).toBe("700px");
	view.rerender(editor(true));
	expect(layer.style.width).toBe("");
	expect(layer.style.height).toBe("");
	expect(layer.firstElementChild).toBe(draft);
	expect(draft.value).toBe("unsaved");
	view.unmount();
});
