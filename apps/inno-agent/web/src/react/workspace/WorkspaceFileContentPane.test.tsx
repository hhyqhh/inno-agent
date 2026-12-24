import { useMemo } from "react";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceStore, previewTabKey } from "../../stores/workspace-store.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { useWorkspaceFileBarLeading } from "../WorkspaceFileBar.js";
import { FileContentPane } from "./WorkspaceFileContentPane.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (_key: string, fallback?: string) => (typeof fallback === "string" ? fallback : _key) }),
}));

vi.mock("../WorkspaceStartPage.js", () => ({
	WorkspaceStartPage: () => <div>Start Page</div>,
}));

vi.mock("../WorkspaceOpenWithMenu.js", () => ({
	WorkspaceOpenWithMenu: () => null,
}));

vi.mock("../terminal/RunButton.js", () => ({
	RunButton: () => null,
}));

vi.mock("./WorkspacePreviewPanes.js", () => ({
	CodeEditorPane: () => null,
	MarkdownEditorPane: () => null,
	StreamingPreviewPane: () => null,
	Preview: ({ file }: { file: { name: string } }) => {
		const leading = useMemo(() => <button type="button">极速预览</button>, []);
		useWorkspaceFileBarLeading(leading);
		return <div>Preview: {file.name}</div>;
	},
}));

describe("FileContentPane leading preview control", () => {
	beforeEach(() => {
		workspaceStore.previewTabs = [];
		workspaceStore.activePreviewPath = null;
		workspaceStore.streamingPreview = null;
		workspaceStore.error = "";
	});

	afterEach(() => {
		cleanup();
		workspaceStore.previewTabs = [];
		workspaceStore.activePreviewPath = null;
		workspaceStore.streamingPreview = null;
		vi.restoreAllMocks();
	});

	it("keeps the preview mode dropdown after switching to the start page and returning to a document", () => {
		const docFile = {
			name: "plan.docx",
			path: "plan.docx",
			kind: "office" as const,
			format: "docx" as const,
			mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			size: 128,
			updatedAt: "now",
			url: "/file/plan.docx",
			previewUrl: "/preview/plan.docx",
		};
		workspaceStore.previewTabs = [{
			path: docFile.path,
			name: docFile.name,
			workspaceId: null,
			file: docFile,
			isLoading: false,
			isEditing: false,
			editBuffer: "",
			isSaving: false,
			error: "",
			requestId: 1,
		}];
		const docKey = previewTabKey(workspaceStore.previewTabs[0]);
		workspaceStore.activePreviewPath = docKey;

		render(
			<FileContentPane
				sidebarOpen={false}
				wordEditing={null}
				onEditWord={vi.fn()}
				officeEditingActive={false}
				onEditOffice={vi.fn()}
			/>,
		);

		expect(screen.getByRole("button", { name: "极速预览" })).toBeTruthy();

		// Switch to a start page tab, then return to the cached document tab.
		act(() => {
			workspaceStore.newStartPage();
		});
		expect(screen.getByText("Start Page")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "极速预览" })).toBeNull();

		act(() => {
			workspaceStore.activatePreview(docKey);
		});
		expect(screen.getByText("Preview: plan.docx")).toBeTruthy();
		expect(screen.getByRole("button", { name: "极速预览" })).toBeTruthy();
	});

	it("guards beforeunload for background dirty tabs, skips Ctrl+S inside inert containers, and shows inline save errors", () => {
		const textFile = (path: string, content: string) => ({
			name: path,
			path,
			kind: "text" as const,
			mimeType: "text/plain",
			size: content.length,
			updatedAt: "now",
			content,
		});
		workspaceStore.previewTabs = [
			{ path: "a.ts", name: "a.ts", workspaceId: null, file: textFile("a.ts", "orig-a"), isLoading: false, isEditing: true, editBuffer: "dirty-a", isSaving: false, error: "", requestId: 1 },
			{ path: "b.ts", name: "b.ts", workspaceId: null, file: textFile("b.ts", "orig-b"), isLoading: false, isEditing: true, editBuffer: "orig-b", isSaving: false, error: "磁盘只读", requestId: 2 },
		];
		workspaceStore.activePreviewPath = previewTabKey(workspaceStore.previewTabs[1]);
		const saveSpy = vi.spyOn(workspaceStore, "saveFile").mockResolvedValue(false);

		const { container } = render(
			<div inert={true}>
				<FileContentPane
					sidebarOpen={false}
					wordEditing={null}
					onEditWord={vi.fn()}
					officeEditingActive={false}
					onEditOffice={vi.fn()}
				/>
			</div>,
		);

		expect(screen.getByRole("alert").textContent).toBe("磁盘只读");

		const unloadEvent = new Event("beforeunload", { cancelable: true });
		window.dispatchEvent(unloadEvent);
		expect(unloadEvent.defaultPrevented).toBe(true);

		// Hidden/inert editor must ignore Ctrl+S.
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }));
		expect(saveSpy).not.toHaveBeenCalled();

		// Removing inert restores Ctrl+S handling.
		container.firstElementChild?.removeAttribute("inert");
		window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, cancelable: true }));
		expect(saveSpy).toHaveBeenCalledTimes(1);
	});
});
