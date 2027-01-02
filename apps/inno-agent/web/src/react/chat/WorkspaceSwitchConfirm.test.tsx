// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import zhCN from "../../i18n/locales/zh-CN.json";
import { renderWithTooltipProvider as render } from "../test-utils.js";

function lookupZh(key: string): string | undefined {
	let current: unknown = zhCN;
	for (const part of key.split(".")) {
		if (!current || typeof current !== "object" || !(part in current)) return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	return typeof current === "string" ? current : undefined;
}

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (
			key: string,
			fallbackOrOptions?: string | Record<string, unknown>,
			maybeOptions?: Record<string, unknown>,
		) => {
			const fallback = typeof fallbackOrOptions === "string"
				? fallbackOrOptions
				: typeof fallbackOrOptions?.defaultValue === "string"
					? fallbackOrOptions.defaultValue
					: undefined;
			const template = lookupZh(key) ?? fallback ?? key;
			const params = typeof fallbackOrOptions === "object" ? fallbackOrOptions : maybeOptions;
			if (!params) return template;
			return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
				params[token] === undefined ? `{{${token}}}` : String(params[token]),
			);
		},
	}),
}));

import type { WorkspaceSwitchPreview, WorkspaceSwitchResult } from "../../api/workspaces.js";
import { WorkspaceSwitchConfirm } from "./WorkspaceSwitchConfirm.js";

const sourceWorkspace = { id: "source", name: "源工作区", relPath: "source", createdAt: "", updatedAt: "", isTemp: false };
const targetWorkspace = { id: "target", name: "目标工作区", relPath: "target", createdAt: "", updatedAt: "", isTemp: false };

const singleFilePreview: WorkspaceSwitchPreview = {
	sourceWorkspace,
	targetWorkspace,
	files: [
		{ path: "notes/Python基础学习笔记.docx", access: "read_write", exists: true, selectable: true },
		{ path: "missing.md", access: "read", exists: false, selectable: false },
	],
	trackingIncomplete: true,
};

const multiFilePreview: WorkspaceSwitchPreview = {
	sourceWorkspace,
	targetWorkspace,
	files: [
		{ path: ".skills/webpage-builder/SKILL.md", access: "read", exists: true, selectable: true },
		{ path: "index.html", access: "write", exists: true, selectable: true },
		{ path: "missing.md", access: "read", exists: false, selectable: false },
	],
	trackingIncomplete: false,
};

beforeEach(() => {
	Object.defineProperties(HTMLDialogElement.prototype, {
		showModal: { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } },
		close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
	});
});

afterEach(cleanup);

const baseProps = () => ({
	preview: singleFilePreview,
	fileActions: { "notes/Python基础学习笔记.docx": "none" as const },
	onFileActionChange: vi.fn(),
	onConfirm: vi.fn(),
	onCancel: vi.fn(),
});

describe("WorkspaceSwitchConfirm", () => {
	it("shows route card, single-file action cards, collapsed unavailable list, and independent tracking warning", () => {
		const props = baseProps();
		const { rerender } = render(<WorkspaceSwitchConfirm {...props} />);

		expect(screen.getByRole("dialog")).toBeTruthy();
		expect(screen.getByText("源工作区")).toBeTruthy();
		expect(screen.getByText("目标工作区")).toBeTruthy();
		expect(screen.getByText("会话历史会保留，但历史和记忆不会迁移到新工作区。")).toBeTruthy();
		expect(screen.getByText("记录可能不完整")).toBeTruthy();
		expect(screen.getByText("仅切换工作区")).toBeTruthy();
		expect(screen.getByText("未选择复制或移动的文件会留在原工作区。")).toBeTruthy();

		// Unavailable files start collapsed; expanding reveals real access label rather than hardcoded write
		expect(screen.queryByText("missing.md")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "1 个文件已缺失或不可处理" }));
		expect(screen.getByText("missing.md")).toBeTruthy();
		expect(screen.getByText("已读取")).toBeTruthy();

		// Single selectable file should render radio cards directly without batch controls
		expect(screen.queryByRole("radiogroup", { name: "批量设置" })).toBeNull();
		const fileActions = screen.getByRole("radiogroup", { name: "notes/Python基础学习笔记.docx" });
		expect(within(fileActions).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(within(fileActions).getByRole("radio", { name: "复制" }));
		expect(props.onFileActionChange).toHaveBeenCalledWith("notes/Python基础学习笔记.docx", "copy");

		// Footer tally and contextual tip react to updated selection state
		rerender(
			<WorkspaceSwitchConfirm
				{...props}
				fileActions={{ "notes/Python基础学习笔记.docx": "move" }}
			/>,
		);
		expect(screen.getByText("移动 1 个")).toBeTruthy();
		expect(screen.getByText("移动成功后会移除原文件。同名文件会跳过，不覆盖。")).toBeTruthy();
	});

	it("renders batch action cards and compact per-file dropdown menu when 2+ selectable files exist", async () => {
		const onFileActionChange = vi.fn();
		const { rerender } = render(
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

		const batchGroup = screen.getByRole("radiogroup", { name: "批量设置" });
		expect(within(batchGroup).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(within(batchGroup).getByRole("radio", { name: "复制" }));
		expect(onFileActionChange).toHaveBeenCalledTimes(2);
		expect(onFileActionChange).toHaveBeenCalledWith(".skills/webpage-builder/SKILL.md", "copy");
		expect(onFileActionChange).toHaveBeenCalledWith("index.html", "copy");

		// Mixed selections leave all batch cards unchecked
		rerender(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				preview={multiFilePreview}
				fileActions={{
					".skills/webpage-builder/SKILL.md": "copy",
					"index.html": "none",
				}}
				onFileActionChange={onFileActionChange}
			/>,
		);
		expect(within(batchGroup).getByRole("radio", { name: "不处理" }).getAttribute("aria-checked")).toBe("false");
		expect(within(batchGroup).getByRole("radio", { name: "复制" }).getAttribute("aria-checked")).toBe("false");
		expect(within(batchGroup).getByRole("radio", { name: "移动" }).getAttribute("aria-checked")).toBe("false");

		// Open compact dropdown menu on a single row and switch it to move
		const trigger = screen.getByRole("button", { name: "index.html · 不处理" });
		fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
		const moveItem = await screen.findByRole("menuitemradio", { name: /移动/ });
		fireEvent.click(moveItem);
		await waitFor(() => expect(onFileActionChange).toHaveBeenCalledWith("index.html", "move"));
	});

	it("shows empty state and keeps trackingIncomplete visible without unavailable files", () => {
		const { rerender } = render(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				preview={{ sourceWorkspace, targetWorkspace, files: [], trackingIncomplete: true }}
				fileActions={{}}
			/>,
		);
		expect(screen.getByText("本次会话没有可追踪的文件")).toBeTruthy();
		expect(screen.getByText("记录可能不完整")).toBeTruthy();
		expect(screen.getByText("仅切换工作区")).toBeTruthy();

		// Unavailable-only preview uses a more accurate empty label
		rerender(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				preview={{
					sourceWorkspace,
					targetWorkspace,
					files: [{ path: "gone.txt", access: "write", exists: false, selectable: false }],
					trackingIncomplete: false,
				}}
				fileActions={{}}
			/>,
		);
		expect(screen.getByText("当前没有可迁移的可用文件")).toBeTruthy();
		expect(screen.getByRole("button", { name: "1 个文件已缺失或不可处理" })).toBeTruthy();
	});

	it("replaces configure body with detailed results including partial move failures and trackingIncomplete", () => {
		const onCancel = vi.fn();
		const result: WorkspaceSwitchResult = {
			switched: true,
			sessionId: "session-1",
			sourceWorkspace,
			targetWorkspace,
			files: [
				{ path: "a.docx", access: "write", action: "copy", status: "copied" },
				{ path: "dir/notes.md", access: "read_write", action: "move", status: "conflict", error: "Target file already exists" },
				{ path: "b.txt", access: "read", action: "move", status: "missing" },
				{
					path: "c.py",
					access: "write",
					action: "move",
					status: "failed",
					copied: true,
					error: "Copied, but source deletion failed: EACCES",
				},
			],
			statistics: { success: 1, conflicts: 1, failures: 1, missing: 1, selected: 4 },
			trackingIncomplete: true,
		};

		render(<WorkspaceSwitchConfirm {...baseProps()} result={result} onCancel={onCancel} />);

		expect(screen.getByRole("dialog", { name: "切换结果" })).toBeTruthy();
		expect(screen.getByText("已切换至「目标工作区」")).toBeTruthy();
		expect(screen.getByText("已处理 1 / 4 个文件，请查看未完成项。")).toBeTruthy();
		expect(screen.queryByRole("radiogroup")).toBeNull();
		expect(screen.getByText("已复制")).toBeTruthy();
		expect(screen.getByText("同名冲突，已跳过")).toBeTruthy();
		expect(screen.getByText("Target file already exists")).toBeTruthy();
		expect(screen.getByText("源文件已缺失")).toBeTruthy();
		expect(screen.getByText("已复制，原文件未删除")).toBeTruthy();
		expect(screen.getByText("Copied, but source deletion failed: EACCES")).toBeTruthy();
		expect(screen.getByText("部分历史文件访问无法可靠还原，文件统计可能不完整。")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "完成" }));
		expect(onCancel).toHaveBeenCalledTimes(1);
	});

	it("renders error banner and disables dismissal while executing", () => {
		const onCancel = vi.fn();
		const { rerender } = render(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				loading
				preview={null}
				error="Preview failed"
				onCancel={onCancel}
			/>,
		);
		expect(screen.getByRole("alert").textContent).toBe("Preview failed");

		rerender(
			<WorkspaceSwitchConfirm
				{...baseProps()}
				executing
				onCancel={onCancel}
			/>,
		);
		expect(screen.getByText("正在切换…")).toBeTruthy();
		expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole("button", { name: "关闭" }) as HTMLButtonElement).disabled).toBe(true);
	});
});
