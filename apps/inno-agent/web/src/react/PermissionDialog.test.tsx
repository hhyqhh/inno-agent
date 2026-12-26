import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { PermissionDialog } from "./PermissionDialog.js";
import type { PendingPermission } from "../types/chat.js";

const store = vi.hoisted(() => ({ submitPermissionResponse: vi.fn() }));
vi.mock("../stores/chat-store.js", () => ({ useChatStore: { getState: () => store } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const basePending: PendingPermission = {
	requestId: "req-1",
	source: "bash",
	surface: "bash",
	value: "touch approval-card-test.txt",
	toolName: "bash",
	command: "touch approval-card-test.txt",
	path: null,
	agentName: null,
	forwardedFrom: null,
	preview: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

it("renders flat card without outer shadow and pill action buttons", () => {
	const { container } = render(<PermissionDialog pending={basePending} />);
	const card = container.querySelector(".rounded-xl");
	expect(card).not.toBeNull();
	expect(card?.className).not.toContain("shadow-[var(--inno-shadow-soft)]");

	const deny = screen.getByRole("button", { name: "permission.deny" });
	const allowSession = screen.getByRole("button", { name: "permission.allowSession" });
	const allowOnce = screen.getByRole("button", { name: "permission.allowOnce" });

	for (const button of [deny, allowSession, allowOnce]) {
		expect(button.classList.contains("inno-ui-button--pill")).toBe(true);
		expect(button.classList.contains("inno-ui-button--sm")).toBe(true);
	}
	expect(allowOnce.classList.contains("inno-primary-button")).toBe(true);

	fireEvent.click(allowSession);
	expect(store.submitPermissionResponse).toHaveBeenCalledWith("req-1", "allow_session");
});

it("uses danger primary action for high-risk commands and supports keyboard shortcuts", () => {
	render(
		<PermissionDialog
			pending={{
				...basePending,
				requestId: "req-risk",
				command: "rm -rf /tmp/demo",
				value: "rm -rf /tmp/demo",
			}}
		/>,
	);
	expect(screen.getByText("permission.highRiskTitle")).toBeTruthy();
	expect(screen.getByRole("button", { name: "permission.allowOnce" }).classList.contains("inno-danger-button")).toBe(true);

	fireEvent.keyDown(window, { key: "Escape" });
	expect(store.submitPermissionResponse).toHaveBeenCalledWith("req-risk", "deny");
});
