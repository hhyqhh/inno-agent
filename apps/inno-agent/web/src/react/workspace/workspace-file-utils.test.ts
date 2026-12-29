import { describe, expect, it } from "vitest";
import {
	collectFolders,
	countFilesAndFolders,
	countFilesRecursive,
	EMPTY_DIRTY_PATHS,
	filterArboristTree,
	formatParentDir,
	parseDelimited,
	selectStableDirtyPaths,
	sortArboristNodes,
} from "./workspace-file-utils.js";

describe("parseDelimited", () => {
	it("treats mid-field quotes as literals and splits CRLF and standalone CR rows", () => {
		expect(parseDelimited('a,b"c,d\re,f\r\n"g,h",i', ",")).toEqual([
			["a", 'b"c', "d"],
			["e", "f"],
			["g,h", "i"],
		]);
	});
});

describe("workspace sidebar tree helpers", () => {
	const tree = [
		{ id: "notes.md", name: "notes.md", path: "notes.md", isLeaf: true, updatedAt: "2026-12-01T00:00:00Z" },
		{
			id: ".skills",
			name: ".skills",
			path: ".skills",
			isLeaf: false,
			updatedAt: "2026-12-03T00:00:00Z",
			children: [{ id: ".skills/a/SKILL.md", name: "SKILL.md", path: ".skills/a/SKILL.md", isLeaf: true }],
		},
		{
			id: "docs",
			name: "docs",
			path: "docs",
			isLeaf: false,
			updatedAt: "2026-12-02T00:00:00Z",
			children: [
				{ id: "docs/a.pdf", name: "a.pdf", path: "docs/a.pdf", isLeaf: true },
				{
					id: "docs/sub",
					name: "sub",
					path: "docs/sub",
					isLeaf: false,
					children: [{ id: "docs/sub/b.docx", name: "b.docx", path: "docs/sub/b.docx", isLeaf: true }],
				},
			],
		},
	];

	it("hides dot/system nodes and backup files by default and keeps them when toggled on", () => {
		const hidden = filterArboristTree(tree, false);
		expect(hidden.map((n) => n.name)).toEqual(["notes.md", "docs"]);
		const shown = filterArboristTree(tree, true);
		expect(shown.map((n) => n.name)).toEqual(["notes.md", ".skills", "docs"]);
	});

	it("counts recursive folder files and total files/folders", () => {
		const hidden = filterArboristTree(tree, false);
		expect(collectFolders(hidden).map((n) => n.path)).toEqual(["docs", "docs/sub"]);
		expect(countFilesRecursive(hidden[1])).toBe(2);
		expect(countFilesAndFolders(hidden)).toEqual({ files: 3, folders: 2 });
	});

	it("sorts by default (dirs first), recent, and name", () => {
		const hidden = filterArboristTree(tree, false);
		expect(sortArboristNodes(hidden, "default").map((n) => n.name)).toEqual(["docs", "notes.md"]);
		expect(sortArboristNodes(hidden, "recent").map((n) => n.name)).toEqual(["docs", "notes.md"]);
		expect(sortArboristNodes(hidden, "name").map((n) => n.name)).toEqual(["docs", "notes.md"]);
	});

	it("formats parent directory labels", () => {
		expect(formatParentDir("notes.md")).toBe("");
		expect(formatParentDir("docs/sub/b.docx")).toBe("docs/sub");
	});

	it("keeps dirty path Set reference stable while editing the same file", () => {
		const initial = selectStableDirtyPaths(
			[{ path: "notes.md", workspaceId: "ws-1", isEditing: true, editBuffer: "a", file: { content: "" } }],
			"ws-1",
			EMPTY_DIRTY_PATHS,
		);
		expect(Array.from(initial)).toEqual(["notes.md"]);

		const afterKeystroke = selectStableDirtyPaths(
			[{ path: "notes.md", workspaceId: "ws-1", isEditing: true, editBuffer: "ab", file: { content: "" } }],
			"ws-1",
			initial,
		);
		expect(afterKeystroke).toBe(initial);

		const afterSave = selectStableDirtyPaths(
			[{ path: "notes.md", workspaceId: "ws-1", isEditing: false, editBuffer: "ab", file: { content: "ab" } }],
			"ws-1",
			afterKeystroke,
		);
		expect(afterSave).toBe(EMPTY_DIRTY_PATHS);
	});
});
