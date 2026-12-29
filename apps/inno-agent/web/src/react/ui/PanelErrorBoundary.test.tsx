// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PanelErrorBoundary } from "./PanelErrorBoundary.js";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("PanelErrorBoundary", () => {
	it("catches render errors, recovers on retry, and resets when resetKey changes", () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		let shouldThrow = true;
		function FlakyChild() {
			if (shouldThrow) throw new Error("boom");
			return <div>recovered content</div>;
		}

		const { rerender } = render(
			<PanelErrorBoundary resetKey="tab-a" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<FlakyChild />
			</PanelErrorBoundary>,
		);

		expect(screen.getByRole("alert").textContent).toContain("面板加载失败");

		shouldThrow = false;
		fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
		expect(screen.getByText("recovered content")).toBeTruthy();

		shouldThrow = true;
		rerender(
			<PanelErrorBoundary resetKey="tab-a" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<FlakyChild />
			</PanelErrorBoundary>,
		);
		expect(screen.getByRole("alert")).toBeTruthy();

		shouldThrow = false;
		rerender(
			<PanelErrorBoundary resetKey="tab-b" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<FlakyChild />
			</PanelErrorBoundary>,
		);
		expect(screen.getByText("recovered content")).toBeTruthy();
	});
});
