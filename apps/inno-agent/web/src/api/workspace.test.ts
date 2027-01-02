import { afterEach, describe, expect, it, vi } from "vitest";

import {
	inlineWorkspaceHtml,
	normalizeWorkspaceRelativePath,
	saveWorkspaceFile,
	saveWorkspaceFileBinary,
	uploadWorkspaceFiles,
	uploadWorkspaceSkill,
	workspaceFileUrl,
} from "./workspace.js";

describe("inlineWorkspaceHtml", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("inlines relative CSS and JavaScript while rebasing CSS asset URLs", async () => {
		const files = new Map<string, string>([
			[
				"reports/assets/site.css",
				[
					'.logo { background: url("../images/logo.svg#mark"); }',
					'.remote { background: url("https://cdn.example.com/bg.png"); }',
					'.embedded { background: url(data:image/png;base64,abc); }',
				].join("\n"),
			],
			["reports/summary/scripts/app.js", 'const marker = "$&"; console.log(marker);'],
		]);

		const fetchMock = vi.fn(async (input: string | URL | Request) => {
			const url = new URL(String(input), "http://localhost");
			const path = url.searchParams.get("path") ?? "";
			const content = files.get(path);
			return new Response(
				JSON.stringify(content === undefined
					? { error: "not found" }
					: { path, name: path.split("/").at(-1), kind: "text", content }),
				{
					status: content === undefined ? 404 : 200,
					headers: { "Content-Type": "application/json" },
				},
			);
		});
		vi.stubGlobal("fetch", fetchMock);

		const result = await inlineWorkspaceHtml(
			[
				'<link rel="stylesheet" href="../assets/site.css?v=3#theme">',
				'<script defer src="./scripts/app.js?cache=1"></script>',
			].join("\n"),
			"reports/summary/index.html",
			"course 1",
		);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls.map(([input]) => input)).toEqual([
			"/api/workspace/file?path=reports%2Fassets%2Fsite.css&workspaceId=course+1",
			"/api/workspace/file?path=reports%2Fsummary%2Fscripts%2Fapp.js&workspaceId=course+1",
		]);
		expect(result).toContain(
			'url("/api/workspace/raw?path=reports%2Fimages%2Flogo.svg&workspaceId=course+1#mark")',
		);
		expect(result).toContain('url("https://cdn.example.com/bg.png")');
		expect(result).toContain("url(data:image/png;base64,abc)");
		expect(result).toContain('<script defer>const marker = "$&"; console.log(marker);</script>');
		expect(result).not.toContain("site.css?v=3#theme");
		expect(result).not.toContain("app.js?cache=1");
	});

	it.each([
		["absolute http URL", "https://cdn.example.com/site.css"],
		["absolute https URL", "http://cdn.example.com/site.css"],
		["protocol-relative URL", "//cdn.example.com/site.css"],
		["root-relative URL", "/static/site.css"],
		["data URL", "data:text/css,body{}"],
		["blob URL", "blob:https://example.com/id"],
		["non-http scheme", "mailto:a@b.c"],
		["query-only ref", "?v=3"],
		["fragment-only ref", "#theme"],
	])("leaves %s untouched", async (_label, href) => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const tag = `<link rel="stylesheet" href="${href}">`;

		const result = await inlineWorkspaceHtml(tag, "index.html");

		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toBe(tag);
	});

	it("does not inline a script referenced from a stylesheet link tag", async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		const tag = '<link rel="stylesheet" href="app.js">';

		const result = await inlineWorkspaceHtml(tag, "index.html");

		expect(fetchMock).not.toHaveBeenCalled();
		expect(result).toBe(tag);
	});

	it("resolves Windows-style backslash paths", async () => {
		const fetchMock = vi.fn(async (_input: string | URL | Request) =>
			new Response(
				JSON.stringify({ path: "assets\\site.css", name: "site.css", kind: "text", content: "body{}" }),
				{ status: 200, headers: { "Content-Type": "application/json" } },
			));
		vi.stubGlobal("fetch", fetchMock);

		const result = await inlineWorkspaceHtml(
			'<link rel="stylesheet" href="..\\assets\\site.css">',
			"reports\\summary\\index.html",
		);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("path=reports%2Fassets%2Fsite.css");
		expect(result).toContain("<style>body{}</style>");
	});

	it("escapes closing style and script tags inside inlined workspace assets", async () => {
		const files = new Map<string, string>([
			["site.css", 'body::after { content: "</style><script>alert(1)</script>"; }'],
			["app.js", 'const s = "</SCRIPT><img src=x>";'],
		]);
		vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
			const path = new URL(String(input), "http://localhost").searchParams.get("path") ?? "";
			const content = files.get(path);
			return new Response(JSON.stringify({ path, name: path, kind: "text", content }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}));

		const result = await inlineWorkspaceHtml(
			'<link rel="stylesheet" href="site.css"><script src="app.js"></script>',
			"index.html",
		);

		expect(result).toContain("<\\/style>");
		expect(result).toContain("<\\/script>");
		expect(result).not.toContain('content: "</style>');
		expect(result).not.toContain('const s = "</SCRIPT>');
	});
});

describe("workspace file paths", () => {
	it("removes presentation prefixes before building file URLs", () => {
		expect(normalizeWorkspaceRelativePath(" .\\docs\\paper.pdf ")).toBe("docs/paper.pdf");
		expect(workspaceFileUrl("./docs\\paper.pdf", "course 1")).toBe(
			"/api/workspace/raw?path=docs%2Fpaper.pdf&workspaceId=course+1",
		);
	});

	it("keeps absolute paths visible to the server boundary", () => {
		expect(normalizeWorkspaceRelativePath("/etc/passwd")).toBe("/etc/passwd");
	});
});

describe("workspace file writes", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([{ expectedContentHash: "b".repeat(64) }, { expectedUpdatedAt: "2026-01-01T00:00:00.000Z" }, { createOnly: true } as const])(
		"passes text save preconditions through to the server %j", async (version) => {
			const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => Response.json({ saved: true }));
			vi.stubGlobal("fetch", fetchMock);
			await saveWorkspaceFile("note.md", "", "ws", version);
			expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ path: "note.md", content: "", workspaceId: "ws", ...version });
		},
	);

	it("sends raw application/octet-stream on saveWorkspaceFileBinary, uploadWorkspaceFiles, and uploadWorkspaceSkill", async () => {
		const fetchMock = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
			const url = String(input);
			if (url.startsWith("/api/workspace/file?")) {
				return new Response(JSON.stringify({ path: "deck.pptx", saved: true, size: 4, updatedAt: "2026-01-01T00:00:00.000Z" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (url.startsWith("/api/workspace/upload?")) {
				return new Response(JSON.stringify({ uploaded: [{ name: "a.bin", path: "docs/a.bin", type: "file" }] }), {
					status: 201,
					headers: { "Content-Type": "application/json" },
				});
			}
			return new Response(JSON.stringify({ name: "my-skill", path: ".skills/my-skill", type: "directory" }), {
				status: 201,
				headers: { "Content-Type": "application/json" },
			});
		});
		vi.stubGlobal("fetch", fetchMock);

		const bytes = new Uint8Array([1, 2, 3, 4]);
		await saveWorkspaceFileBinary("deck.pptx", bytes, "ws-1", { confirmOverwrite: true, expectedContentHash: "a".repeat(64) });
		const firstInit = fetchMock.mock.calls[0]?.[1];
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/workspace/file?");
		expect(String(fetchMock.mock.calls[0]?.[0])).toContain("confirmOverwrite=1");
		expect(((firstInit?.headers ?? {}) as Record<string, string>)["Content-Type"]).toBe("application/octet-stream");
		expect(firstInit?.body).toBeInstanceOf(Blob);

		const blob = new Blob([bytes], { type: "application/octet-stream" });
		const uploaded = await uploadWorkspaceFiles([{ path: "docs/a.bin", file: blob }], "ws-1");
		const secondInit = fetchMock.mock.calls[1]?.[1];
		expect(uploaded.uploaded).toHaveLength(1);
		expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/api/workspace/upload?path=docs%2Fa.bin&workspaceId=ws-1");
		expect(((secondInit?.headers ?? {}) as Record<string, string>)["Content-Type"]).toBe("application/octet-stream");
		expect(secondInit?.body).toBe(blob);

		await uploadWorkspaceSkill("my-skill.zip", blob, "ws-1");
		const thirdInit = fetchMock.mock.calls[2]?.[1];
		expect(String(fetchMock.mock.calls[2]?.[0])).toBe("/api/workspace/skills/upload?fileName=my-skill.zip&workspaceId=ws-1");
		expect(((thirdInit?.headers ?? {}) as Record<string, string>)["Content-Type"]).toBe("application/octet-stream");
		expect(thirdInit?.body).toBe(blob);
	});
});
