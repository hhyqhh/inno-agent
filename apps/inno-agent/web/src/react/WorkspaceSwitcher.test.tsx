// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallbackOrOpts?: string | { defaultValue?: string; name?: string }) => {
			if (typeof fallbackOrOpts === "string") return fallbackOrOpts;
			if (fallbackOrOpts && typeof fallbackOrOpts === "object" && fallbackOrOpts.defaultValue) {
				return fallbackOrOpts.defaultValue;
			}
			return key;
		},
		i18n: { language: "zh-CN" },
	}),
}));

import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";

const workspaces = [
	{ id: "project-1", name: "项目一", relPath: "project-1", purpose: "物理备课", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-05T00:00:00Z", isTemp: false },
	{ id: "project-2", name: "项目二", relPath: "project-2", createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-10T00:00:00Z", isTemp: false },
	{ id: "prep", name: "备课", relPath: "prep", createdAt: "2026-01-03T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z", isTemp: false },
	{ id: "tmp", name: "临时工作区", relPath: ".tmp", createdAt: "", updatedAt: "", isTemp: true },
	{ id: "channel-feishu", name: "飞书", relPath: ".channels/feishu", createdAt: "", updatedAt: "", isTemp: false },
];

beforeEach(() => {
	window.localStorage.clear();
});

afterEach(cleanup);

describe("WorkspaceSwitcher conversation mode", () => {
	it("shows existing and temporary workspaces but hides create/import/channel actions", () => {
		const onChange = vi.fn();
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				conversationMode
				onChange={onChange}
				onImport={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));
		expect(screen.getAllByText("项目一").length).toBeGreaterThanOrEqual(2);
		expect(screen.getByText("项目二")).toBeTruthy();
		expect(screen.getByText("临时工作区")).toBeTruthy();
		expect(screen.queryByText("workspace.newWorkspace")).toBeNull();
		expect(screen.queryByText("workspace.importWorkspace")).toBeNull();
		expect(screen.queryByText("导入 ZIP")).toBeNull();
		expect(screen.queryByText("飞书")).toBeNull();
	});

	it("closes without notifying the owner when the current workspace is selected", () => {
		const onChange = vi.fn();
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="tmp"
				selectedKind="temp"
				conversationMode
				onChange={onChange}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "workspace.tempWorkspaceLabel" }));
		fireEvent.click(screen.getByRole("option", { name: "临时工作区" }));
		expect(onChange).not.toHaveBeenCalled();
		expect(screen.queryByRole("listbox")).toBeNull();
	});
});

describe("WorkspaceSwitcher welcome mode", () => {
	it("sorts by recent by default and persists toggled sort mode in localStorage", () => {
		const onChange = vi.fn();
		const { unmount } = render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={onChange}
				onCreate={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));

		// Options: [0]=临时工作区, [1]=项目二 (2026-01-10), [2]=项目一 (2026-01-05), [3]=备课 (2026-01-03)
		const recentOptions = screen.getAllByRole("option");
		expect(recentOptions[1]?.textContent).toContain("项目二");
		expect(recentOptions[2]?.textContent).toContain("项目一");

		fireEvent.click(screen.getByRole("button", { name: "最近使用" }));
		expect(window.localStorage.getItem("inno.workspaceSwitcherSort")).toBe("name");

		const nameOptions = screen.getAllByRole("option");
		expect(nameOptions[1]?.textContent).toContain("备课");
		unmount();

		// Re-mount should restore persisted "name" sort mode
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={onChange}
				onCreate={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));
		expect(screen.getByRole("button", { name: "名称排序" })).toBeTruthy();
	});

	it("supports empty-search quick create passing the query to onCreate", () => {
		const onCreate = vi.fn();
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
				onCreate={onCreate}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));

		const searchInput = screen.getByRole("combobox");
		fireEvent.change(searchInput, { target: { value: "生物实验" } });
		fireEvent.click(screen.getByRole("button", { name: "新建「生物实验」" }));

		expect(onCreate).toHaveBeenCalledWith("生物实验");
	});

	it("allows editing any workspace row via inline edit button", () => {
		const onEdit = vi.fn();
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
				onEdit={onEdit}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));
		fireEvent.click(screen.getByRole("button", { name: "home.editWorkspace · 项目二" }));

		expect(onEdit).toHaveBeenCalledWith(workspaces[1]);
	});

	it("supports keyboard navigation and Enter selection in the search input", () => {
		const onChange = vi.fn();
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={onChange}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));

		const searchInput = screen.getByRole("combobox");
		fireEvent.keyDown(searchInput, { key: "ArrowDown" });
		fireEvent.keyDown(searchInput, { key: "Enter" });

		expect(onChange).toHaveBeenCalledWith({ kind: "workspace", workspaceId: "project-2" });
	});
});
