// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallbackOrOptions?: string | { defaultValue?: string }, options?: { count?: number }) => {
			const fallback = typeof fallbackOrOptions === "string" ? fallbackOrOptions : fallbackOrOptions?.defaultValue;
			const value = fallback ?? key;
			return options?.count === undefined ? value : value.replace("{{count}}", String(options.count));
		},
	}),
}));

import type { WorkspaceSwitchPreview, WorkspaceSwitchResult } from "../../api/workspaces.js";
import { WorkspaceSwitchConfirm } from "./WorkspaceSwitchConfirm.js";

const preview: WorkspaceSwitchPreview = {
	sourceWorkspace: { id: "source", name: "源工作区", relPath: "source", createdAt: "", updatedAt: "", isTemp: false },
	targetWorkspace: { id: "target", name: "目标工作区", relPath: "target", createdAt: "", updatedAt: "", isTemp: false },
	files: [
		{ path: "notes.md", access: "read_write", exists: true, selectable: true },
		{ path: "missing.md", access: "read", exists: false, selectable: false },
	],
	trackingIncomplete: true,
};

const multiFilePreview: WorkspaceSwitchPreview = {
	...preview,
	files: [
		{ path: ".skills/webpage-builder/SKILL.md", access: "read", exists: true, selectable: true },
		{ path: "index.html", access: "write", exists: true, selectable: true },
		{ path: "missing.md", access: "read", exists: false, selectable: false },
	],
};

beforeEach(() => {
	Object.defineProperties(HTMLDialogElement.prototype, {
		showModal: { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } },
		close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
	});
});

afterEach(cleanup);

const baseProps = () => ({
	preview,
	fileActions: { "notes.md": "none" as const },
	onFileActionChange: vi.fn(),
	onConfirm: vi.fn(),
	onCancel: vi.fn(),
});

describe("WorkspaceSwitchConfirm", () => {
	it("warns about context risk and defaults to the safe switch-only action", () => {
		const props = baseProps();
		render(<WorkspaceSwitchConfirm {...props} />);
		expect(screen.getByRole("dialog")).toBeTruthy();
		expect(screen.getByText("源工作区")).toBeTruthy();
		expect(screen.getByText("目标工作区")).toBeTruthy();
		expect(screen.getByText("会话历史会保留，但相同的相对路径可能指向新工作区中的不同文件，可能导致 AI 的上下文或记忆判断错误。此次不会迁移会话历史或记忆。")).toBeTruthy();
		expect(screen.getByText("部分历史文件访问无法可靠还原，文件统计可能不完整。")).toBeTruthy();
		const fileActions = screen.getByRole("radiogroup", { name: "notes.md" });
		expect(within(fileActions).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("true");
		expect(within(fileActions).getByRole("radio", { name: "复制" })).toBeTruthy();
		expect(within(fileActions).getByRole("radio", { name: "移动" })).toBeTruthy();
		// Single selectable file should not render batch actions
		expect(screen.queryByRole("radiogroup", { name: "批量操作" })).toBeNull();

		fireEvent.click(within(fileActions).getByRole("radio", { name: "复制" }));
		expect(props.onFileActionChange).toHaveBeenCalledWith("notes.md", "copy");
	});

	it("shows batch actions when 2+ selectable files exist and applies them to selectable files only", () => {
		const onFileActionChange = vi.fn();
		render(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				preview={multiFilePreview}
				fileActions={{
					".skills/webpage-builder/SKILL.md": "none",
					"index.html": "none",
				}}
				onFileActionChange={onFileActionChange}
			/>,
		);
		const batchGroup = screen.getByRole("radiogroup", { name: "批量操作" });
		expect(within(batchGroup).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(within(batchGroup).getByRole("radio", { name: "复制" }));
		expect(onFileActionChange).toHaveBeenCalledTimes(2);
		expect(onFileActionChange).toHaveBeenCalledWith(".skills/webpage-builder/SKILL.md", "copy");
		expect(onFileActionChange).toHaveBeenCalledWith("index.html", "copy");
	});

	it("renders per-file results after the workspace has switched", async () => {
		const result: WorkspaceSwitchResult = {
			switched: true,
			sessionId: "session-1",
			sourceWorkspace: preview.sourceWorkspace,
			targetWorkspace: preview.targetWorkspace,
			files: [{ path: "notes.md", access: "read_write", action: "move", status: "conflict", error: "Target file already exists" }],
			statistics: { success: 0, conflicts: 1, failures: 0, missing: 0, selected: 1 },
			trackingIncomplete: false,
		};
		render(<WorkspaceSwitchConfirm {...baseProps()} result={result} />);
		expect(screen.getByText("工作区已切换")).toBeTruthy();
		// Selected action remains visible while controls are disabled after completion
		const fileActions = screen.getByRole("radiogroup", { name: "notes.md" });
		expect(within(fileActions).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("true");
		expect((within(fileActions).getByRole("radio", { name: "不处理" }) as HTMLButtonElement).disabled).toBe(true);
		fireEvent.click(screen.getByText("查看具体路径"));
		expect(screen.getByText("conflict")).toBeTruthy();
		fireEvent.pointerMove(screen.getByText(/Target file already exists/), { clientX: 1, clientY: 1, pointerType: "mouse" });
		await waitFor(() => expect(screen.getByRole("tooltip").textContent).toContain("Target file already exists"));
	});
});
