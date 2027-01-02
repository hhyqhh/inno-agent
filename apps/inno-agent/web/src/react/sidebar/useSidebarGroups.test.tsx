import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { PINNED_WORKSPACES_STORAGE_KEY, SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY } from "./sidebar-prefs.js";
import { useSidebarGroups } from "./useSidebarGroups.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function makeWorkspace(id: string, name: string): WorkspaceMeta {
	const ts = "2026-12-01T00:00:00.000Z";
	return { id, name, relPath: id, isTemp: false, sessionIds: [`s-${id}`], createdAt: ts, updatedAt: ts };
}

function makeSession(id: string): SessionMeta {
	const ts = "2026-12-01T00:00:00.000Z";
	return {
		id,
		name: id,
		hasTopic: true,
		preview: "hello",
		channels: ["web"],
		origin: "web",
		createdAt: ts,
		updatedAt: ts,
		messageCount: 1,
	};
}

describe("useSidebarGroups pinned workspace drag", () => {
	beforeEach(() => {
		localStorage.clear();
		localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(["pin-1", "pin-2"]));
		localStorage.setItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY, JSON.stringify(["pin-2"]));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		localStorage.clear();
	});

	it("parses each timestamp at most once and reuses sorted sessions when reordering workspaces", () => {
		const sessions = Array.from({ length: 200 }, (_, i) => ({
			...makeSession(`temp-${i}`),
			updatedAt: new Date(Date.UTC(2026, 11, 1, 0, (i * 17) % 200)).toISOString(),
		}));
		const workspaces = [makeWorkspace("pin-1", "Pinned 1"), makeWorkspace("pin-2", "Pinned 2")];
		const parse = vi.spyOn(Date, "parse");
		const { result } = renderHook(() => useSidebarGroups({
			workspaces, filteredSessions: sessions, isLoading: false, currentSessionId: null,
			activeWorkspaceId: null, searchQuery: "", sessionListScrollRef: { current: null },
		}));
		expect(result.current.recentSessions[0].updatedAt).toBe(new Date(Date.UTC(2026, 11, 1, 0, 199)).toISOString());
		expect(parse.mock.calls.length).toBeLessThanOrEqual(sessions.length);
		const previous = result.current.recentSessions;
		act(() => result.current.movePinnedWorkspace("pin-2", "pin-1"));
		expect(result.current.pinnedGroups.map((group) => group.id)).toEqual(["pin-2", "pin-1"]);
		expect(result.current.recentSessions).toBe(previous);
		expect(parse.mock.calls.length).toBeLessThanOrEqual(sessions.length);
	});

	it("collapses all pinned workspaces on drag start and restores expansion state on drop or cancel", () => {
		const workspaces = [makeWorkspace("pin-1", "Pinned 1"), makeWorkspace("pin-2", "Pinned 2")];
		const sessions = [makeSession("s-pin-1"), makeSession("s-pin-2")];
		const scrollRef = { current: null };

		const { result } = renderHook(() =>
			useSidebarGroups({
				workspaces,
				filteredSessions: sessions,
				isLoading: false,
				currentSessionId: "s-pin-1",
				activeWorkspaceId: "pin-1",
				searchQuery: "",
				sessionListScrollRef: scrollRef,
			}),
		);

		expect(result.current.collapsedGroups.has("pin-1")).toBe(false);
		expect(result.current.collapsedGroups.has("pin-2")).toBe(true);
		expect(result.current.isDraggingPinned).toBe(false);

		act(() => {
			result.current.beginPinnedWorkspaceDrag();
		});

		expect(result.current.isDraggingPinned).toBe(true);
		expect(result.current.collapsedGroups.has("pin-1")).toBe(true);
		expect(result.current.collapsedGroups.has("pin-2")).toBe(true);
		// Drag-time collapse must not overwrite persisted collapse state.
		expect(JSON.parse(localStorage.getItem(SIDEBAR_COLLAPSED_GROUPS_STORAGE_KEY) ?? "[]")).toEqual(["pin-2"]);

		// Canceled drag restores prior expansion state without reordering.
		act(() => {
			result.current.finishWorkspaceGroupDrag(
				{ operation: { source: { id: "pin-1", index: 1, initialIndex: 0 } }, canceled: true } as any,
				result.current.pinnedGroups,
				true,
			);
		});

		expect(result.current.isDraggingPinned).toBe(false);
		expect(result.current.collapsedGroups.has("pin-1")).toBe(false);
		expect(result.current.collapsedGroups.has("pin-2")).toBe(true);
		expect(result.current.pinnedWorkspaceIds).toEqual(["pin-1", "pin-2"]);

		// Completed drag collapses, reorders, and restores prior expansion state.
		act(() => {
			result.current.beginPinnedWorkspaceDrag();
		});
		expect(result.current.collapsedGroups.has("pin-1")).toBe(true);

		act(() => {
			result.current.finishWorkspaceGroupDrag(
				{
					operation: { source: { id: "pin-1", index: 1, initialIndex: 0, sortable: {} } },
					canceled: false,
				} as any,
				result.current.pinnedGroups,
				true,
			);
		});

		expect(result.current.isDraggingPinned).toBe(false);
		expect(result.current.collapsedGroups.has("pin-1")).toBe(false);
		expect(result.current.collapsedGroups.has("pin-2")).toBe(true);
	});
});
