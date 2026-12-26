import { forwardRef, memo, useImperativeHandle, useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { WorkspaceBrowser } from "./WorkspaceBrowser.js";
import { InnoDndProvider } from "./ui/dnd-backend.js";
import { previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import type { WorkspaceFileDetail } from "../types/workspace.js";
const officeEditorRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("@earendil-works/pi-web-ui", () => ({}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, fallback?: string) => fallback || key }) }));
vi.mock("./office/OfficeEditorSession.js", () => ({ OfficeEditorSession: memo(forwardRef(function Fake({ file, active }: any, ref) {
	officeEditorRenders.count += 1;
	const [draft, setDraft] = useState("");
	useImperativeHandle(ref, () => ({ requestCloseTab: () => draft !== "" }), [draft]);
	return <input data-active={active} aria-label={file.path} value={draft} onChange={(event) => setDraft(event.target.value)} />;
})) }));
vi.mock("./office/XlsxPreview.js", () => ({ default: () => <div>Workbook preview</div> }));
function Browser() { return <WorkspaceBrowser variant="preview" />; }
afterEach(() => {
	cleanup();
	useWorkspaceStore.getState().clearWordEditCloseGuard();
	useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
it("keeps distinct mounted drafts when editing a second file and switching back", async () => {
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	const files = ["first.xlsx", "second.xlsx"].map((path) => ({ path, name: path, format: "xlsx", kind: "office", url: "/file", size: 1, updatedAt: "now" } as WorkspaceFileDetail));
	const tabs = files.map((file) => ({ path: file.path, name: file.name, workspaceId: "owner", file, isLoading: false, isEditing: false, editBuffer: "", isSaving: false, error: "", requestId: 0 }));
	const keys = tabs.map(previewTabKey);
	useWorkspaceStore.setState({
		activeWorkspaceId: "owner",
		streamingPreview: null,
		previewTabs: tabs,
		activePreviewPath: keys[0],
		loadTree: vi.fn(async () => undefined),
	});
	render(<InnoDndProvider><Browser /></InnoDndProvider>);
	fireEvent.click(screen.getByRole("button", { name: "Edit" }));
	fireEvent.change(screen.getByLabelText("first.xlsx"), { target: { value: "retained first draft" } });
	act(() => useWorkspaceStore.getState().activatePreview(keys[1]));
	fireEvent.click(screen.getByRole("button", { name: "Edit" }));
	fireEvent.change(screen.getByLabelText("second.xlsx"), { target: { value: "second draft" } });
	act(() => useWorkspaceStore.getState().activatePreview(keys[0]));
	expect((screen.getByLabelText("first.xlsx") as HTMLInputElement).value).toBe("retained first draft");
	expect((screen.getByLabelText("second.xlsx") as HTMLInputElement).value).toBe("second draft");
	act(() => useWorkspaceStore.getState().closePreview(keys[0]));
	expect(useWorkspaceStore.getState().previewTabs).toHaveLength(2);
});

it("does not re-render mounted preview-pane editors on session switches or file-tree updates", () => {
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
	vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
	const file = { path: "budget.xlsx", name: "budget.xlsx", format: "xlsx", kind: "office", url: "/file", size: 1, updatedAt: "now" } as WorkspaceFileDetail;
	const tab = { path: file.path, name: file.name, workspaceId: "owner", file, isLoading: false, isEditing: false, editBuffer: "", isSaving: false, error: "", requestId: 0 };
	useWorkspaceStore.setState({
		activeWorkspaceId: "owner",
		streamingPreview: null,
		previewTabs: [tab],
		activePreviewPath: previewTabKey(tab),
		loadTree: vi.fn(async () => undefined),
	});
	render(<InnoDndProvider><Browser /></InnoDndProvider>);
	fireEvent.click(screen.getByRole("button", { name: "Edit" }));
	expect(screen.getByLabelText("budget.xlsx")).toBeTruthy();

	const rendersAfterOpen = officeEditorRenders.count;
	act(() => {
		useSessionsStore.setState({ currentSessionId: "session-b.jsonl" });
		useWorkspaceStore.setState({ isLoadingTree: true });
		useWorkspaceStore.setState({
			isLoadingTree: false,
			tree: { root: "/ws", name: "root", path: "", type: "directory", children: [] },
		});
	});
	expect(officeEditorRenders.count).toBe(rendersAfterOpen);
});
