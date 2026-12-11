import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopCloseConfirmModal } from "./DesktopCloseConfirmModal.js";
import { settingsStore } from "../stores/settings-store.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

describe("DesktopCloseConfirmModal", () => {
	let closeListener: (() => void) | null = null;
	const respondCloseRequest = vi.fn();

	beforeEach(() => {
		closeListener = null;
		respondCloseRequest.mockReset();
		vi.spyOn(settingsStore, "load").mockResolvedValue();
		vi.stubGlobal("innoDesktop", {
			onCloseRequest: (callback: () => void) => {
				closeListener = callback;
				return () => { closeListener = null; };
			},
			respondCloseRequest,
		});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("opens on Electron close request and submits hide with remember flag", () => {
		render(<DesktopCloseConfirmModal />);
		expect(screen.queryByRole("dialog")).toBeNull();

		act(() => { closeListener?.(); });
		expect(screen.getByRole("dialog", { name: "desktop.closeDialog.title" })).toBeTruthy();

		fireEvent.click(screen.getByRole("checkbox"));
		fireEvent.click(screen.getByRole("button", { name: "desktop.closeDialog.buttons.hide" }));

		expect(respondCloseRequest).toHaveBeenCalledWith("hide", true);
		expect(settingsStore.load).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("submits quit and supports Escape cancellation", () => {
		render(<DesktopCloseConfirmModal />);

		act(() => { closeListener?.(); });
		fireEvent.click(screen.getByRole("button", { name: "desktop.closeDialog.buttons.quit" }));
		expect(respondCloseRequest).toHaveBeenCalledWith("quit", false);

		act(() => { closeListener?.(); });
		fireEvent.keyDown(window, { key: "Escape" });
		expect(respondCloseRequest).toHaveBeenCalledWith("cancel", false);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("waits for an async respondCloseRequest to settle before reloading settings", async () => {
		let finishSave!: () => void;
		respondCloseRequest.mockImplementationOnce(() => new Promise<void>((resolve) => { finishSave = resolve; }));
		render(<DesktopCloseConfirmModal />);

		act(() => { closeListener?.(); });
		fireEvent.click(screen.getByRole("checkbox"));
		fireEvent.click(screen.getByRole("button", { name: "desktop.closeDialog.buttons.hide" }));

		expect(settingsStore.load).not.toHaveBeenCalled();
		finishSave();
		await act(async () => { await Promise.resolve(); });
		expect(settingsStore.load).toHaveBeenCalledOnce();
	});
});
