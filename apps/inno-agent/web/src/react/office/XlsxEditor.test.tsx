import { createRef, forwardRef } from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import XlsxEditor from "./XlsxEditor.js";
import type { OfficeEditorHandle } from "./office-editor-handle.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";

const mocks = vi.hoisted(() => ({
	initWorkbook: vi.fn(async () => undefined),
	initXlsx: vi.fn(async () => undefined),
	toXlsx: vi.fn(() => new Uint8Array([7, 8])),
	flushSendQueue: vi.fn(() => new Uint8Array(0)),
	free: vi.fn(),
	fromXlsx: vi.fn(),
	lastThemeVariables: undefined as unknown,
}));

vi.mock("@ironcalc/workbook", () => ({
	darkThemeVariables: { __dark: true },
	init: mocks.initWorkbook,
	IronCalc: forwardRef(function MockIronCalc(props: any, _ref) {
		mocks.lastThemeVariables = props.themeVariables;
		return <div data-testid="ironcalc-workbook" />;
	}),
}));
vi.mock("@ironcalc/wasm-xlsx", () => ({
	default: mocks.initXlsx,
	Model: {
		fromXlsx: (...args: unknown[]) => mocks.fromXlsx(...args),
	},
}));

const file = { name: "budget.xlsx", path: "budget.xlsx", format: "xlsx", url: "/budget" } as WorkspaceFileDetail;

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	mocks.flushSendQueue.mockImplementation(() => new Uint8Array(0));
	mocks.toXlsx.mockImplementation(() => new Uint8Array([7, 8]));
});

it("loads xlsx via IronCalc WASM, tracks mutations via flushSendQueue, exports toXlsx(), and frees model on unmount", async () => {
	const original = new Uint8Array([4, 5, 6]);
	vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => original.buffer.slice(0) })));
	mocks.fromXlsx.mockReturnValue({
		flushSendQueue: mocks.flushSendQueue,
		toXlsx: mocks.toXlsx,
		free: mocks.free,
	});

	const ref = createRef<OfficeEditorHandle>();
	const ready = vi.fn();
	const dirty = vi.fn();

	const mounted = render(<XlsxEditor ref={ref} file={file} onReadyChange={ready} onInteract={dirty} />);
	await waitFor(() => expect(ready).toHaveBeenCalledWith(true));
	expect(mocks.fromXlsx).toHaveBeenCalledWith(original, "budget.xlsx", "en", expect.any(String), "en");

	// Empty queue on pointer/key gesture does not dirty the session.
	const viewport = mounted.container.querySelector("[data-xlsx-viewport]")!;
	fireEvent.pointerUp(viewport);
	expect(dirty).not.toHaveBeenCalled();

	// Non-empty diff queue marks the session dirty.
	mocks.flushSendQueue.mockReturnValueOnce(new Uint8Array([1, 2]));
	fireEvent.keyUp(viewport);
	expect(dirty).toHaveBeenCalledOnce();

	expect(ref.current!.getSourceBytes()).toEqual(original);
	expect(await ref.current!.exportBytes()).toEqual(new Uint8Array([7, 8]));

	mounted.unmount();
	// Model disposal is deferred one microtask so <IronCalc> finishes unmounting first.
	expect(mocks.free).not.toHaveBeenCalled();
	await Promise.resolve();
	expect(mocks.free).toHaveBeenCalledOnce();
});

it("retains workbook loading failures", async () => {
	vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404 })));
	const mounted = render(<XlsxEditor file={file} />);
	expect((await mounted.findByRole("alert")).textContent).toContain("404");
});
