import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "./app-store.js";
import { useBtwStore } from "./btw-store.js";
import { useSessionsStore } from "./sessions-store.js";
import { useTerminalStore } from "./terminal-store.js";
import { btwTabKey, isStartTab, previewTabKey, terminalTabKey, useWorkspaceStore } from "./workspace-store.js";
import {
	ensureWorkspaceOpenSurface,
	getOrderedWorkspaceTabKeys,
	hasWorkspaceContent,
	pickNeighborWorkspaceTabKey,
	reconcileWorkspaceAfterTabRemoved,
} from "./workspace-surface.js";

describe("workspace-surface", () => {
	const clearBtw = (sessionId: string) => {
		for (const tab of [...useBtwStore.getState().tabsFor(sessionId)]) {
			useBtwStore.getState().closeTab(sessionId, tab.id);
		}
		useBtwStore.getState().setDocked(false, sessionId);
	};

	beforeEach(async () => {
		useAppStore.setState({ workspaceMode: "half" });
		useSessionsStore.setState({ currentSessionId: "s1", pendingNewSession: false });
		useWorkspaceStore.setState({
			previewTabs: [],
			activePreviewPath: null,
			streamingPreview: null,
			activeSurface: "preview",
		});
		clearBtw("s1");
		await useTerminalStore.getState().disconnect();
	});

	afterEach(async () => {
		useWorkspaceStore.setState({
			previewTabs: [],
			activePreviewPath: null,
			streamingPreview: null,
			activeSurface: "preview",
		});
		clearBtw("s1");
		await useTerminalStore.getState().disconnect();
		vi.restoreAllMocks();
	});

	it("opens a start page only when explicitly opening an empty workspace", () => {
		expect(hasWorkspaceContent("s1")).toBe(false);
		expect(ensureWorkspaceOpenSurface("s1")).toBe(true);
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
		expect(isStartTab(useWorkspaceStore.getState().previewTabs[0])).toBe(true);
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
	});

	it("restores existing file tabs without injecting a start page", () => {
		useWorkspaceStore.setState({
			previewTabs: [{
				path: "a.ts", name: "a.ts", isLoading: false, isEditing: false, isSaving: false, editBuffer: "", error: "", requestId: 1,
				file: null,
			}],
			activePreviewPath: "a.ts",
		});
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(useWorkspaceStore.getState().previewTabs.map((t) => t.path)).toEqual(["a.ts"]);
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
	});

	it("restores existing docked terminal or btw surfaces without injecting a start page", async () => {
		useTerminalStore.getState().createTab("docked");
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activeSurface).toBe("terminal");

		await useTerminalStore.getState().disconnect();
		useBtwStore.getState().createTab("s1");
		useBtwStore.getState().setDocked(true, "s1");
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activeSurface).toBe("btw");
	});

	it("collapses the workspace when the last tab is removed", () => {
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
	});

	it("falls back to remaining docked btw or terminal tabs instead of collapsing", () => {
		useBtwStore.getState().createTab("s1");
		useBtwStore.getState().setDocked(true, "s1");
		useWorkspaceStore.setState({ activeSurface: "preview" });
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(useAppStore.getState().workspaceMode).toBe("half");
		expect(useWorkspaceStore.getState().activeSurface).toBe("btw");

		clearBtw("s1");
		useTerminalStore.getState().createTab("docked");
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(useAppStore.getState().workspaceMode).toBe("half");
		expect(useWorkspaceStore.getState().activeSurface).toBe("terminal");
	});

	it("appends newly opened start, terminal, btw, and file tabs in creation order", () => {
		useWorkspaceStore.getState().newStartPage();
		const firstStart = previewTabKey(useWorkspaceStore.getState().previewTabs[0]);
		const termId = useTerminalStore.getState().createTab("docked")!;
		useWorkspaceStore.getState().newStartPage();
		const secondStart = previewTabKey(useWorkspaceStore.getState().previewTabs[1]);
		const btwId = useBtwStore.getState().createTab("s1")!;
		useBtwStore.getState().setDocked(true, "s1");

		const order = getOrderedWorkspaceTabKeys("s1");
		expect(order).toEqual([
			firstStart,
			terminalTabKey(termId),
			secondStart,
			btwTabKey(btwId),
		]);
		expect(pickNeighborWorkspaceTabKey(order, terminalTabKey(termId))).toBe(secondStart);
		expect(pickNeighborWorkspaceTabKey(order, btwTabKey(btwId))).toBe(secondStart);
	});

	it("prefers the visual neighbor across surfaces when reconciling after tab close", () => {
		useWorkspaceStore.getState().newStartPage();
		const firstStart = previewTabKey(useWorkspaceStore.getState().previewTabs[0]);
		const termId = useTerminalStore.getState().createTab("docked")!;
		useWorkspaceStore.getState().newStartPage();
		const secondStart = previewTabKey(useWorkspaceStore.getState().previewTabs[1]);

		const orderBefore = getOrderedWorkspaceTabKeys("s1");
		const neighbor = pickNeighborWorkspaceTabKey(orderBefore, firstStart);
		expect(neighbor).toBe(terminalTabKey(termId));

		useWorkspaceStore.getState().closePreview(firstStart);
		reconcileWorkspaceAfterTabRemoved("s1", neighbor);
		expect(useWorkspaceStore.getState().activeSurface).toBe("terminal");
		expect(useTerminalStore.getState().activeDockedTab?.id).toBe(termId);
		expect(getOrderedWorkspaceTabKeys("s1")).toEqual([terminalTabKey(termId), secondStart]);
	});

	it("keeps the fullscreen conversation surface active when closing a background tab while other tabs remain", () => {
		useAppStore.setState({ workspaceMode: "full" });
		useWorkspaceStore.getState().newStartPage();
		const first = previewTabKey(useWorkspaceStore.getState().previewTabs[0]);
		useWorkspaceStore.getState().newStartPage();
		const second = previewTabKey(useWorkspaceStore.getState().previewTabs[1]);
		useWorkspaceStore.getState().setActiveSurface("conversation");

		useWorkspaceStore.getState().closePreview(first);
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(useWorkspaceStore.getState().activeSurface).toBe("conversation");
		expect(useWorkspaceStore.getState().previewTabs.map(previewTabKey)).toEqual([second]);
		expect(useAppStore.getState().workspaceMode).toBe("full");

		useWorkspaceStore.getState().closePreview(second);
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
	});
});
