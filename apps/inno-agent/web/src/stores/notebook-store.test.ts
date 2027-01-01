import { afterEach, describe, expect, it, vi } from "vitest";
import { useNotebookStore as store } from "./notebook-store.js";
import { apiFetch } from "../api/client.js";

vi.mock("../api/client.js", () => ({ apiFetch: vi.fn() }));
vi.mock("../utils/logger.js", () => ({ createWebLogger: () => ({ error: vi.fn() }) }));

afterEach(() => {
	store.setState(store.getInitialState(), true);
	vi.resetAllMocks();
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
