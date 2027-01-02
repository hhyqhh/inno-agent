// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const savePermissionMode = vi.fn().mockResolvedValue(undefined);
let currentMode: "default" | "auto" | "yolo" = "default";
let currentEnabled = true;

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

vi.mock("../../stores/settings-store.js", () => ({
	useSettingsStore: Object.assign(
		(selector: (state: unknown) => unknown) =>
			selector({
				settings: { plugins: { permissionSystem: { enabled: currentEnabled, mode: currentMode } } },
				isSavingPermissionMode: false,
			}),
		{
			getState: () => ({ savePermissionMode }),
		},
	),
}));

import { PermissionModeControl } from "./PermissionModeControl.js";

beforeEach(() => {
	currentMode = "default";
	currentEnabled = true;
	savePermissionMode.mockClear();
});

afterEach(cleanup);

describe("PermissionModeControl", () => {
	it("renders header, global scope label, three radio modes, and guard note", () => {
		render(<PermissionModeControl variant="pill" />);
		fireEvent.click(screen.getByRole("button", { name: /settings\.permissions\.title/ }));

		expect(screen.getByText("settings.permissions.title")).toBeTruthy();
		expect(screen.getByText("全局生效")).toBeTruthy();
		expect(screen.getByText("settings.permissions.denyFloorNote")).toBeTruthy();

		const radios = screen.getAllByRole("radio");
		expect(radios).toHaveLength(3);
		expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
		expect(radios[1]?.getAttribute("aria-checked")).toBe("false");
		expect(radios[2]?.getAttribute("aria-checked")).toBe("false");
	});

	it("switches directly to auto-approve without risk dialog", () => {
		render(<PermissionModeControl variant="pill" />);
		fireEvent.click(screen.getByRole("button", { name: /settings\.permissions\.title/ }));
		fireEvent.click(screen.getAllByRole("radio")[1]!);

		expect(savePermissionMode).toHaveBeenCalledWith("auto");
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});

	it("requires explicit risk confirmation before switching to yolo mode", () => {
		render(<PermissionModeControl variant="pill" />);
		fireEvent.click(screen.getByRole("button", { name: /settings\.permissions\.title/ }));
		fireEvent.click(screen.getAllByRole("radio")[2]!);

		expect(savePermissionMode).not.toHaveBeenCalled();
		expect(screen.getByRole("alertdialog")).toBeTruthy();

		const confirmButton = screen.getByRole("button", { name: "settings.permissions.risk.confirm" }) as HTMLButtonElement;
		expect(confirmButton.disabled).toBe(true);

		fireEvent.click(screen.getByRole("checkbox"));
		expect(confirmButton.disabled).toBe(false);

		fireEvent.click(confirmButton);
		expect(savePermissionMode).toHaveBeenCalledWith("yolo");
	});

	it("supports arrow/home/end keyboard navigation across radio items", () => {
		render(<PermissionModeControl variant="inline" />);
		fireEvent.click(screen.getByRole("button", { name: /settings\.permissions\.title/ }));

		const group = screen.getByRole("radiogroup");
		const radios = screen.getAllByRole("radio");
		radios[0]?.focus();
		fireEvent.keyDown(group, { key: "ArrowDown" });
		expect(document.activeElement).toBe(radios[1]);

		fireEvent.keyDown(group, { key: "End" });
		expect(document.activeElement).toBe(radios[2]);

		fireEvent.keyDown(group, { key: "Home" });
		expect(document.activeElement).toBe(radios[0]);
	});

	it("hides the control when the permission system plugin is disabled", () => {
		currentEnabled = false;
		const { container } = render(<PermissionModeControl variant="pill" />);
		expect(container.innerHTML).toBe("");
	});
});
