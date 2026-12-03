import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promptAlert, promptConfirm, PromptHost } from "./PromptHost.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }),
}));

describe("PromptHost", () => {
	afterEach(() => {
		cleanup();
	});

	it("resolves promptConfirm true on confirm and false on cancel/Escape", async () => {
		render(<PromptHost />);

		let first!: Promise<boolean>;
		act(() => {
			first = promptConfirm({ message: "Delete item?", confirmLabel: "Delete", danger: true });
		});
		expect(screen.getByRole("alertdialog")).toBeTruthy();
		expect(screen.getByRole("alertdialog").tagName).toBe("DIALOG");
		expect(screen.getByText("Delete item?")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(first).resolves.toBe(true);
		expect(screen.queryByRole("alertdialog")).toBeNull();

		let second!: Promise<boolean>;
		act(() => {
			second = promptConfirm({ message: "Replace draft?" });
		});
		expect(screen.getByRole("dialog")).toBeTruthy();
		fireEvent.keyDown(window, { key: "Escape" });
		await expect(second).resolves.toBe(false);
	});

	it("renders promptAlert and resolves on acknowledge", async () => {
		render(<PromptHost />);

		let done!: Promise<void>;
		act(() => {
			done = promptAlert({ message: "Export complete", variant: "success" });
		});
		expect(screen.getByRole("dialog")).toBeTruthy();
		expect(screen.getByText("Export complete")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "知道了" }));
		await expect(done).resolves.toBeUndefined();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("captures Escape before underlying dialogs and moves focus into the prompt", async () => {
		const outerEsc = vi.fn();
		window.addEventListener("keydown", outerEsc);
		try {
			render(<PromptHost />);
			let pending!: Promise<boolean>;
			act(() => {
				pending = promptConfirm({ message: "Proceed?" });
			});
			expect(document.activeElement?.tagName).toBe("BUTTON");
			fireEvent.keyDown(window, { key: "Escape" });
			await expect(pending).resolves.toBe(false);
			expect(outerEsc).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("keydown", outerEsc);
		}
	});
});
