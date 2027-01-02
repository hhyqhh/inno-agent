const SVG_ALLOWED_ELEMENTS = new Set([
	"svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
	"text", "tspan", "title", "desc", "defs", "symbol", "use", "image", "marker",
	"lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "style",
	"filter", "fegaussianblur", "feoffset", "femerge", "femergenode", "fecolormatrix",
]);

const SVG_ALLOWED_ATTRIBUTES = new Set([
	"xmlns", "xmlns:xlink", "xml:space", "viewbox", "preserveaspectratio", "width", "height", "x", "y", "x1", "x2", "y1", "y2",
	"cx", "cy", "r", "rx", "ry", "d", "dx", "dy", "points", "pathlength", "transform",
	"fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap",
	"stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "opacity", "color", "offset",
	"stop-color", "stop-opacity", "font-family", "font-size", "font-style", "font-weight", "text-anchor",
	"dominant-baseline", "alignment-baseline", "baseline-shift", "letter-spacing", "word-spacing",
	"clip-path", "clip-rule", "mask", "filter", "marker-start", "marker-mid", "marker-end",
	"markerwidth", "markerheight", "refx", "refy", "orient", "markerunits",
	"gradientunits", "gradienttransform", "patternunits", "patterntransform", "stddeviation",
	"id", "class", "style", "href", "xlink:href", "role", "aria-label", "aria-hidden", "aria-roledescription",
]);

const FOREIGN_OBJECT_ALLOWED_ELEMENTS = new Set([
	"div", "span", "p", "br", "b", "strong", "i", "em", "u", "s", "code", "pre",
	"ul", "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "blockquote", "hr",
]);

const FOREIGN_OBJECT_ALLOWED_ATTRIBUTES = new Set([
	"xmlns", "id", "class", "style", "dir", "colspan", "rowspan", "span", "scope",
]);

export interface SanitizeSvgOptions {
	/** Allow benign HTML text formatting inside Mermaid `<foreignObject>` labels while stripping active elements/scripts. */
	allowForeignObject?: boolean;
}

/** Reject CSS escapes (`\75rl`), `@import`, IE `expression()`, `javascript:`, external `url(...)`, and CSS image functions. */
const DANGEROUS_CSS_RE = /\\|@import|expression\s*\(|javascript\s*:|url\s*\(\s*(?!['"]?#)|(?:^|[^\w-])(?:-webkit-)?image-set\s*\(|(?:^|[^\w-])(?:image|cross-fade)\s*\(/i;

function hasForeignObjectAncestor(element: Element): boolean {
	let current = element.parentElement;
	while (current) {
		if (current.localName.toLowerCase() === "foreignobject") return true;
		current = current.parentElement;
	}
	return false;
}

function sanitizeSvgElementAttributes(element: Element): void {
	for (const attribute of Array.from(element.attributes)) {
		const name = attribute.name.toLowerCase();
		const value = attribute.value.trim();
		if (!SVG_ALLOWED_ATTRIBUTES.has(name) || name.startsWith("on")) {
			element.removeAttribute(attribute.name);
			continue;
		}
		if ((name === "href" || name === "xlink:href") && !/^#[-\w:.]+$/.test(value) && !/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(value)) {
			element.removeAttribute(attribute.name);
			continue;
		}
		if (/^(?:fill|stroke|filter|clip-path|mask|marker-start|marker-mid|marker-end)$/.test(name) && /url\s*\(/i.test(value) && !/^url\(\s*['"]?#[-\w:.]+['"]?\s*\)$/i.test(value)) {
			element.removeAttribute(attribute.name);
			continue;
		}
		if (name === "style" && DANGEROUS_CSS_RE.test(value)) {
			element.removeAttribute(attribute.name);
		}
	}
}

/**
 * Sanitize untrusted SVG markup using an explicit element and attribute allowlist.
 * Returns null when the input is not valid SVG or DOMParser is unavailable.
 */
export function sanitizeSvgMarkup(source: string, options: SanitizeSvgOptions = {}): string | null {
	if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") return null;
	const documentNode = new DOMParser().parseFromString(source, "image/svg+xml");
	const root = documentNode.documentElement;
	if (root.localName.toLowerCase() !== "svg" || documentNode.querySelector("parsererror")) {
		return null;
	}

	// Replace CDATA sections with plain text nodes (so XMLSerializer escapes `<`/`>`/`&`
	// and prevents XML-to-HTML mXSS breakouts in <style>/<title>/<desc>), and drop comments/PIs.
	const normalizeNonElementNodes = (parent: Node) => {
		for (const child of Array.from(parent.childNodes)) {
			if (child.nodeType === 4) {
				parent.replaceChild(documentNode.createTextNode(child.nodeValue ?? ""), child);
			} else if (child.nodeType === 7 || child.nodeType === 8) {
				parent.removeChild(child);
			} else if (child.nodeType === 1) {
				normalizeNonElementNodes(child);
			}
		}
	};
	normalizeNonElementNodes(root);

	const allowForeignObject = options.allowForeignObject === true;
	for (const element of Array.from(root.querySelectorAll("*"))) {
		if (!root.contains(element)) continue;
		const tag = element.localName.toLowerCase();
		const insideForeignObject = allowForeignObject && hasForeignObjectAncestor(element);
		if (insideForeignObject) {
			if (!FOREIGN_OBJECT_ALLOWED_ELEMENTS.has(tag)) {
				element.remove();
				continue;
			}
			for (const attribute of Array.from(element.attributes)) {
				const name = attribute.name.toLowerCase();
				const value = attribute.value.trim();
				if (!FOREIGN_OBJECT_ALLOWED_ATTRIBUTES.has(name) || name.startsWith("on")) {
					element.removeAttribute(attribute.name);
					continue;
				}
				if (name === "style" && DANGEROUS_CSS_RE.test(value)) {
					element.removeAttribute(attribute.name);
				}
			}
			continue;
		}
		if (tag === "foreignobject") {
			if (!allowForeignObject) {
				element.remove();
				continue;
			}
		} else if (!SVG_ALLOWED_ELEMENTS.has(tag)) {
			element.remove();
			continue;
		}
		if (tag === "style") {
			// Strip ALL attributes on <style> (blocks `<style onload=...>`) before
			// validating CSS text against escapes and external fetches.
			for (const attribute of Array.from(element.attributes)) {
				element.removeAttribute(attribute.name);
			}
			const css = element.textContent ?? "";
			if (DANGEROUS_CSS_RE.test(css) || /<\/style\b/i.test(css)) element.remove();
			continue;
		}
		sanitizeSvgElementAttributes(element);
	}
	// Apply the exact same attribute + style/href/url sanitizer to the root <svg>.
	sanitizeSvgElementAttributes(root);
	return new XMLSerializer().serializeToString(root);
}

const TABLE_DANGEROUS_ELEMENTS = new Set([
	"script", "style", "iframe", "object", "embed", "svg", "math",
	"template", "noscript", "textarea", "title", "xmp", "form",
	"input", "button", "select", "option", "img", "video", "audio",
	"source", "track", "link", "meta", "base",
]);

const TABLE_ALLOWED_ELEMENTS = new Set([
	"table", "thead", "tbody", "tfoot", "tr", "th", "td",
	"colgroup", "col", "caption", "br", "span", "b", "strong",
	"i", "em", "u", "s", "sub", "sup",
]);

const TABLE_ALLOWED_ATTRIBUTES = new Set([
	"id", "colspan", "rowspan", "span", "scope",
]);

function sanitizeTableNode(node: ChildNode): void {
	if (node.nodeType === 3) return;
	if (node.nodeType !== 1) {
		node.remove();
		return;
	}
	const element = node as Element;
	const tag = element.tagName.toLowerCase();
	if (TABLE_DANGEROUS_ELEMENTS.has(tag)) {
		element.remove();
		return;
	}
	for (const child of Array.from(element.childNodes)) {
		sanitizeTableNode(child);
	}
	if (!TABLE_ALLOWED_ELEMENTS.has(tag)) {
		while (element.firstChild) {
			element.before(element.firstChild);
		}
		element.remove();
		return;
	}
	for (const attribute of Array.from(element.attributes)) {
		if (!TABLE_ALLOWED_ATTRIBUTES.has(attribute.name.toLowerCase())) {
			element.removeAttribute(attribute.name);
		}
	}
}

export const RESTRICTED_PREVIEW_CSP = [
	"default-src 'none'",
	"img-src data: blob:",
	"media-src data: blob:",
	"style-src 'unsafe-inline'",
	"font-src data:",
	"form-action 'none'",
	"base-uri 'none'",
].join("; ");

export const INTERACTIVE_PREVIEW_CSP = [
	RESTRICTED_PREVIEW_CSP,
	"script-src 'unsafe-inline'",
	"connect-src 'none'",
	"frame-src 'none'",
	"worker-src 'none'",
].join("; ");

const PREVIEW_NAV_GUARD_BODY = `(function(){
function scrollToId(id){
  if(!id){ window.scrollTo(0,0); return; }
  var t=document.getElementById(id)||document.getElementsByName(id)[0];
  if(t&&t.scrollIntoView) t.scrollIntoView({behavior:"smooth",block:"start"});
}
try{ window.open=function(){ return null; }; }catch(_e){}
document.addEventListener("click",function(ev){
  var a=ev.target&&ev.target.closest&&ev.target.closest("a[href],area[href]");
  if(!a) return;
  var href=a.getAttribute("href");
  if(href&&(href==="#"||href.charAt(0)==="#")){ev.preventDefault();scrollToId(href.slice(1));return;}
  ev.preventDefault();
},true);
document.addEventListener("submit",function(ev){
  if(ev.target) ev.preventDefault();
},true);
})();`;

/**
 * Inject a shared link/form/popup navigation guard at the top of `<head>` for
 * interactive (`allow-scripts`) srcDoc previews so clicked links, forms, and
 * `window.open()` cannot navigate the preview iframe off `about:srcdoc`.
 */
export function injectPreviewNavigationGuard(html: string): string {
	if (typeof DOMParser !== "undefined") {
		const doc = new DOMParser().parseFromString(html, "text/html");
		const script = doc.createElement("script");
		script.textContent = PREVIEW_NAV_GUARD_BODY;
		const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.documentElement.firstChild);
		head.insertBefore(script, head.firstChild);
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	const guardScript = `<script>${PREVIEW_NAV_GUARD_BODY}</` + `script>`;
	return html.replace(/<head([^>]*)>/i, `<head$1>${guardScript}`);
}

function stripMetaRefresh(html: string): string {
	if (typeof DOMParser !== "undefined") {
		const doc = new DOMParser().parseFromString(html, "text/html");
		let removed = false;
		for (const meta of Array.from(doc.querySelectorAll("meta[http-equiv]"))) {
			if ((meta.getAttribute("http-equiv") ?? "").trim().toLowerCase() === "refresh") {
				meta.remove();
				removed = true;
			}
		}
		if (!removed) return html;
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	return html.replace(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*\bhttp-equiv\s*=\s*(?:["']?\s*(?:refresh|&#(?:0*114|x0*72);?))/gi, "<!-- stripped-meta-refresh --><meta data-stripped ");
}

/**
 * Inject a strict CSP `<meta>` tag at the top of `<head>` (creating one if absent)
 * and strip `<meta http-equiv="refresh">` redirects for untrusted HTML srcDoc previews.
 *
 * Uses `DOMParser` so HTML comments like `<!-- <head> -->` or quoted `>` inside
 * attributes can never trick regex injection into commenting out the CSP meta tag.
 */
export function injectRestrictedHead(html: string, csp = RESTRICTED_PREVIEW_CSP): string {
	if (typeof DOMParser !== "undefined") {
		const doc = new DOMParser().parseFromString(html, "text/html");
		for (const meta of Array.from(doc.querySelectorAll("meta[http-equiv]"))) {
			const equiv = (meta.getAttribute("http-equiv") ?? "").trim().toLowerCase();
			if (equiv === "refresh") meta.remove();
		}
		const cspMeta = doc.createElement("meta");
		cspMeta.setAttribute("http-equiv", "Content-Security-Policy");
		cspMeta.setAttribute("content", csp);
		const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement("head"), doc.documentElement.firstChild);
		head.insertBefore(cspMeta, head.firstChild);
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : "<!DOCTYPE html>";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	const safeHtml = stripMetaRefresh(html).replace(/<!--[\s\S]*?-->/g, "");
	const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
	if (/<head(?:\s[^>]*)?>/i.test(safeHtml)) {
		return safeHtml.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${meta}`);
	}
	if (/<html(?:\s[^>]*)?>/i.test(safeHtml)) {
		return safeHtml.replace(/<html(?:\s[^>]*)?>/i, (htmlTag) => `${htmlTag}<head>${meta}</head>`);
	}
	return `<head>${meta}</head>${safeHtml}`;
}

/**
 * Sanitize HTML table markup (such as SheetJS sheet_to_html output) so untrusted
 * spreadsheets cannot inject scripts, event handlers, or active content.
 */
export function sanitizeTableHtml(html: string, options?: { rowsOnly: boolean }): string {
	if (!html || typeof DOMParser === "undefined") return "";
	const doc = new DOMParser().parseFromString(html, "text/html");
	for (const child of Array.from(doc.body.childNodes)) {
		sanitizeTableNode(child);
	}
	if (options?.rowsOnly) return doc.body.querySelector("table > tbody")?.innerHTML ?? "";
	return doc.body.innerHTML;
}
