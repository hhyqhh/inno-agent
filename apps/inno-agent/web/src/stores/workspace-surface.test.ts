import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appStore } from "./app-store.js";
import { btwStore } from "./btw-store.js";
import { useSessionsStore } from "./sessions-store.js";
import { terminalStore } from "./terminal-store.js";
import { isStartTab, workspaceStore } from "./workspace-store.js";
import {
	ensureWorkspaceOpenSurface,
	getOrderedWorkspaceTabKeys,
	hasWorkspaceContent,
	pickNeighborWorkspaceTabKey,
	reconcileWorkspaceAfterTabRemoved,
} from "./workspace-surface.js";
import { btwTabKey, previewTabKey, terminalTabKey } from "./workspace-store.js";

describe("workspace-surface", () => {
	const clearBtw = (sessionId: string) => {
		for (const tab of [...btwStore.tabsFor(sessionId)]) {
			btwStore.closeTab(sessionId, tab.id);
		}
		btwStore.setDocked(false, sessionId);
	};

	beforeEach(async () => {
		appStore.workspaceMode = "half";
		useSessionsStore.setState({ currentSessionId: "s1", pendingNewSession: false });
		workspaceStore.previewTabs = [];
		workspaceStore.activePreviewPath = null;
		workspaceStore.streamingPreview = null;
		workspaceStore.activeSurface = "preview";
		clearBtw("s1");
		await terminalStore.disconnect();
	});

	afterEach(async () => {
		workspaceStore.previewTabs = [];
		workspaceStore.activePreviewPath = null;
		workspaceStore.streamingPreview = null;
		workspaceStore.activeSurface = "preview";
		clearBtw("s1");
		await terminalStore.disconnect();
		vi.restoreAllMocks();
	});

	it("opens a start page only when explicitly opening an empty workspace", () => {
		expect(hasWorkspaceContent("s1")).toBe(false);
		expect(ensureWorkspaceOpenSurface("s1")).toBe(true);
		expect(workspaceStore.previewTabs).toHaveLength(1);
		expect(isStartTab(workspaceStore.previewTabs[0])).toBe(true);
		expect(workspaceStore.activeSurface).toBe("preview");
	});

	it("restores existing file tabs without injecting a start page", () => {
		workspaceStore.previewTabs = [{
			path: "a.ts", name: "a.ts", isLoading: false, isEditing: false, isSaving: false, editBuffer: "", error: "", requestId: 1,
			file: null,
		}];
		workspaceStore.activePreviewPath = "a.ts";
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(workspaceStore.previewTabs.map((t) => t.path)).toEqual(["a.ts"]);
		expect(workspaceStore.activeSurface).toBe("preview");
	});

	it("restores existing docked terminal or btw surfaces without injecting a start page", async () => {
		terminalStore.createTab("docked");
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(workspaceStore.previewTabs).toEqual([]);
		expect(workspaceStore.activeSurface).toBe("terminal");

		await terminalStore.disconnect();
		btwStore.createTab("s1");
		btwStore.setDocked(true, "s1");
		expect(ensureWorkspaceOpenSurface("s1")).toBe(false);
		expect(workspaceStore.previewTabs).toEqual([]);
		expect(workspaceStore.activeSurface).toBe("btw");
	});

	it("collapses the workspace when the last tab is removed", () => {
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(appStore.workspaceMode).toBe("collapsed");
		expect(workspaceStore.previewTabs).toEqual([]);
		expect(workspaceStore.activeSurface).toBe("preview");
	});

	it("falls back to remaining docked btw or terminal tabs instead of collapsing", () => {
		btwStore.createTab("s1");
		btwStore.setDocked(true, "s1");
		workspaceStore.activeSurface = "preview";
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(appStore.workspaceMode).toBe("half");
		expect(workspaceStore.activeSurface).toBe("btw");

		clearBtw("s1");
		terminalStore.createTab("docked");
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(appStore.workspaceMode).toBe("half");
		expect(workspaceStore.activeSurface).toBe("terminal");
	});

	it("appends newly opened start, terminal, btw, and file tabs in creation order", () => {
		workspaceStore.newStartPage();
		const firstStart = previewTabKey(workspaceStore.previewTabs[0]);
		const termId = terminalStore.createTab("docked")!;
		workspaceStore.newStartPage();
		const secondStart = previewTabKey(workspaceStore.previewTabs[1]);
		const btwId = btwStore.createTab("s1")!;
		btwStore.setDocked(true, "s1");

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
		workspaceStore.newStartPage();
		const firstStart = previewTabKey(workspaceStore.previewTabs[0]);
		const termId = terminalStore.createTab("docked")!;
		workspaceStore.newStartPage();
		const secondStart = previewTabKey(workspaceStore.previewTabs[1]);

		const orderBefore = getOrderedWorkspaceTabKeys("s1");
		const neighbor = pickNeighborWorkspaceTabKey(orderBefore, firstStart);
		expect(neighbor).toBe(terminalTabKey(termId));

		workspaceStore.closePreview(firstStart);
		reconcileWorkspaceAfterTabRemoved("s1", neighbor);
		expect(workspaceStore.activeSurface).toBe("terminal");
		expect(terminalStore.activeDockedTab?.id).toBe(termId);
		expect(getOrderedWorkspaceTabKeys("s1")).toEqual([terminalTabKey(termId), secondStart]);
	});

	it("keeps the fullscreen conversation surface active when closing a background tab while other tabs remain", () => {
		appStore.workspaceMode = "full";
		workspaceStore.newStartPage();
		const first = previewTabKey(workspaceStore.previewTabs[0]);
		workspaceStore.newStartPage();
		const second = previewTabKey(workspaceStore.previewTabs[1]);
		workspaceStore.setActiveSurface("conversation");

		workspaceStore.closePreview(first);
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(workspaceStore.activeSurface).toBe("conversation");
		expect(workspaceStore.previewTabs.map(previewTabKey)).toEqual([second]);
		expect(appStore.workspaceMode).toBe("full");

		workspaceStore.closePreview(second);
		reconcileWorkspaceAfterTabRemoved("s1");
		expect(appStore.workspaceMode).toBe("collapsed");
	});
});
