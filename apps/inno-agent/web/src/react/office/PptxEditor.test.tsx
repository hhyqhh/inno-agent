import { createRef } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PptxEditor from "./PptxEditor.js";
import type { OfficeEditorHandle } from "./office-editor-handle.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";

const file = { path: "deck.pptx", name: "deck.pptx", format: "pptx", url: "/deck?workspaceId=owner" } as WorkspaceFileDetail;
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
async function setup() {
	vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(3) }));
	const ref = createRef<OfficeEditorHandle>();
	const ready = vi.fn(); const dirty = vi.fn(); const save = vi.fn();
	const mounted = render(<PptxEditor ref={ref} file={file} onReadyChange={ready} onInteract={dirty} onSaveRequest={save} />);
	const frame = screen.getByTitle("deck.pptx") as HTMLIFrameElement;
	const post = vi.spyOn(frame.contentWindow!, "postMessage");
	const message = async (data: unknown, source: MessageEventSource | null = frame.contentWindow, origin = window.location.origin) => {
		await act(async () => { window.dispatchEvent(new MessageEvent("message", { data, source, origin })); });
	};
	await message({ type: "pptist:ready" });
	expect(post).toHaveBeenCalledWith(expect.objectContaining({ type: "pptist:load" }), window.location.origin, expect.any(Array));
	return { ref, ready, dirty, save, message, post, mounted };
}
it("waits for completed import and accepts immediate changes only from its iframe", async () => {
	const { ready, dirty, message } = await setup();
	expect(ready).not.toHaveBeenCalledWith(true);
	await message({ type: "pptist:loaded", slideCount: 26 });
	expect(ready).toHaveBeenCalledWith(true);
	await message({ type: "pptist:change" }, window);
	await message({ type: "pptist:change" }, null, "https://other.example");
	expect(dirty).not.toHaveBeenCalled();
	await message({ type: "pptist:change" });
	expect(dirty).toHaveBeenCalledOnce();
});
it("does not let a late timed-out export satisfy the next save", async () => {
	const { ref, message, post } = await setup();
	await message({ type: "pptist:loaded", slideCount: 26 });
	vi.useFakeTimers();
	const first = ref.current!.exportBytes().catch((error) => error);
	const firstId = (post.mock.calls.at(-1)![0] as { requestId: number }).requestId;
	await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
	expect(await first).toBeInstanceOf(Error);
	const second = ref.current!.exportBytes();
	const secondId = (post.mock.calls.at(-1)![0] as { requestId: number }).requestId;
	await message({ type: "pptist:exported", requestId: firstId, buffer: new Uint8Array([1]).buffer });
	await message({ type: "pptist:exported", requestId: secondId, buffer: new Uint8Array([2]).buffer });
	expect(await second).toEqual(new Uint8Array([2]));
});
it("settles a pending save when the editor is unmounted", async () => {
	const { ref, message, mounted } = await setup();
	await message({ type: "pptist:loaded", slideCount: 26 });
	const saved = ref.current!.exportBytes().catch((error) => error);
	mounted.unmount();
	expect(await saved).toBeInstanceOf(Error);
});

it("routes save shortcuts only from the bound PPT iframe", async () => {
    const { save, message } = await setup();
    await message({ type: "pptist:save-request" }, window);
    await message({ type: "pptist:save-request" }, null, "https://other.example");
    expect(save).not.toHaveBeenCalled();
    await message({ type: "pptist:save-request" });
    expect(save).toHaveBeenCalledOnce();
});

it("applies sandbox attributes on the PPT editor iframe", async () => {
    await setup();
    const frame = screen.getByTitle("deck.pptx") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
});

it.each(["bridge", "empty", "timeout"])("finishes a failed %s import once and ignores late messages", async (mode) => {
	vi.useFakeTimers();
	const { message, ready, dirty } = await setup();
	if (mode === "bridge") await message({ type: "pptist:error", error: "invalid archive" });
	else if (mode === "empty") await message({ type: "pptist:loaded", slideCount: 0 });
	else await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
	const error = screen.getByRole("alert").textContent;
	if (mode === "empty") expect(error).toMatch(/没有幻灯片|no slides/i);
	if (mode === "bridge") expect(error).toBe("invalid archive");
	await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
	expect(screen.getByRole("alert").textContent).toBe(error);
	await message({ type: "pptist:loaded", slideCount: 2 });
	await message({ type: "pptist:change" });
	expect(ready).not.toHaveBeenCalledWith(true);
	expect(dirty).not.toHaveBeenCalled();
});

it("keeps the original fetch error past the import deadline", async () => {
	vi.useFakeTimers();
	vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("download failed")));
	render(<PptxEditor file={file} />);
	const frame = screen.getByTitle(file.name) as HTMLIFrameElement;
	await act(async () => {
		window.dispatchEvent(new MessageEvent("message", {
			data: { type: "pptist:ready" }, source: frame.contentWindow, origin: window.location.origin,
		}));
	});
	expect(screen.getByRole("alert").textContent).toBe("download failed");
	await act(async () => { await vi.advanceTimersByTimeAsync(90_000); });
	expect(screen.getByRole("alert").textContent).toBe("download failed");
});

it("cancels the import timer on unmount", async () => {
	vi.useFakeTimers();
	const { mounted } = await setup();
	const before = vi.getTimerCount();
	mounted.unmount();
	expect(vi.getTimerCount()).toBeLessThan(before);
});

it("keeps the editor ready after a correlated export error", async () => {
	const { message, ref, post, ready } = await setup();
	await message({ type: "pptist:loaded", slideCount: 1 });
	const failed = ref.current!.exportBytes().catch(err => err);
	const requestId = (post.mock.calls.at(-1)![0] as { requestId: number }).requestId;
	await message({ type: "pptist:error", requestId, error: "cannot export" });
	expect(await failed).toMatchObject({ message: "cannot export" });
	expect(ready).toHaveBeenLastCalledWith(true);
	const retried = ref.current!.exportBytes();
	await message({ type: "pptist:exported", requestId: requestId + 1, buffer: new Uint8Array([2]).buffer });
	expect(await retried).toEqual(new Uint8Array([2]));
});

it("surfaces post-import pptist:error messages without a requestId", async () => {
	const { message } = await setup();
	await message({ type: "pptist:loaded", slideCount: 1 });
	await message({ type: "pptist:error", error: "runtime slide error" });
	expect(screen.getByRole("alert").textContent).toBe("runtime slide error");
});
