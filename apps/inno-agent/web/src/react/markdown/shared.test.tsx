// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { MarkdownFullscreenDialog } from "./shared.js";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	delete document.documentElement.dataset.theme;
});

describe("shared fullscreen viewer", () => {
	it.each(["light", "dark"])("renders a centered modal sheet with macOS safe-area class in %s mode", (theme) => {
		document.documentElement.dataset.theme = theme;
		vi.stubGlobal("innoDesktop", {});
		vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		const onClose = vi.fn();
		const { unmount } = render(
			<MarkdownFullscreenDialog open title="Preview" closeLabel="Exit" size="content" onClose={onClose} actions={<button>Copy</button>}>
				<div>Content</div>
			</MarkdownFullscreenDialog>,
		);
		const dialog = screen.getByRole("dialog");
		const backdrop = dialog.parentElement;
		expect(backdrop?.className).toContain("inno-markdown-fullscreen-backdrop");
		expect(backdrop?.className).toContain("is-macos-window");
		expect(dialog.className).toContain("inno-markdown-fullscreen--content");
		expect(dialog.querySelector(".inno-markdown-fullscreen-titlebar")).toBeNull();
		expect(dialog.children[0].className).toContain("inno-markdown-fullscreen-header");
		expect(dialog.children[0].textContent).toContain("Copy");
		expect(document.body.style.overflow).toBe("hidden");
		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
		unmount();
		expect(document.body.style.overflow).toBe("");
	});

	it.each([
		{ platform: "MacIntel", desktop: undefined },
		{ platform: "Win32", desktop: {} },
	])("does not apply macOS safe-area class for $platform desktop=$desktop", ({ platform, desktop }) => {
		vi.stubGlobal("innoDesktop", desktop);
		vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
		render(<MarkdownFullscreenDialog open title="Preview" closeLabel="Exit" onClose={vi.fn()}>Content</MarkdownFullscreenDialog>);
		const dialog = screen.getByRole("dialog");
		expect(dialog.className).toContain("inno-markdown-fullscreen--wide");
		expect(dialog.parentElement?.className).not.toContain("is-macos-window");
	});

	it("closes on backdrop click only when pointerdown also started on the backdrop", () => {
		const onClose = vi.fn();
		render(<MarkdownFullscreenDialog open title="Preview" closeLabel="Exit" onClose={onClose}><div>Content</div></MarkdownFullscreenDialog>);
		const dialog = screen.getByRole("dialog");
		const backdrop = dialog.parentElement!;

		// Dragging selection from inside the dialog out onto the backdrop must not close.
		fireEvent.pointerDown(dialog);
		fireEvent.click(backdrop);
		expect(onClose).not.toHaveBeenCalled();

		// Direct backdrop click closes.
		fireEvent.pointerDown(backdrop);
		fireEvent.click(backdrop);
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("keeps the fullscreen backdrop z-index below portaled menus and tooltips", () => {
		const stylesDir = path.resolve(import.meta.dirname, "../../styles");
		const sharedTsx = readFileSync(path.resolve(import.meta.dirname, "shared.tsx"), "utf8");
		const overlaysCss = readFileSync(path.join(stylesDir, "ui-overlays.css"), "utf8");
		const fullscreenZ = Number(sharedTsx.match(/inno-markdown-fullscreen-backdrop[^\n"]*z-\[(\d+)\]/)?.[1]);
		const menuZ = Number(overlaysCss.match(/\.inno-ui-menu-content\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
		const tooltipZ = Number(overlaysCss.match(/\.inno-tooltip-content\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
		expect(fullscreenZ).toBeGreaterThan(0);
		expect(fullscreenZ).toBeLessThan(menuZ);
		expect(fullscreenZ).toBeLessThan(tooltipZ);
	});
});
