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

		const toggle = screen.getByRole("button", { name: /第 1 \/ 2 步/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		const panelId = toggle.getAttribute("aria-controls")!;
		const panel = document.getElementById(panelId)!;
		expect(panel).not.toBeNull();
		expect(panel.className).toContain("absolute");
		expect(panel.className).toContain("bottom-full");
		expect(panel.textContent).toContain("生成互动网页");

		fireEvent.keyDown(window, { key: "Escape" });
		await waitFor(() => expect(document.getElementById(panelId)).toBeNull());
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
	});
});
