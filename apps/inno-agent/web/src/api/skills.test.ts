import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineSkillHtml } from "./skills.js";

describe("inlineSkillHtml", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("preserves replacement-pattern metacharacters and escapes closing script/style tags", async () => {
		const files = new Map<string, string>([
			["assets/theme.css", 'body::after { content: "$& $$ </style>"; }'],
			["assets/app.js", 'const tpl = "$& $$ </script>"; console.log(tpl);'],
		]);

		vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
			const path = new URL(String(input), "http://localhost").searchParams.get("path") ?? "";
			const content = files.get(path);
			return new Response(
				JSON.stringify(content === undefined ? { error: "not found" } : { path, name: path, kind: "text", content }),
				{ status: content === undefined ? 404 : 200, headers: { "Content-Type": "application/json" } },
			);
		}));

		const html = [
			'<link rel="stylesheet" href="./assets/theme.css">',
			'<script defer src="./assets/app.js"></script>',
		].join("\n");

		const result = await inlineSkillHtml("demo-skill", html, "index.html");

		expect(result).toContain('<style>body::after { content: "$& $$ <\\/style>"; }</style>');
		expect(result).toContain('<script defer>const tpl = "$& $$ <\\/script>"; console.log(tpl);</script>');
	});
});
