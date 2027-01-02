// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import {
	WorkspaceFileBar,
	WorkspaceFileBarLeadingContext,
	type WorkspaceFileBarLeadingEntry,
} from "../WorkspaceFileBar.js";
import { HtmlPreview } from "./WorkspacePreviewPanes.js";

vi.mock("react-i18next", () => {
	const t = (_key: string, fallback?: string) => (typeof fallback === "string" ? fallback : _key);
	return { useTranslation: () => ({ t }) };
});

function makeHtmlFile(name: string, content: string): WorkspaceFileDetail {
	return {
		name,
		path: name,
		kind: "html",
		mimeType: "text/html",
		size: content.length,
		updatedAt: "2026-12-30T00:00:00.000Z",
		content,
	};
}

function HostedHtmlPreview({ file }: { file: WorkspaceFileDetail }) {
	const [leading, setLeading] = useState<WorkspaceFileBarLeadingEntry>(null);
	return (
		<div className="flex h-full flex-col">
			<WorkspaceFileBar name={file.name} path={file.path} leading={leading?.node} />
			<WorkspaceFileBarLeadingContext.Provider value={setLeading}>
				<HtmlPreview file={file} />
			</WorkspaceFileBarLeadingContext.Provider>
		</div>
	);
}

describe("HtmlPreview mode switcher", () => {
	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
	});

	it("mounts the preview mode dropdown into WorkspaceFileBar without a stacked banner and toggles sandbox scripts", async () => {
		const scripted = makeHtmlFile("index.html", "<html><body><script>window.x=1</script></body></html>");
		const { container } = render(<HostedHtmlPreview file={scripted} />);

		const fileBar = container.querySelector<HTMLElement>(".inno-workspace-filebar")!;
		expect(fileBar).toBeTruthy();
		// No secondary banner below the shared file bar.
		expect(container.querySelector(".inno-doc-standalone-bar")).toBeNull();

		const iframe = () => screen.getByTitle("index.html");
		expect(iframe().getAttribute("sandbox")).toBe("");

		const trigger = within(fileBar).getByRole("button", { name: "切换为交互预览" });
		expect(trigger.textContent).toContain("安全预览");

		fireEvent.pointerDown(trigger);
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /交互预览/ }));

		expect(iframe().getAttribute("sandbox")).toBe("allow-scripts");
		const activeTrigger = within(fileBar).getByRole("button", { name: "切换回安全预览" });
		expect(activeTrigger.textContent).toContain("交互预览");

		fireEvent.pointerDown(activeTrigger);
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /安全预览/ }));
		expect(iframe().getAttribute("sandbox")).toBe("");
	});

	it("clears the file bar switcher when switching to a static HTML file and resets scripts on file change", async () => {
		const scriptedA = makeHtmlFile("a.html", "<html><body><script>1</script></body></html>");
		const scriptedB = makeHtmlFile("b.html", "<html><body><script>2</script></body></html>");
		const staticFile = makeHtmlFile("static.html", "<html><body><h1>Hello</h1></body></html>");

		const { container, rerender } = render(<HostedHtmlPreview file={scriptedA} />);
		const fileBar = container.querySelector<HTMLElement>(".inno-workspace-filebar")!;

		fireEvent.pointerDown(within(fileBar).getByRole("button", { name: "切换为交互预览" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /交互预览/ }));
		expect(screen.getByTitle("a.html").getAttribute("sandbox")).toBe("allow-scripts");

		// Switching to another scripted HTML resets to safe sandboxed mode.
		rerender(<HostedHtmlPreview file={scriptedB} />);
		expect(screen.getByTitle("b.html").getAttribute("sandbox")).toBe("");
		expect(within(fileBar).getByRole("button", { name: "切换为交互预览" })).toBeTruthy();

		// Switching to a static HTML file removes the switcher completely.
		rerender(<HostedHtmlPreview file={staticFile} />);
		expect(within(fileBar).queryByRole("button")).toBeNull();
		expect(screen.getByTitle("static.html").getAttribute("sandbox")).toBe("");
	});

	it("falls back to a standalone bar when rendered outside WorkspaceFileBar", () => {
		const scripted = makeHtmlFile("standalone.html", "<html><body><button onclick=\"x()\">Go</button></body></html>");
		const { container } = render(<HtmlPreview file={scripted} />);

		const standaloneBar = container.querySelector<HTMLElement>(".inno-doc-standalone-bar")!;
		expect(standaloneBar).toBeTruthy();
		expect(within(standaloneBar).getByRole("button", { name: "切换为交互预览" })).toBeTruthy();
	});

	it("revokes the script opt-in when the same path is replaced by equal-length content", async () => {
		const before = makeHtmlFile("same.html", "<script>window.x=1</script>");
		const after = makeHtmlFile("same.html", "<script>window.x=2</script>");
		const { rerender } = render(<HostedHtmlPreview file={before} />);
		fireEvent.pointerDown(screen.getByRole("button", { name: "切换为交互预览" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /交互预览/ }));
		expect(screen.getByTitle("same.html").getAttribute("sandbox")).toBe("allow-scripts");

		rerender(<HostedHtmlPreview file={after} />);
		expect(screen.getByTitle("same.html").getAttribute("sandbox")).toBe("");
		rerender(<HostedHtmlPreview file={before} />);
		expect(screen.getByTitle("same.html").getAttribute("sandbox")).toBe("");
	});
});
