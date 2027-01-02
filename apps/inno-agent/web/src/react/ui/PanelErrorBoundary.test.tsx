// @vitest-environment jsdom
import { Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const recoveryMocks = vi.hoisted(() => ({
	recoverFromDynamicImportError: vi.fn<(error: unknown) => boolean>(() => false),
}));

vi.mock("../../utils/dynamic-import-recovery.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../utils/dynamic-import-recovery.js")>();
	return {
		...actual,
		recoverFromDynamicImportError: recoveryMocks.recoverFromDynamicImportError,
	};
});

import { PanelErrorBoundary, retryableLazy } from "./PanelErrorBoundary.js";

afterEach(() => {
	cleanup();
	recoveryMocks.recoverFromDynamicImportError.mockReset();
	recoveryMocks.recoverFromDynamicImportError.mockReturnValue(false);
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

	it("re-runs a rejected retryableLazy loader when the user clicks retry", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		let attempts = 0;
		const LazyPanel = retryableLazy(async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("transient panel load error");
			return { default: () => <div>lazy panel loaded</div> };
		});

		render(
			<PanelErrorBoundary resetKey="sidebar-notebook" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<Suspense fallback={<div>loading</div>}>
					<LazyPanel />
				</Suspense>
			</PanelErrorBoundary>,
		);

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(attempts).toBe(1);

		fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
		expect(await screen.findByText("lazy panel loaded")).toBeTruthy();
		expect(attempts).toBe(2);
	});

	it("re-runs a rejected retryableLazy loader when resetKey changes", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		let attempts = 0;
		const LazyPanel = retryableLazy(async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("transient panel load error");
			return { default: () => <div>recovered via resetKey</div> };
		});

		const { rerender } = render(
			<PanelErrorBoundary resetKey="sidebar-notebook:chat" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<Suspense fallback={<div>loading</div>}>
					<LazyPanel />
				</Suspense>
			</PanelErrorBoundary>,
		);

		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(attempts).toBe(1);

		rerender(
			<PanelErrorBoundary resetKey="sidebar-notebook:notebook" fallbackTitle="面板加载失败" retryLabel="重新加载">
				<Suspense fallback={<div>loading</div>}>
					<LazyPanel />
				</Suspense>
			</PanelErrorBoundary>,
		);
		expect(await screen.findByText("recovered via resetKey")).toBeTruthy();
		expect(attempts).toBe(2);
	});

	it("triggers dynamic-import recovery on stale chunk errors and reloads on manual retry if cooldown suppressed auto-reload", () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		const reload = vi.fn();
		const originalLocation = window.location;
		Object.defineProperty(window, "location", {
			configurable: true,
			value: { ...originalLocation, reload },
		});
		try {
			function StaleChunkChild(): never {
				throw new TypeError("Failed to fetch dynamically imported module: https://app.local/assets/NotebookSidebar-old.js");
			}

			render(
				<PanelErrorBoundary resetKey="sidebar-notebook" fallbackTitle="面板加载失败" retryLabel="重新加载">
					<StaleChunkChild />
				</PanelErrorBoundary>,
			);

			expect(recoveryMocks.recoverFromDynamicImportError).toHaveBeenCalledOnce();
			expect(reload).not.toHaveBeenCalled();

			fireEvent.click(screen.getByRole("button", { name: "重新加载" }));
			expect(reload).toHaveBeenCalledOnce();
		} finally {
			Object.defineProperty(window, "location", {
				configurable: true,
				value: originalLocation,
			});
		}
	});
});
