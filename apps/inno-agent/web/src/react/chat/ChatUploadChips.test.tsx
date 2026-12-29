// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PendingUpload } from "./composer-utils.js";
import { ChatUploadChips } from "./ChatUploadChips.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? "" }),
}));

afterEach(cleanup);

function workspaceUpload(id: number, path: string): PendingUpload {
	return {
		id,
		fileName: path.split("/").pop() ?? path,
		path,
		source: "workspace",
		status: "ready",
		pct: 100,
	};
}

function chipFor(name: string): HTMLElement {
	const chip = screen.getByText(name).closest(".inno-upload-chip");
	expect(chip).not.toBeNull();
	return chip as HTMLElement;
}

describe("ChatUploadChips", () => {
	it("does not transfer a removed drag opacity to the next chip", () => {
		const transfer = {
			setData: vi.fn(),
			setDragImage: vi.fn(),
			effectAllowed: "",
		};
		const first = workspaceUpload(1, "first.pdf");
		const second = workspaceUpload(2, "second.pdf");
		const props = {
			onRemove: vi.fn(),
			uploads: [first, second],
		};
		const { rerender } = render(<ChatUploadChips {...props} />);

		const firstChip = chipFor("first");
		fireEvent.dragStart(firstChip, { dataTransfer: transfer });
		expect(firstChip.className).toContain("is-dragging");

		// Dropping onto a smart bubble can unmount the source before its native
		// dragend event fires. The remaining chip must stay fully visible.
		rerender(<ChatUploadChips {...props} uploads={[second]} />);
		expect(chipFor("second").className).not.toContain("is-dragging");
	});

	it("clears drag opacity when the window finishes the drag", () => {
		const transfer = {
			setData: vi.fn(),
			setDragImage: vi.fn(),
			effectAllowed: "",
		};
		const file = workspaceUpload(3, "file.pdf");
		render(<ChatUploadChips uploads={[file]} onRemove={vi.fn()} />);

		const chip = chipFor("file");
		fireEvent.dragStart(chip, { dataTransfer: transfer });
		fireEvent(window, new Event("dragend"));
		expect(chip.className).not.toContain("is-dragging");
	});

	it("downloads active document local uploads (.html/.svg) instead of opening a same-origin blob tab", () => {
		const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
		const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/test-id");
		const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		try {
			const htmlFile = new File(["<script>alert(1)</script>"], "xss-page.html", { type: "text/html" });
			const svgFile = new File(["<svg onload='alert(1)'/>"], "xss-icon.svg", { type: "image/svg+xml" });
			const pngFile = new File([new Uint8Array([1, 2, 3])], "safe-photo.png", { type: "image/png" });
			const uploads: PendingUpload[] = [
				{ id: 10, fileName: "xss-page.html", path: "xss-page.html", source: "local", status: "ready", pct: 100, file: htmlFile },
				{ id: 11, fileName: "xss-icon.svg", path: "xss-icon.svg", source: "local", status: "ready", pct: 100, file: svgFile },
				{ id: 12, fileName: "safe-photo.png", path: "safe-photo.png", source: "local", status: "ready", pct: 100, file: pngFile },
			];
			render(<ChatUploadChips uploads={uploads} onRemove={vi.fn()} />);

			fireEvent.click(chipFor("xss-page"));
			fireEvent.click(chipFor("xss-icon"));
			expect(openSpy).not.toHaveBeenCalled();
			expect(clickSpy).toHaveBeenCalledTimes(2);

			fireEvent.click(chipFor("safe-photo"));
			expect(openSpy).toHaveBeenCalledTimes(1);
			expect(openSpy).toHaveBeenCalledWith("blob:http://localhost/test-id", "_blank", "noopener");
		} finally {
			openSpy.mockRestore();
			createUrlSpy.mockRestore();
			revokeSpy.mockRestore();
			clickSpy.mockRestore();
		}
	});
});
