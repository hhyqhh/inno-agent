// @vitest-environment jsdom
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useChatWorkspace, type UseChatWorkspaceParams } from "./useChatWorkspace.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string) => fallback ?? _key,
	}),
}));

const TEMP_WS: WorkspaceMeta = {
	id: "tmp",
	name: "临时工作区",
	relPath: ".tmp",
	createdAt: "2026-11-28T00:00:00Z",
	updatedAt: "2026-11-28T00:00:00Z",
	isTemp: true,
};

const NAMED_WS: WorkspaceMeta = {
	id: "workspace-a58920be",
	name: "旧工作区",
	relPath: "workspace-a58920be",
	createdAt: "2026-11-28T00:00:00Z",
	updatedAt: "2026-11-28T00:00:00Z",
	isTemp: false,
};

function Harness(props: UseChatWorkspaceParams) {
	const state = useChatWorkspace(props);
	return <div data-mode={state.wsMode} data-existing={state.wsExistingId} />;
}

describe("useChatWorkspace", () => {
	const originalSetActiveWorkspace = useWorkspaceStore.getState().setActiveWorkspace;

	beforeEach(() => {
		window.localStorage.clear();
		useWorkspaceStore.setState({ activeWorkspaceId: null, setActiveWorkspace: originalSetActiveWorkspace });
	});

	afterEach(() => {
		cleanup();
		useWorkspaceStore.setState({ activeWorkspaceId: null, setActiveWorkspace: originalSetActiveWorkspace });
	});

	it("syncs activeWorkspaceId back to the temporary workspace when returning to welcome in temp mode", async () => {
		const setActiveWorkspace = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ activeWorkspaceId: NAMED_WS.id, setActiveWorkspace });

		render(
			<Harness
				isWelcome={true}
				currentSessionId={null}
				preselectedWorkspaceId={undefined}
				workspaces={[TEMP_WS, NAMED_WS]}
				activeWorkspaceId={NAMED_WS.id}
				isBusy={false}
				isUploading={false}
			/>,
		);

		await waitFor(() => expect(setActiveWorkspace).toHaveBeenCalledWith("tmp"));
	});

	it("falls back to temp mode, clears stale localStorage, and syncs activeWorkspaceId when the remembered workspace was deleted", async () => {
		window.localStorage.setItem("inno.lastWorkspaceMode", "existing");
		window.localStorage.setItem("inno.lastWorkspaceId", NAMED_WS.id);
		const setActiveWorkspace = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ activeWorkspaceId: NAMED_WS.id, setActiveWorkspace });

		const { container } = render(
			<Harness
				isWelcome={true}
				currentSessionId={null}
				preselectedWorkspaceId={undefined}
				workspaces={[TEMP_WS]}
				activeWorkspaceId={NAMED_WS.id}
				isBusy={false}
				isUploading={false}
			/>,
		);

		await waitFor(() => {
			expect(container.firstElementChild?.getAttribute("data-mode")).toBe("temp");
			expect(setActiveWorkspace).toHaveBeenCalledWith("tmp");
		});
		expect(window.localStorage.getItem("inno.lastWorkspaceMode")).toBe("temp");
		expect(window.localStorage.getItem("inno.lastWorkspaceId")).toBeNull();
	});
});
