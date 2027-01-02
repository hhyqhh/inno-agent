// @vitest-environment jsdom
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { PanelErrorBoundary, retryableLazy } from "./PanelErrorBoundary.js";

const location = Object.getOwnPropertyDescriptor(window, "location")!;
const reload = vi.fn();
beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
});

afterEach(() => {
	cleanup();
	Object.defineProperty(window, "location", location);
	window.sessionStorage.clear();
	reload.mockClear();
	vi.restoreAllMocks();
});

describe("PanelErrorBoundary", () => {
	it("catches render errors, recovers on retry, and resets when resetKey changes", () => {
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

	it("retries a JSON parse error locally without reloading or losing a sibling draft", () => {
		let content = "{}";
		function JsonPanel() {
			return <div>{JSON.parse(content).text}</div>;
		}
		const onRetry = vi.fn();
		const panels = () => (
			<>
				<textarea aria-label="draft" />
				<PanelErrorBoundary retryLabel="重试" onRetry={onRetry}><JsonPanel /></PanelErrorBoundary>
			</>
		);
		const { rerender } = render(panels());
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "未保存的草稿" } });
		content = "<html>bad response</html>";
		rerender(panels());
		expect(screen.getByRole("alert")).toBeTruthy();
		content = '{"text":"恢复成功"}';
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(reload).not.toHaveBeenCalled();
		expect(onRetry).toHaveBeenCalledOnce();
		expect(screen.getByText("恢复成功")).toBeTruthy();
		expect(screen.getByRole("textbox")).toHaveProperty("value", "未保存的草稿");
	});

	it.each([
		"Failed to fetch dynamically imported module: https://app.local/assets/NotebookSidebar-old.js",
		"Unable to preload CSS for /assets/NotebookSidebar-old.css",
	])("caps automatic reloads during cooldown while allowing explicit online retry for %s", (message) => {
		function StaleAsset(): never { throw new TypeError(message); }
		const panel = (key: number) => (
			<PanelErrorBoundary resetKey={key} retryLabel="重试"><StaleAsset /></PanelErrorBoundary>
		);
		const { rerender } = render(panel(1));
		expect(reload).toHaveBeenCalledOnce();
		rerender(panel(2));
		// Automatic catch during the 15s cooldown does not trigger another reload.
		expect(reload).toHaveBeenCalledOnce();
		// An explicit user click while online bypasses the automatic cooldown.
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(reload).toHaveBeenCalledTimes(2);
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16_000);
		rerender(panel(3));
		expect(reload).toHaveBeenCalledTimes(3);
	});

	it("retries offline module failures locally and preserves the next online recovery", () => {
		const online = vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
		function OfflinePanel(): never { throw new TypeError("Importing a module script failed."); }
		render(<PanelErrorBoundary retryLabel="重试"><OfflinePanel /></PanelErrorBoundary>);
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(reload).not.toHaveBeenCalled();
		online.mockReturnValue(true);
		fireEvent.click(screen.getByRole("button", { name: "重试" }));
		expect(reload).toHaveBeenCalledOnce();
	});
});
