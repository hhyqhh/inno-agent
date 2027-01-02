import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { PERMISSION_ICONS, PermissionDialog, classifyPermission, type PermissionVisualKind } from "./PermissionDialog.js";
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

it("bundles all 6 shield SVG assets under public/permission-icons/", () => {
	const dir = resolve(process.cwd(), "apps/inno-agent/web/public/permission-icons");
	const kinds: PermissionVisualKind[] = ["read", "terminal", "computer", "skill", "overwrite", "danger"];
	for (const kind of kinds) {
		expect(PERMISSION_ICONS[kind]).toBe(`/permission-icons/${kind}.svg`);
		expect(existsSync(resolve(dir, `${kind}.svg`))).toBe(true);
	}
});

it("renders multi-tone shield AssetIcon, highlights command verb, and submits allow_session directly", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText },
	});

	const { container } = render(<PermissionDialog pending={basePending} />);
	const card = container.querySelector(".inno-permission-card");
	expect(card).not.toBeNull();
	expect(card?.getAttribute("data-perm-kind")).toBe("terminal");
	expect(card?.getAttribute("data-risk")).toBe("false");

	const shield = container.querySelector('img[src="/permission-icons/terminal.svg"]');
	expect(shield).not.toBeNull();

	const command = container.querySelector("pre");
	expect(command?.textContent).toBe(basePending.command);
	expect(command?.querySelector("strong")?.textContent).toBe("touch");

	const copyBtn = screen.getByRole("button", { name: "permission.copyCommand" });
	fireEvent.click(copyBtn);
	await waitFor(() => expect(writeText).toHaveBeenCalledWith(basePending.command));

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

it("classifies computer-use, overwrite, read, and skill permissions accurately", () => {
	expect(classifyPermission({ ...basePending, command: null, toolName: "act_ui", surface: "act_ui", value: '{"action":"click"}' })).toBe("computer");
	expect(classifyPermission({ ...basePending, command: null, toolName: "write", surface: "path_write", path: "notes/a.md", value: "notes/a.md" })).toBe("overwrite");
	expect(classifyPermission({ ...basePending, command: null, toolName: "read", surface: "path", path: "notes/a.md", value: "notes/a.md" })).toBe("read");
	expect(classifyPermission({ ...basePending, command: null, source: "skill_input", surface: "skill", toolName: "skill", value: "lesson-plan" })).toBe("skill");

	const { container } = render(
		<PermissionDialog
			pending={{
				...basePending,
				requestId: "req-cu",
				command: null,
				toolName: "act_ui",
				surface: "act_ui",
				value: '{"action":"click","x":120,"y":240}',
				forwardedFrom: "researcher",
			}}
		/>,
	);
	expect(container.querySelector('img[src="/permission-icons/computer.svg"]')).not.toBeNull();
	expect(screen.getByText("permission.hintComputer")).toBeTruthy();
	expect(screen.getByText("permission.fromSubagent")).toBeTruthy();
});

it("enforces two-step confirmation, hides allow_session, and disables Enter for high-risk commands", () => {
	const { container } = render(
		<PermissionDialog
			pending={{
				...basePending,
				requestId: "req-risk",
				command: "rm -rf /tmp/demo",
				value: "rm -rf /tmp/demo",
			}}
		/>,
	);

	expect(container.querySelector('img[src="/permission-icons/danger.svg"]')).not.toBeNull();
	expect(screen.getByText("permission.titleDanger")).toBeTruthy();
	expect(screen.getByText("permission.riskBadgeDanger")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "permission.allowSession" })).toBeNull();

	// Global Enter must not auto-approve a high-risk command.
	fireEvent.keyDown(window, { key: "Enter" });
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();

	// First click opens inline confirmation and focuses Back (safe default).
	const continueBtn = screen.getByRole("button", { name: "permission.continueDanger" });
	expect(continueBtn.classList.contains("inno-danger-button")).toBe(true);
	fireEvent.click(continueBtn);

	expect(screen.getByText("permission.confirmDangerTitle")).toBeTruthy();
	const backBtn = screen.getByRole("button", { name: "permission.confirmBack" });
	expect(document.activeElement).toBe(backBtn);

	// Pressing Escape in confirm step returns to ask step instead of denying immediately.
	fireEvent.keyDown(window, { key: "Escape" });
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();
	expect(screen.getByRole("button", { name: "permission.continueDanger" })).toBeTruthy();

	// Second Escape in ask step denies the request.
	fireEvent.keyDown(window, { key: "Escape" });
	expect(store.submitPermissionResponse).toHaveBeenCalledWith("req-risk", "deny");
});

it("submits allow_once only after confirming high-risk action", () => {
	render(
		<PermissionDialog
			pending={{
				...basePending,
				requestId: "req-risk-confirm",
				command: "git reset --hard HEAD~1",
				value: "git reset --hard HEAD~1",
			}}
		/>,
	);

	fireEvent.click(screen.getByRole("button", { name: "permission.continueDanger" }));
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();

	fireEvent.click(screen.getByRole("button", { name: "permission.confirmProceed" }));
	expect(store.submitPermissionResponse).toHaveBeenCalledWith("req-risk-confirm", "allow_once");
});

it("ignores global Escape and Enter shortcuts while focus is inside an input or menu", () => {
	const { container } = render(
		<div>
			<input aria-label="editor" />
			<div role="menu" tabIndex={-1}>
				<div role="menuitem" tabIndex={0}>item</div>
			</div>
			<PermissionDialog pending={basePending} />
		</div>,
	);

	const input = screen.getByLabelText("editor");
	fireEvent.keyDown(input, { key: "Escape" });
	fireEvent.keyDown(input, { key: "Enter" });
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();

	const menuItem = container.querySelector('[role="menuitem"]')!;
	fireEvent.keyDown(menuItem, { key: "Escape" });
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();

	// Pressing Enter when focus is on the Deny button must not trigger global allow_once.
	const denyBtn = screen.getByRole("button", { name: "permission.deny" });
	fireEvent.keyDown(denyBtn, { key: "Enter" });
	expect(store.submitPermissionResponse).not.toHaveBeenCalled();

	// Pressing Enter on window approves once for non-high-risk cards.
	fireEvent.keyDown(window, { key: "Enter" });
	expect(store.submitPermissionResponse).toHaveBeenCalledWith("req-1", "allow_once");
});

it("ignores global Escape and Enter while a modal dialog is open", () => {
	const modal = document.createElement("div");
	modal.setAttribute("data-inno-dialog", "true");
	document.body.appendChild(modal);

	try {
		const { container } = render(<PermissionDialog pending={basePending} />);
		expect(container.querySelector("kbd")).toBeNull();

		fireEvent.keyDown(window, { key: "Escape" });
		fireEvent.keyDown(window, { key: "Enter" });
		expect(store.submitPermissionResponse).not.toHaveBeenCalled();
	} finally {
		modal.remove();
	}
});
