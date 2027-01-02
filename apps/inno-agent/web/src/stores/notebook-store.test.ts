import { afterEach, describe, expect, it, vi } from "vitest";
import { useNotebookStore as store } from "./notebook-store.js";
import { apiFetch } from "../api/client.js";

vi.mock("../api/client.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../utils/logger.js", () => ({ createWebLogger: () => ({ error: vi.fn() }) }));

afterEach(() => {
	store.setState(store.getInitialState(), true);
	vi.resetAllMocks();
});

describe("notebook graph refresh", () => {
	it("preserves graph identity on a metadata refresh but detects degree and tag changes", async () => {
		const node = { id: "a", title: "A", type: "entity", tags: ["a,b"], degree: 1 };
		const communities = { count: 1, modularity: 0.7, lowCohesion: [] };
		const first = { nodes: [node], edges: [], communities };
		vi.mocked(apiFetch).mockResolvedValueOnce(first);
		await store.getState().loadGraph();
		const initial = store.getState();
		const updated = { ...communities, modularity: 0.8 };
		vi.mocked(apiFetch).mockResolvedValueOnce({ nodes: [{ ...node }], edges: [], communities: updated });
		await store.getState().loadGraph();
		expect(store.getState().communities).toEqual(updated);
		expect(store.getState().nodes).toBe(initial.nodes);
		expect(store.getState().edges).toBe(initial.edges);

		for (const changed of [{ ...node, degree: 2 }, { ...node, degree: 2, tags: ["a", "b"] }]) {
			vi.mocked(apiFetch).mockResolvedValueOnce({ nodes: [changed], edges: [], communities: updated });
			await store.getState().loadGraph();
			expect(store.getState().nodes).toEqual([changed]);
		}
	});
});

describe("notebook page save", () => {
	it("uses the opening hash and keeps the draft after a conflict", async () => {
		const path = "wiki/concepts/alpha.md";
		store.setState({ currentPage: { path, content: "base", contentHash: "hash" }, isEditing: true, editBuffer: "draft" });
		vi.mocked(apiFetch).mockRejectedValueOnce(new Error("changed"));
		expect(await store.getState().savePage()).toBe(false);
		expect(apiFetch).toHaveBeenCalledWith("/api/wiki/page", {
			method: "PUT", body: JSON.stringify({ path, content: "draft", expectedContentHash: "hash" }),
		});
		expect(store.getState()).toMatchObject({ isEditing: true, editBuffer: "draft", pageError: "changed" });
	});

	it("updates the base hash while preserving edits typed during the save", async () => {
		const path = "wiki/concepts/alpha.md";
		store.setState({ currentPage: { path, content: "base", contentHash: "hash" }, isEditing: true, editBuffer: "draft" });
		vi.mocked(apiFetch).mockResolvedValueOnce({ contentHash: "saved" }).mockResolvedValueOnce([]).mockResolvedValueOnce({ nodes: [], edges: [] });
		const save = store.getState().savePage();
		store.getState().updateEditBuffer("newer draft");
		await save;
		expect(store.getState()).toMatchObject({
			currentPage: { path, content: "draft", contentHash: "saved" }, isEditing: true, editBuffer: "newer draft",
		});
		expect(store.getState().hasUnsavedChanges()).toBe(true);
	});
});
