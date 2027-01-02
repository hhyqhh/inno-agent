// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
	injectPreviewNavigationGuard,
	injectRestrictedHead,
	RESTRICTED_PREVIEW_CSP,
	sanitizeSvgMarkup,
	sanitizeTableHtml,
} from "./sanitize-markup.js";

describe("sanitizeSvgMarkup", () => {
	it("strips script elements and event handler attributes", () => {
		const input = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10" onclick="alert(2)" /></svg>';
		const sanitized = sanitizeSvgMarkup(input);
		expect(sanitized).toBeTruthy();
		expect(sanitized).not.toContain("script");
		expect(sanitized).not.toContain("onload");
		expect(sanitized).not.toContain("onclick");
		expect(sanitized).toContain("<rect");
	});

	it("strips external image/anchor URLs and unsafe styles", () => {
		const input = '<svg xmlns="http://www.w3.org/2000/svg"><style>@import "https://evil.test/x.css";</style><image href="https://evil.test/a.png" /><rect style="background:url(https://evil.test/b)" /></svg>';
		const sanitized = sanitizeSvgMarkup(input)!;
		expect(sanitized).not.toContain("@import");
		expect(sanitized).not.toContain("https://evil.test");
	});

	it("preserves benign Mermaid foreignObject labels only when allowForeignObject is enabled", () => {
		const input = '<svg xmlns="http://www.w3.org/2000/svg"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="5" refY="5" orient="auto"><path d="M 0 0 L 10 5 z" /></marker></defs><foreignObject width="100" height="24"><div xmlns="http://www.w3.org/1999/xhtml" class="label" onclick="alert(1)"><span class="nodeLabel">Step 1</span><script>alert(2)</script><img src="x" onerror="alert(3)" /><a href="javascript:alert(4)">bad</a></div></foreignObject></svg>';
		expect(sanitizeSvgMarkup(input)).not.toContain("foreignObject");

		const mermaidSafe = sanitizeSvgMarkup(input, { allowForeignObject: true })!;
		expect(mermaidSafe).toContain("foreignObject");
		expect(mermaidSafe).toContain("Step 1");
		expect(mermaidSafe).toContain('refX="5"');
		expect(mermaidSafe).not.toContain("script");
		expect(mermaidSafe).not.toContain("onclick");
		expect(mermaidSafe).not.toContain("onerror");
		expect(mermaidSafe).not.toContain("javascript:");
	});

	it("blocks <style onload>, root <svg style=url(...)>, and CSS hex escape bypasses", () => {
		const input = '<svg xmlns="http://www.w3.org/2000/svg" style="background:url(https://evil.test/root.png)"><style onload="alert(1)">.a { fill: red; }</style><style>.b { background: \\75 rl(https://evil.test/esc.png); }</style><rect width="10" height="10" /></svg>';
		const sanitized = sanitizeSvgMarkup(input)!;
		expect(sanitized).not.toContain("onload");
		expect(sanitized).not.toContain("evil.test");
		expect(sanitized).not.toContain("\\75");
		expect(sanitized).toContain(".a { fill: red; }");
	});

	it("neutralizes CDATA mXSS breakouts in <style> and <title> while keeping benign CSS combinators", () => {
		const xss = '<svg xmlns="http://www.w3.org/2000/svg"><!-- comment --><?pi x?><style><![CDATA[</style><script>alert(1)</script>]]></style><title><![CDATA[</title><img src=x onerror=alert(2)>]]></title><rect width="10" height="10" /></svg>';
		const sanitized = sanitizeSvgMarkup(xss)!;
		expect(sanitized).not.toContain("<![CDATA[");
		expect(sanitized).not.toContain("<!--");
		expect(sanitized).not.toContain("<?pi");
		expect(sanitized).not.toContain("<script>");
		expect(sanitized).not.toContain("<img");
		const benign = '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[svg > rect { fill: red; }]]></style><rect width="10" height="10" /></svg>';
		const sanitizedBenign = sanitizeSvgMarkup(benign)!;
		expect(sanitizedBenign).not.toContain("<![CDATA[");
		expect(sanitizedBenign).toContain("fill: red");
	});

	it("blocks CSS image-set, -webkit-image-set, image, and cross-fade functions while preserving benign CSS", () => {
		const input = [
			'<svg xmlns="http://www.w3.org/2000/svg">',
			'<style>.a { background-image: image-set("http://127.0.0.1/api/secret" 1x); }</style>',
			'<style>.b { background-image: -webkit-image-set("https://evil.test/x.png" 1x); }</style>',
			'<rect style="background-image: image-set(\'http://127.0.0.1/r.png\' 1x)" width="10" height="10" />',
			'<circle style="background: image(\'https://evil.test/i.png\')" r="5" />',
			'<ellipse style="background: cross-fade(\'https://evil.test/c.png\', \'https://evil.test/d.png\', 50%)" rx="4" ry="2" />',
			'<path style="background-image: none; fill: green;" d="M0 0h10" />',
			"</svg>",
		].join("");
		const sanitized = sanitizeSvgMarkup(input)!;
		expect(sanitized).not.toMatch(/image-set/i);
		expect(sanitized).not.toContain("127.0.0.1");
		expect(sanitized).not.toContain("evil.test");
		expect(sanitized).toContain("background-image: none; fill: green;");
	});
});

describe("injectRestrictedHead", () => {
	it("cannot be bypassed by HTML comments containing <head> or meta refresh tags", () => {
		const input = '<!-- <head> --><script>fetch("https://evil.test")</script><head><meta http-equiv="refresh" content="0;url=https://evil.test"></head><body>hi</body>';
		const output = injectRestrictedHead(input, RESTRICTED_PREVIEW_CSP);
		const doc = new DOMParser().parseFromString(output, "text/html");
		const cspMeta = doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
		expect(cspMeta?.getAttribute("content")).toBe(RESTRICTED_PREVIEW_CSP);
		expect(doc.querySelector('meta[http-equiv="refresh"]')).toBeNull();
	});
});

describe("injectPreviewNavigationGuard", () => {
	it("injects click, form submit, and window.open guards into interactive preview HTML", () => {
		const input = '<!doctype html><html><head><title>Demo</title></head><body><a href="https://evil.test">go</a></body></html>';
		const output = injectPreviewNavigationGuard(input);
		const doc = new DOMParser().parseFromString(output, "text/html");
		const guardScript = doc.head.querySelector("script")?.textContent ?? "";
		expect(guardScript).toContain("a[href],area[href]");
		expect(guardScript).toContain('"submit"');
		expect(guardScript).toContain("window.open");
		expect(doc.body.textContent).toContain("go");
	});
});

describe("sanitizeTableHtml", () => {
	it("returns sanitized rows only for a table section, omitting wrappers and non-table content", () => {
		const html = '<p>Extra</p><table><tr><td onclick="bad()"><img src="x">Value</td></tr></table>';
		expect(sanitizeTableHtml(html, { rowsOnly: true })).toBe("<tr><td>Value</td></tr>");
		expect(sanitizeTableHtml("<p>Extra</p>", { rowsOnly: true })).toBe("");
	});

	it("preserves safe table structure and colspan/rowspan while stripping XSS payloads", () => {
		const input = '<table id="sheet-S1" onclick="alert(1)"><tr><td colspan="2" rowspan="1" style="background:red"><script>alert(1)</script><img src="x" onerror="alert(2)" /><a href="javascript:alert(3)" onmouseover="alert(4)">Total</a></td></tr></table>';
		const sanitized = sanitizeTableHtml(input);
		expect(sanitized).toContain('id="sheet-S1"');
		expect(sanitized).toContain('colspan="2"');
		expect(sanitized).toContain('rowspan="1"');
		expect(sanitized).toContain("Total");
		expect(sanitized).not.toContain("<script");
		expect(sanitized).not.toContain("alert(1)");
		expect(sanitized).not.toContain("<img");
		expect(sanitized).not.toContain("onerror");
		expect(sanitized).not.toContain("onclick");
		expect(sanitized).not.toContain("onmouseover");
		expect(sanitized).not.toContain("javascript:");
		expect(sanitized).not.toContain("style=");
	});
});
