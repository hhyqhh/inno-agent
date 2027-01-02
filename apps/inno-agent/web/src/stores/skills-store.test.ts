import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	saveSkillFile: vi.fn(),
	getSkillTree: vi.fn(),
	getSkillFile: vi.fn(),
	inlineSkillHtml: vi.fn(),
	deleteSkill: vi.fn(),
	listSkills: vi.fn(),
	polishSkills: vi.fn(),
	importSkillFromLibrary: vi.fn(),
}));

vi.mock("../api/skills.js", () => ({
	getSkillTree: mocks.getSkillTree,
	getSkillFile: mocks.getSkillFile,
	inlineSkillHtml: mocks.inlineSkillHtml,
	deleteSkill: mocks.deleteSkill,
	listSkills: mocks.listSkills,
	polishSkills: mocks.polishSkills,
	reloadSkills: vi.fn(),
	updateSkill: vi.fn(),
	uploadSkill: vi.fn(),
	saveSkillFile: mocks.saveSkillFile,
	listSkillLibrary: vi.fn(),
	importSkillFromLibrary: mocks.importSkillFromLibrary,
}));

import { createSkillsStore } from "./skills-store.js";
import type { WorkspaceFileDetail, WorkspaceTreeNode } from "../types/workspace.js";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((resolvePromise, rejectPromise) => {
		resolve = resolvePromise;
		reject = rejectPromise;
	});
	return { promise, resolve, reject };
}

function node(path: string): WorkspaceTreeNode {
	return { name: path.split("/").at(-1) ?? path, path, type: "file" };
}

function file(path: string): WorkspaceFileDetail {
	return {
		path,
		name: path.split("/").at(-1) ?? path,
		kind: "text",
		mimeType: "text/plain",
		size: 1,
		updatedAt: "2026-01-01T00:00:00.000Z",
		content: path,
	};
}

function skill(name: string) {
	return {
		name,
		description: "",
		enabled: true,
		loaded: true,
		filePath: `/skills/${name}`,
		size: 0,
		updatedAt: "2026-01-01T00:00:00.000Z",
		diagnostics: [],
	};
}

describe("SkillsStore request ownership", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.inlineSkillHtml.mockImplementation(async (_name: string, content: string) => content);
	});

	it("does not let a stale tree failure clear a newer skill selection", async () => {
		const stale = deferred<{ children: WorkspaceTreeNode[] }>();
		mocks.getSkillTree.mockImplementation((name: string) => name === "old-skill" ? stale.promise : Promise.resolve({ children: [node("new.md")] }));
		const store = createSkillsStore();

		const oldRequest = store.getState().selectSkill("old-skill");
		await Promise.resolve();
		await store.getState().selectSkill("new-skill");
		expect(store.getState().skillTree?.[0]?.path).toBe("new.md");

		stale.reject(new Error("old request failed"));
		await oldRequest;
		expect(store.getState().selectedSkill).toBe("new-skill");
		expect(store.getState().skillTree?.[0]?.path).toBe("new.md");
	});

	it("does not let a stale file response overwrite the latest selection", async () => {
		const stale = deferred<WorkspaceFileDetail>();
		mocks.getSkillFile.mockImplementation((_name: string, path: string) => path === "old.md" ? stale.promise : Promise.resolve(file("new.md")));
		const store = createSkillsStore();
		store.setState({ selectedSkill: "skill" });

		const oldRequest = store.getState().selectFile("old.md");
		await Promise.resolve();
		await store.getState().selectFile("new.md");
		expect(store.getState().currentFile?.path).toBe("new.md");

		stale.resolve(file("old.md"));
		await oldRequest;
		expect(store.getState().currentFile?.path).toBe("new.md");
	});

	it("cancels pending requests when removing the selected skill", async () => {
		const stale = deferred<{ children: WorkspaceTreeNode[] }>();
		mocks.getSkillTree.mockReturnValue(stale.promise);
		const store = createSkillsStore();
		store.setState({ skills: [skill("skill")] });

		const request = store.getState().selectSkill("skill");
		await Promise.resolve();
		await store.getState().remove("skill");
		expect(store.getState().isLoadingTree).toBe(false);

		stale.resolve({ children: [node("stale.md")] });
		await request;
		expect(store.getState().selectedSkill).toBeNull();
		expect(store.getState().skillTree).toBeNull();
	});

	it("clears stale file-tree selection when opening preview and clears preview when entering file tree", async () => {
		mocks.getSkillTree.mockResolvedValue({ children: [node("SKILL.md")] });
		const store = createSkillsStore();
		store.setState({
			skills: [skill("docx")],
			selectedSkill: "docx",
			skillTree: [node("SKILL.md")],
			currentFile: file("SKILL.md"),
		});

		store.getState().openSkillPreview("docx");
		expect(store.getState().previewSkill).toBe("docx");
		expect(store.getState().selectedSkill).toBeNull();
		expect(store.getState().skillTree).toBeNull();
		expect(store.getState().currentFile).toBeNull();

		await store.getState().selectSkill("docx");
		expect(store.getState().selectedSkill).toBe("docx");
		expect(store.getState().previewSkill).toBeNull();
	});
});

describe("SkillsStore AI display copy", () => {
	beforeEach(() => {
		mocks.listSkills.mockReset();
		mocks.polishSkills.mockReset();
	});

	it("polishes a newly discovered skill in the background", async () => {
		mocks.listSkills.mockResolvedValue([skill("brand-new")]);
		mocks.polishSkills.mockResolvedValue({
			"brand-new": {
				displayName: { zh: "全新技能", en: "Brand New" },
				description: { zh: "帮助完成新任务。", en: "Help with a new task." },
			},
		});
		const store = createSkillsStore();
		await store.getState().load();
		await vi.waitFor(() => expect(store.getState().displayCopies["brand-new"]?.displayName.zh).toBe("全新技能"));
		expect(mocks.polishSkills).toHaveBeenCalledWith([expect.objectContaining({ name: "brand-new" })]);
	});

	it("does not regenerate skills that already have polished copy", async () => {
		mocks.listSkills.mockResolvedValue([skill("docx")]);
		const store = createSkillsStore();
		await store.getState().load();
		expect(mocks.polishSkills).not.toHaveBeenCalled();
	});

	it("keeps list loading successful when background polishing fails", async () => {
		mocks.listSkills.mockResolvedValue([skill("brand-new")]);
		mocks.polishSkills.mockRejectedValue(new Error("model unavailable"));
		const store = createSkillsStore();
		await expect(store.getState().load()).resolves.toBeUndefined();
		await vi.waitFor(() => expect(mocks.polishSkills).toHaveBeenCalled());
		expect(store.getState().skills).toHaveLength(1);
		expect(store.getState().error).toBeNull();
	});
});

describe("SkillsStore batch updates", () => {
	beforeEach(() => {
		mocks.importSkillFromLibrary.mockReset();
	});

	it("updates multiple skills, clears hasUpdate flags, suppresses per-item notices, and reports partial failures", async () => {
		mocks.importSkillFromLibrary.mockImplementation(async (name: string) => {
			if (name === "bad-skill") throw new Error("network timeout");
			return { ...skill(name), category: "内容创作" };
		});

		const store = createSkillsStore();
		store.setState({
			skills: [skill("canvas-design"), skill("bad-skill")],
			library: [
				{ name: "canvas-design", description: "d1", installed: true, hasUpdate: true, localModified: false, remoteVersion: "1.2.0" },
				{ name: "bad-skill", description: "d2", installed: true, hasUpdate: true, localModified: false },
			],
		});

		const result = await store.getState().updateSkillsBatch(["canvas-design", "bad-skill", "canvas-design"]);

		expect(result).toEqual({
			updated: ["canvas-design"],
			failed: [{ name: "bad-skill", error: "network timeout" }],
		});
		expect(mocks.importSkillFromLibrary).toHaveBeenCalledTimes(2);
		expect(store.getState().notice).toBeNull();
		expect(store.getState().importing.size).toBe(0);
		expect(store.getState().library.find((item) => item.name === "canvas-design")).toMatchObject({
			installed: true,
			hasUpdate: false,
			localModified: false,
			localVersion: "1.2.0",
		});
		expect(store.getState().library.find((item) => item.name === "bad-skill")?.hasUpdate).toBe(true);
		expect(store.getState().skills.find((item) => item.name === "canvas-design")?.category).toBe("内容创作");
	});
});

describe("skill editor save ownership", () => {
	it("keeps edits made during a save and allows retry after a failure", async () => {
		const store = createSkillsStore();
		const pending = deferred<void>();
		mocks.saveSkillFile.mockReturnValueOnce(pending.promise);
		store.setState({ selectedSkill: "demo", currentFile: file("notes.md"), isEditing: true, editBuffer: "v1" });
		const saving = store.getState().saveFile();
		store.getState().updateEditBuffer("v2");
		pending.resolve();
		await saving;
		expect(store.getState()).toMatchObject({ isEditing: true, editBuffer: "v2", currentFile: { content: "v1" } });
		mocks.saveSkillFile.mockRejectedValueOnce(new Error("disk full"));
		await store.getState().saveFile();
		expect(store.getState()).toMatchObject({ error: "disk full", isSaving: false, isEditing: true, editBuffer: "v2" });
		await store.getState().saveFile();
		expect(store.getState()).toMatchObject({ error: null, isEditing: false, currentFile: { content: "v2" } });
	});

	it("ignores a response from an older opening of the same file", async () => {
		const store = createSkillsStore();
		const pending = deferred<void>();
		mocks.saveSkillFile.mockReturnValueOnce(pending.promise);
		store.setState({ selectedSkill: "demo", currentFile: file("notes.md"), isEditing: true, editBuffer: "old" });
		const saving = store.getState().saveFile();
		store.setState({ currentFile: file("notes.md"), editBuffer: "fresh" });
		pending.resolve();
		await saving;
		expect(store.getState()).toMatchObject({ isEditing: true, editBuffer: "fresh", currentFile: { content: "notes.md" } });
	});
});
