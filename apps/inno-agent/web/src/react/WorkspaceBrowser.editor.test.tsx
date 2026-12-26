import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { getActivePreviewTab, useWorkspaceStore, type WorkspacePreviewTab } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { WorkspaceBrowser } from "./WorkspaceBrowser.js";
import { InnoDndProvider } from "./ui/dnd-backend.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";

vi.mock("@earendil-works/pi-web-ui", () => ({}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }) }));

function Browser() {
	return <WorkspaceBrowser variant="preview" />;
}

function editingTab(path: string): WorkspacePreviewTab {
	return {
		path, name: path, isLoading: false, isEditing: true, isSaving: false, error: "", requestId: 1,
		editBuffer: `draft ${path}`,
		file: { path, name: path, kind: "text", mimeType: "text/plain", size: 10, updatedAt: "now", content: `original ${path}` },
	};
}

describe("Workspace preview editor isolation", () => {
	beforeEach(() => {
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
		// jsdom has no text layout; CodeMirror's measurement pass needs these APIs.
		Object.defineProperties(Range.prototype, {
			getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
			getClientRects: { configurable: true, value: () => [] },
		});
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		useWorkspaceStore.setState({
			previewTabs: [editingTab("a.ts"), editingTab("b.ts")],
			activePreviewPath: "a.ts",
			streamingPreview: null,
			error: "",
			isLoadingTree: false,
			activeWorkspaceId: null,
			loadTree: vi.fn(async () => undefined),
		});
		useSessionsStore.setState({ currentSessionId: null });
		useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
	});

	afterEach(() => {
		cleanup();
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		delete document.documentElement.dataset.theme;
		Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
		Reflect.deleteProperty(Range.prototype, "getClientRects");
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it.each(["light", "dark"])("does not undo into another file's content in the %s theme", async (theme) => {
		document.documentElement.dataset.theme = theme;
		const { container } = render(<InnoDndProvider><Browser /></InnoDndProvider>);
		const editor = () => EditorView.findFromDOM(container.querySelector(".cm-editor")! as HTMLElement)!;
		await waitFor(() => expect(container.querySelector(".cm-editor")).toBeTruthy());
		await waitFor(() => expect(editor().state.doc.toString()).toBe("draft a.ts"));
		act(() => editor().dispatch({ changes: { from: 0, to: editor().state.doc.length, insert: "edited a.ts" } }));
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("edited a.ts");
		act(() => useWorkspaceStore.getState().activatePreview("b.ts"));
		await waitFor(() => expect(editor().state.doc.toString()).toBe("draft b.ts"));
		let didUndo = false;
		act(() => { didUndo = undo(editor()); });
		expect(didUndo).toBe(false);
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("draft b.ts");
		act(() => editor().dispatch({ changes: { from: 0, to: editor().state.doc.length, insert: "edited b.ts" } }));
		act(() => { didUndo = undo(editor()); });
		expect(didUndo).toBe(true);
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("draft b.ts");
		act(() => useWorkspaceStore.getState().activatePreview("a.ts"));
		await waitFor(() => expect(editor().state.doc.toString()).toBe("edited a.ts"));
	});
});
