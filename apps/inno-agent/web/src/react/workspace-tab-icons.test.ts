import { access, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
	resolveFileIconKind,
	resolvePreviewTabIconKind,
	splitHighlightSegments,
	WORKSPACE_TAB_ICON_ORDER,
	WORKSPACE_TAB_ICONS,
} from "./workspace-tab-icons.js";
import { buildSwitcherEntries, filterAndSortSwitcherEntries } from "./workspace-tab-switcher-model.js";
import type { TFunction } from "i18next";

const mockT = ((key: string, fallback?: string | Record<string, unknown>) =>
	typeof fallback === "string" ? fallback : key) as unknown as TFunction;

describe("workspace-tab-icons", () => {
	it("finds subagent tabs by label, type and agent in the switcher", () => {
		let closed = "";
		const entries = buildSwitcherEntries({
			orderedTabKeys: ["key"], conversationTab: false, conversationTitle: "", fileTabs: [],
			streamingPreview: null, btwTabs: [], terminalTabs: [], terminalTabTitle: () => "", workspaces: [],
			subagentTabs: [{ key: "key", agent: "scout", label: "README", status: "running" }],
			t: mockT, onClosePreview: () => {}, onCloseStream: () => {}, onCloseBtw: () => {}, onCloseTerminal: () => {},
			onCloseSubagent: (key) => { closed = key; },
		});
		for (const query of ["scout", "readme", "子代理", "subagent"]) {
			expect(filterAndSortSwitcherEntries(entries, query, "group", new Map())[0]?.iconKind).toBe("subagent");
		}
		entries[0].onClose?.();
		expect(closed).toBe("key");
	});

	it("bundles all 14 gradient SVG icons under public/tab-icons/ and passes SVG hygiene", async () => {
		expect(WORKSPACE_TAB_ICON_ORDER).toHaveLength(14);
		const dir = new URL("../../public/tab-icons/", import.meta.url);
		for (const id of WORKSPACE_TAB_ICON_ORDER) {
			expect(WORKSPACE_TAB_ICONS[id]).toBe(`/tab-icons/${id}.svg`);
			const fileUrl = new URL(`${id}.svg`, dir);
			await expect(access(fileUrl)).resolves.toBeUndefined();
			const svg = await readFile(fileUrl, "utf8");
			expect(svg.startsWith("<svg "), id).toBe(true);
			expect(svg, id).not.toMatch(/currentColor|<title|="True"|="False"/);
			expect(svg.length, id).toBeLessThan(4096);
		}
	});

	it("maps file extensions to the expected icon kinds with neutral file fallback", () => {
		expect(resolvePreviewTabIconKind("复习手册.docx")).toBe("doc");
		expect(resolvePreviewTabIconKind("题库.PDF")).toBe("pdf");
		expect(resolvePreviewTabIconKind("课件.pptx")).toBe("slide");
		expect(resolvePreviewTabIconKind("成绩.xlsx")).toBe("sheet");
		expect(resolvePreviewTabIconKind("data.csv")).toBe("sheet");
		expect(resolvePreviewTabIconKind("data.tsv")).toBe("sheet");
		expect(resolvePreviewTabIconKind("diagram.png")).toBe("image");
		expect(resolvePreviewTabIconKind("vector.svg")).toBe("image");
		expect(resolvePreviewTabIconKind("print_examples.py")).toBe("code");
		expect(resolvePreviewTabIconKind("App.tsx")).toBe("code");
		expect(resolvePreviewTabIconKind("notes.md")).toBe("md");
		expect(resolvePreviewTabIconKind("approval-card-demo.txt")).toBe("note");
		expect(resolvePreviewTabIconKind("server.log")).toBe("note");
		expect(resolvePreviewTabIconKind("archive.bin")).toBe("file");
		expect(resolvePreviewTabIconKind("Makefile")).toBe("file");
	});

	it("prefers extension over coarse attachment kind so .txt and .md never render as Word", () => {
		expect(resolveFileIconKind({ kind: "doc", ext: ".txt" })).toBe("note");
		expect(resolveFileIconKind({ kind: "doc", ext: ".md" })).toBe("md");
		expect(resolveFileIconKind({ kind: "doc", ext: ".docx" })).toBe("doc");
		expect(resolveFileIconKind({ kind: "file", ext: ".zip" })).toBe("file");
		expect(resolveFileIconKind({ kind: "doc" })).toBe("doc");
		expect(resolveFileIconKind({ kind: "xls" })).toBe("sheet");
		expect(resolveFileIconKind({ kind: "ppt" })).toBe("slide");
		expect(resolveFileIconKind({ kind: "pdf" })).toBe("pdf");
		expect(resolveFileIconKind({ kind: "image" })).toBe("image");
		expect(resolveFileIconKind({ kind: "file", isCode: true })).toBe("code");
	});

	it("splits highlight segments case-insensitively across multiple matches", () => {
		expect(splitHighlightSegments("Print_print.py", "print")).toEqual([
			{ text: "Print", match: true },
			{ text: "_", match: false },
			{ text: "print", match: true },
			{ text: ".py", match: false },
		]);
		expect(splitHighlightSegments("a.ts", "")).toEqual([{ text: "a.ts", match: false }]);
		expect(splitHighlightSegments("a.ts", "zzz")).toEqual([{ text: "a.ts", match: false }]);
	});

	it("disambiguates duplicate filenames, supports bilingual type search, and sorts by MRU", () => {
		const tabOne = {
			path: "docs/guide.docx",
			name: "guide.docx",
			workspaceId: "ws-1",
			isLoading: false,
			isEditing: false,
			isSaving: false,
			editBuffer: "",
			error: "",
			requestId: 1,
			file: null,
		};
		const tabTwo = {
			...tabOne,
			workspaceId: "ws-2",
			path: "archive/guide.docx",
		};
		const sheetTab = {
			...tabOne,
			workspaceId: "ws-1",
			path: "scores.xlsx",
			name: "scores.xlsx",
		};
		const entries = buildSwitcherEntries({
			orderedTabKeys: [
				JSON.stringify(["ws-1", "docs/guide.docx"]),
				JSON.stringify(["ws-2", "archive/guide.docx"]),
				JSON.stringify(["ws-1", "scores.xlsx"]),
			],
			conversationTab: false,
			conversationTitle: "",
			fileTabs: [tabOne, tabTwo, sheetTab],
			streamingPreview: null,
			btwTabs: [],
			terminalTabs: [],
			btwTabTitle: () => "",
			terminalTabTitle: () => "",
			workspaces: [
				{ id: "ws-1", name: "First" },
				{ id: "ws-2", name: "Second" },
			],
			t: mockT,
			onClosePreview: () => {},
			onCloseStream: () => {},
			onCloseBtw: () => {},
			onCloseTerminal: () => {},
		});

		expect(entries[0].showSubtitleByDefault).toBe(true);
		expect(entries[0].subtitle).toBe("First / docs");
		expect(entries[1].subtitle).toBe("Second / archive");
		expect(entries[2].showSubtitleByDefault).toBe(false);

		const byType = filterAndSortSwitcherEntries(entries, "表格", "order", new Map());
		expect(byType.map((entry) => entry.title)).toEqual(["scores.xlsx"]);

		const recency = new Map<string, number>([
			[entries[2].key, 10],
			[entries[0].key, 5],
		]);
		const sorted = filterAndSortSwitcherEntries(entries, "", "recent", recency);
		expect(sorted.map((entry) => entry.key)).toEqual([entries[2].key, entries[0].key, entries[1].key]);
	});
});
