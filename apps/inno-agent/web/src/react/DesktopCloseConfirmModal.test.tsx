import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopCloseConfirmModal } from "./DesktopCloseConfirmModal.js";
import { useSettingsStore } from "../stores/settings-store.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

describe("DesktopCloseConfirmModal", () => {
	let closeListener: (() => void) | null = null;
	const respondCloseRequest = vi.fn();
	const loadSettings = vi.fn(async () => undefined);

	beforeEach(() => {
		closeListener = null;
		respondCloseRequest.mockReset();
		loadSettings.mockReset();
		useSettingsStore.setState(useSettingsStore.getInitialState(), true);
		useSettingsStore.setState({ load: loadSettings });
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
		useSettingsStore.setState(useSettingsStore.getInitialState(), true);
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
		expect(loadSettings).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("submits quit after selecting the quit option and supports Escape cancellation", () => {
		render(<DesktopCloseConfirmModal />);

		act(() => { closeListener?.(); });
		fireEvent.click(screen.getByRole("radio", { name: /desktop\.closeDialog\.buttons\.quit/ }));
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

		expect(loadSettings).not.toHaveBeenCalled();
		finishSave();
		await act(async () => { await Promise.resolve(); });
		expect(loadSettings).toHaveBeenCalledOnce();
	});
});
