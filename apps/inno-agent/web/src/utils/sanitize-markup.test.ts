// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeSvgMarkup, sanitizeTableHtml } from "./sanitize-markup.js";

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
});

describe("sanitizeTableHtml", () => {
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
