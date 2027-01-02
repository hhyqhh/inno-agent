import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores/app-store.js";
import { useUpdateStore } from "../../stores/update-store.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { clearNotices, NoticeHost } from "../ui/NoticeHost.js";
import { SidebarUpdateButton } from "./SidebarUpdateButton.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | Record<string, unknown>, vars?: Record<string, unknown>) => {
			if (typeof fallback !== "string") return key;
			return vars
				? fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? ""))
				: fallback;
		},
		i18n: { language: "zh-CN" },
	}),
}));

afterEach(() => {
	clearNotices();
	cleanup();
	useUpdateStore.getState().resetForTests();
	useAppStore.setState(useAppStore.getInitialState(), true);
	vi.restoreAllMocks();
});

describe("SidebarUpdateButton", () => {
	it("stays hidden when there is no actionable update", () => {
		const { container } = render(<SidebarUpdateButton compact />);
		expect(container.querySelector(".inno-sidebar-update-button")).toBeNull();
	});

	it("opens About settings on available update in both compact rail and web footer", () => {
		const openSettings = vi.fn();
		useAppStore.setState({ openSettings });
		useUpdateStore.setState({
			state: {
				status: "available",
				currentVersion: "0.9.0",
				latestVersion: "1.0.0",
				releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v1.0.0",
			},
		});

		const { unmount } = render(<SidebarUpdateButton compact />);
		fireEvent.click(screen.getByRole("button", { name: "发现新版本 v1.0.0" }));
		expect(openSettings).toHaveBeenCalledWith("about");
		unmount();

		render(<SidebarUpdateButton />);
		fireEvent.click(screen.getByRole("button", { name: "发现新版本 v1.0.0" }));
		expect(openSettings).toHaveBeenCalledTimes(2);
	});

	it("shows circular progress while downloading and opens About on click", () => {
		const openSettings = vi.fn();
		useAppStore.setState({ openSettings });
		useUpdateStore.setState({
			state: {
				status: "downloading",
				currentVersion: "0.9.0",
				latestVersion: "1.0.0",
				progress: 42,
				releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v1.0.0",
			},
		});

		render(<SidebarUpdateButton compact />);
		expect(screen.getByText("42")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "正在下载更新… 42%" }));
		expect(openSettings).toHaveBeenCalledWith("about");
	});

	it("asks for confirmation before restarting when update is downloaded and allows viewing details", async () => {
		const openSettings = vi.fn();
		const installUpdate = vi.fn(async () => true);
		useAppStore.setState({ openSettings });
		useUpdateStore.setState({
			installUpdate,
			state: {
				status: "downloaded",
				currentVersion: "0.9.0",
				latestVersion: "1.0.0",
				progress: 100,
				releaseUrl: "https://github.com/hhyqhh/inno-agent/releases/tag/v1.0.0",
			},
		});

		render(
			<>
				<SidebarUpdateButton compact />
				<NoticeHost />
			</>,
		);
		fireEvent.click(screen.getByRole("button", { name: "新版本 v1.0.0 已就绪，点击重启并安装" }));
		expect(screen.getByRole("alertdialog", { name: "重启并安装更新" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "重启并安装" }));
		await waitFor(() => {
			expect(installUpdate).toHaveBeenCalledOnce();
		});

		// Verify failure path notifies user and jumps to About settings.
		installUpdate.mockResolvedValueOnce(false);
		useUpdateStore.setState((prev) => ({
			state: { ...prev.state, error: "Checksum mismatch" },
		}));
		fireEvent.click(screen.getByRole("button", { name: "新版本 v1.0.0 已就绪，点击重启并安装" }));
		fireEvent.click(screen.getByRole("button", { name: "查看详情" }));
		expect(openSettings).toHaveBeenCalledWith("about");

		fireEvent.click(screen.getByRole("button", { name: "新版本 v1.0.0 已就绪，点击重启并安装" }));
		fireEvent.click(screen.getByRole("button", { name: "重启并安装" }));
		await waitFor(() => {
			expect(screen.getByText(/Checksum mismatch/)).toBeTruthy();
		});
	});
});
