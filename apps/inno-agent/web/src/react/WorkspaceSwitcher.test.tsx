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

	it("resets list scrollTop on sort toggle and clear search while disabling scroll anchoring and snap", () => {
		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "项目一" }));

		const list = screen.getByRole("listbox").querySelector<HTMLElement>(".inno-stable-scroll");
		expect(list).toBeTruthy();
		if (!list) return;

		expect(list.className).toContain("[overflow-anchor:none]");
		expect(list.className).not.toContain("scroll-snap-type");
		for (const row of list.querySelectorAll(".inno-workspace-option")) {
			expect(row.className).not.toContain("scroll-snap-align");
		}

		list.scrollTop = 120;
		fireEvent.click(screen.getByRole("button", { name: "最近使用" }));
		expect(list.scrollTop).toBe(0);

		list.scrollTop = 96;
		fireEvent.click(screen.getByRole("button", { name: "名称排序" }));
		expect(list.scrollTop).toBe(0);

		fireEvent.change(screen.getByRole("combobox"), { target: { value: "项目" } });
		list.scrollTop = 80;
		fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
		expect(list.scrollTop).toBe(0);
	});

	it("renders temp.svg for the temporary workspace and explicit icon SVGs for named workspaces", () => {
		const withIcon = workspaces.map((ws) => (ws.id === "project-1" ? { ...ws, icon: "leaf" as const } : ws));
		render(
			<WorkspaceSwitcher
				workspaces={withIcon}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
			/>,
		);
		const trigger = screen.getByRole("button", { name: "项目一" });
		expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/workspace-icons/leaf.svg");

		fireEvent.click(trigger);
		const tempOption = screen.getByRole("option", { name: "临时工作区" });
		expect(tempOption.querySelector("img")?.getAttribute("src")).toBe("/workspace-icons/temp.svg");
	});

	it("renders the classic layered SVG artwork when a workspace selects a classic icon or has no icon set", () => {
		const withClassic = workspaces.map((ws) => (ws.id === "project-1" ? { ...ws, icon: "classic-lab" as const } : ws));
		const { unmount } = render(
			<WorkspaceSwitcher
				workspaces={withClassic}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
			/>,
		);
		const trigger = screen.getByRole("button", { name: "项目一" });
		expect(trigger.querySelector("svg.inno-home-folder-art")).toBeTruthy();
		expect(trigger.querySelector("img")).toBeNull();
		unmount();

		render(
			<WorkspaceSwitcher
				workspaces={workspaces}
				selectedWorkspaceId="project-1"
				selectedKind="workspace"
				onChange={vi.fn()}
			/>,
		);
		const legacyTrigger = screen.getByRole("button", { name: "项目一" });
		expect(legacyTrigger.querySelector("svg.inno-home-folder-art")).toBeTruthy();
		expect(legacyTrigger.querySelector("img")).toBeNull();
	});
});
