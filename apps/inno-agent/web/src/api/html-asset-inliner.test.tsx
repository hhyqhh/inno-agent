import { describe, expect, it, vi } from "vitest";
import { inlineHtmlAssets } from "./html-asset-inliner.js";

describe("inlineHtmlAssets (DOMParser)", () => {
	it("inlines relative stylesheets and scripts, deduplicates fetches, and ignores non-css stylesheet links", async () => {
		const loadText = vi.fn(async (path: string) => {
			if (path === "app/style.css") return "body { color: red; } </style>";
			if (path === "app/main.js") return "console.log('ok'); </script>";
			return null;
		});
		const html = [
			"<!DOCTYPE html><html><head>",
			'<link rel="stylesheet" href="./style.css">',
			'<link rel="stylesheet" href="./style.css">',
			'<link rel="stylesheet" href="./not-css.js">',
			'<script type="module" src="./main.js"></script>',
			"</head><body><p>Hello</p></body></html>",
		].join("");

		const out = await inlineHtmlAssets({ html, filePath: "app/index.html", loadText });
		// Deduplicated: style.css fetched only once; .js stylesheet ignored.
		expect(loadText).toHaveBeenCalledTimes(2);
		expect(loadText).toHaveBeenCalledWith("app/style.css");
		expect(loadText).toHaveBeenCalledWith("app/main.js");
		expect(out).toContain("<style>body { color: red; } <\\/style></style>");
		expect(out).toContain('<script type="module">console.log(\'ok\'); <\\/script></script>');
		expect(out).not.toContain('href="./style.css"');
		expect(out).toContain('href="./not-css.js"');
	});

	it("enforces per-asset and cumulative total byte budgets", async () => {
		const loadText = vi.fn(async (path: string) => {
			if (path === "a.css") return "a".repeat(60);
			if (path === "b.css") return "b".repeat(60);
			if (path === "huge.css") return "h".repeat(200);
			return null;
		});
		const html = '<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="b.css"><link rel="stylesheet" href="huge.css">';
		const out = await inlineHtmlAssets({
			html,
			filePath: "index.html",
			loadText,
			maxAssetBytes: 100,
			maxTotalBytes: 100,
		});
		// a.css (60B) fits, b.css (60B) exceeds cumulative 100B, huge.css exceeds per-asset 100B.
		expect(out).toContain(`<style>${"a".repeat(60)}</style>`);
		expect(out).toContain('href="b.css"');
		expect(out).toContain('href="huge.css"');
	});
});
