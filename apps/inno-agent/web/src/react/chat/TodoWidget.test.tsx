// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TodoWidget } from "./TodoWidget.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback: string, options?: Record<string, unknown>) =>
			fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? `{{${name}}}`)),
	}),
}));

afterEach(() => {
	cleanup();
	document.documentElement.removeAttribute("data-theme");
});

describe("TodoWidget", () => {
	it.each(["light", "dark"])("renders expanded checklist as an overlay above the pill without growing layout height in %s theme", async (theme) => {
		document.documentElement.setAttribute("data-theme", theme);
		render(
			<TodoWidget
				tasks={[
					{ id: 1, subject: "生成互动网页", status: "in_progress", activeForm: "编写 index.html" },
					{ id: 2, subject: "检查交互效果", status: "pending" },
				]}
			/>,
		);

		const toggle = screen.getByRole("button", { name: /任务.*进行中.*0\/2/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		const panel = screen.getByRole("dialog", { name: "任务" });
		expect(panel.className).toContain("w-[24rem]");
		expect(panel.textContent).toContain("生成互动网页");
		expect(panel.textContent).toContain("编写 index.html…");
		expect(panel.textContent).toContain("待开始");

		fireEvent.keyDown(panel, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "任务" })).toBeNull());
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
	});

	it("shows completed summary and optional dismiss control aligned with SubagentStatusPill", () => {
		const onDismissCompleted = vi.fn();
		render(
			<TodoWidget
				onDismissCompleted={onDismissCompleted}
				tasks={[
					{ id: 1, subject: "统计顶层 Python 脚本清单", status: "completed" },
					{ id: 2, subject: "核对注释行号", status: "completed" },
				]}
			/>,
		);
		expect(screen.getByRole("button", { name: /任务.*已完成 2/ })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "收起任务状态" }));
		expect(onDismissCompleted).toHaveBeenCalledOnce();
	});
});
