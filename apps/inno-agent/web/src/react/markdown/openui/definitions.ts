import {
	additionalRules,
	componentGroups,
	examples,
	intelligentComponents,
	library as intelligentLibrary,
	promptOptions,
} from "@openuidev/intelligent-ui-library";
import { createLibrary, defineComponent, defineFunction, type ComponentGroup, type PromptOptions } from "@openuidev/react-lang";
import { z } from "zod/v4";

/**
 * OpenUI component catalogue backed directly by `@openuidev/intelligent-ui-library`.
 *
 * The safe base library enables the 48 local, non-iframe, non-external-media,
 * non-form components plus all pure client `@functions`. Higher-risk groups
 * (`HtmlView`, `Image`/`YouTube`, `Form`/`@ToAssistant`) stay off by default
 * and are opened individually via `plugins.generativeUi.capabilities`.
 *
 * The backend keeps a byte-identical frozen copy of the base prompt, each
 * capability addendum (`src/agent/generative-ui-prompt.ts`), and the strict
 * component JSON Schema (`src/agent/generative-ui-schema.ts`) so it never loads
 * React or `@openuidev/intelligent-ui-library` at runtime (only pure-JS
 * `@openuidev/lang-core` for `validate_openui`). `definitions.test.ts`
 * regenerates both artifacts and fails on any drift.
 */

export interface GenerativeUiCapabilities {
	/** Sandboxed HTML/canvas iframe widget (`HtmlView`). */
	htmlView: boolean;
	/** External media embeds (`Image`, `YouTube`). */
	externalMedia: boolean;
	/** Interactive `Form` with `@ToAssistant` submission handling. */
	forms: boolean;
}

export type GenerativeUiCapabilityKey = keyof GenerativeUiCapabilities;

export const DEFAULT_GENERATIVE_UI_CAPABILITIES: GenerativeUiCapabilities = {
	htmlView: false,
	externalMedia: false,
	forms: false,
};

const GENERATIVE_UI_ROOT = "Col";

const CAPABILITY_COMPONENTS: Record<GenerativeUiCapabilityKey, ReadonlySet<string>> = {
	htmlView: new Set(["HtmlView"]),
	externalMedia: new Set(["Image", "YouTube"]),
	forms: new Set(["Form"]),
};

const RISKY_RULE_PATTERNS: Record<GenerativeUiCapabilityKey, RegExp> = {
	htmlView: /\bHtmlView\b/,
	externalMedia: /\b(?:Image|YouTube|photo)\b/i,
	forms: /\bForm\b|@ToAssistant/,
};

const PREAMBLE =
	"OpenUI interactive card guide. Output a ```openui-lang fenced block only when the user asks for something visual or interactive; use plain Markdown otherwise. Always call `validate_openui(code)` before outputting a fence and fix every reported issue until `ok: true`.";

const CARD_DESCRIPTION =
	'Panel with a border; soft is a filled panel for summaries. Pass gap as the 3rd arg (`Card([children], null, 4)`), never the 2nd (`variant`).';
const BUTTON_DESCRIPTION =
	"icon is a lucide name. Pass a local action (@Set, @Reset or @OpenUrl); buttons without an action do nothing unless the Forms capability is enabled.";
const TEXT_SIZE_NOTE = ' Max size is "lg" (use Title for "xl"-"3xl").';
const LOCAL_ACTION_SECTION = [
	"## Action — Button Behavior",
	"",
	'An action wires a button click to local operations. Pass one @-prefixed step bare, e.g. Button("Reset", @Reset($count)). Put several steps in Action([...]), e.g. Button("Apply", Action([@Set($mode, "pro"), @Set($done, false)])). Steps execute in order.',
	"",
	"Available steps:",
	"- @OpenUrl(url: string) — Navigate to a URL",
	"- @Set(variable: $variable, value: any) — Set a $variable to a specific value",
	'- @Reset(variable: $variable) — Reset $variables to their declared defaults; pass several to reset each (e.g. @Reset($title, $priority) restores $title="" and $priority="medium")',
	"",
	'- An action can be assigned to a variable or inlined: Button("Go", onApply) and Button("Go", Action([...])) both work',
].join("\n");

// High-frequency library functions documented in full inside `openui_guide`;
// all remaining library functions stay enabled at runtime and are listed on one
// compact line to save ~6.5 KB of prompt tokens.
const CORE_PROMPT_FUNCTIONS = new Set([
	"Append",
	"Remove",
	"RemoveAt",
	"Update",
	"Toggle",
	"Includes",
	"Range",
	"Concat",
	"Pow",
	"Sqrt",
	"Clamp",
	"Percent",
	"Format",
	"Join",
	"Default",
]);

const INTERACTIVE_SVG_EXAMPLE = [
	"Example 2: Interactive split layout (controls + live Svg plot with immediate Slider feedback and flattened @Concat shapes):",
	"",
	"root = Col([head, main])",
	"$lr = 0.15",
	"$w0 = 0",
	'head = Col([Title("Gradient Descent", "xl"), Text("Drag sliders to move the start point and preview steps immediately.", "md", "muted")], 2)',
	"main = Grid([ctrl, visual], 2, 320, 3)",
	'ctrl = Card([Title("Controls", "md"), Slider($lr, 0.05, 0.95, 0.05, "Learning rate"), Slider($w0, 0, 6, 0.5, "Start w0"), Row([Caption("Step 1 w1"), Spacer(), Text(@Round(pts[1].w, 2) + "", "sm", null, "semibold")])], "soft", 3)',
	"pts = @Each(@Range(0, 6), \"k\", {k: k, w: 3 + ($w0 - 3) * @Pow(1 - 2 * $lr, k)})",
	"ptCoords = @Each(pts, \"p\", {k: p.k, x: 20 + p.w * 36, y: 150 - @Pow(p.w - 3, 2) * 12})",
	"dots = @Each(ptCoords, \"p\", Circle(p.x, p.y, p.k == 0 ? 5 : 3.5, p.k == 0 ? \"info\" : \"chart1\"))",
	'curveCoords = @Each(@Range(0, 25), "i", {w: i * 0.25})',
	'curve = @Join(@Each(curveCoords, "c", (20 + c.w * 36) + "," + (150 - @Pow(c.w - 3, 2) * 12)), " ")',
	'staticShapes = [Line(16, 150, 244, 150, "muted", 1), Polyline(curve, null, "info", 2), SvgText("w = 3", 128, 166, 10, "muted", "middle")]',
	'visual = Card([Row([Badge("lr = " + $lr, "info"), Spacer(), Badge(@Abs(1 - 2 * $lr) < 1 ? "Converging" : "Oscillating", @Abs(1 - 2 * $lr) < 1 ? "success" : "warning")], 2), Svg(@Concat(staticShapes, dots), "0 0 260 175", "Parabola with gradient descent points")], null, 3)',
].join("\n");

// Concise, high-signal rules replacing 7.7 KB of repetitive upstream prose.
const BASE_RULES = [
	"Every ```openui-lang fence must be a COMPLETE program starting with `root = Col(...)` (never output partial diffs; earlier interactive state is not sent back to you).",
	"Before outputting any ```openui-lang fence, call `validate_openui(code)` and fix every reported error or unresolved variable until `ok: true`. Verify every referenced variable is defined in this program.",
	'Keep cards compact and scannable: `Title "md"` for card headings (`"xl"`/`"2xl"` for page title or hero KPI), `Text "sm"` for short copy, `Badge` rows for quick facts, and `Row([Caption, Spacer, Text])` for label/value rows.',
	'Spacing tiers: leave `gap` unset on root `Col` and default `Card`; use gap 1-2 for tight pairs, 3-4 for groups. In `Card(children, variant?, gap?, padding?)`, `variant` (`"outline"` | `"soft"`) is arg 2, `gap` is arg 3, `padding` is arg 4 — never write `Card([...], 4)` (use `Card([...], null, 4)` or `Card([...])`).',
	'`Text` only accepts `size` `"xs"`, `"sm"`, `"md"` or `"lg"` (never `"xl"`, `"2xl"` or `"3xl"`); use `Title` for larger text.',
	"Keep interactive controls and their primary visual (`Chart` / `Svg`) visible side by side in `Grid([controlsCol, visualCard], 2, 320, 3)`; put explanations and detail tables below.",
	"Every `Slider` must immediately update a visible element, preview marker, or live KPI on the chart/panel — never defer a slider's effect until Reset or Step is clicked. Only user-editable inputs are `$variables`; derived values are plain statements. Guard counts/divisors with `@Clamp(@Default($x, 1), min, max)`.",
	'Control pitfalls: `cond ? a : b` picks values or components (there is no `@If`); `Select`/`SegmentedControl`/`RadioGroup` values are strings (write `$x * 1` before numeric `+`); give `SegmentedControl` an `onChange` when mode changes must update other `$variables`; inside `@Each`, inline the template and bind checkboxes via index or `Pressable` + `@Toggle`.',
	"Draw with Svg whenever a diagram, mechanism, geometry, step visual, or plot helps: keep `viewBox` compact (~240-320 wide), label shapes with `SvgText`, draw arrows with `Line` + `Polygon`, and drive motion with `$variables`. Flatten dynamic shapes with `@Concat(staticShapes, @Each(...))` (never nest `@Each` inside `Svg([...])`). `@Concat` joins 2-5 arrays (nest for 6+).",
	"Svg plot coordinate safety: compute `{x, y}` once in a shared array (e.g. `ptCoords = @Each(pts, \"p\", {k: p.k, x: ..., y: ...})`) and reuse `p.x`/`p.y` across `Circle`, `Polyline`, and tangent lines so curves and markers never drift apart. For curve sampling, write `w` explicitly before applying `f(w)` (e.g. `@Pow(w - 3, 2)`, never mixing `i`-step offsets with shifted axes), and verify `viewBox` fits both ends of the curve without flat `@Clamp` clipping. Prefer `Chart(\"line\", ...)` (or `HtmlView` when enabled) for complex math plots.",
	'Format numbers with `@Format` and percentages with `@Format(@Percent(part, total), "percent")`; use `@Today()` for relative dates and `@DaysBetween(a, b) > 0` to compare dates; call `@Random`/`@Pick`/`@Shuffle` only inside `@Set`. Use `Math` for LaTeX formulas (double backslashes).',
	"Keep all interactions local with `$variables` and `@Set`/`@Reset`/`@OpenUrl`. Do not emit `HtmlView`, `Image`, `YouTube`, `Form`, or `@ToAssistant` unless the optional capability section below enables them.",
];

const EXTRA_CAPABILITY_RULES: Record<GenerativeUiCapabilityKey, string[]> = {
	htmlView: [
		"HtmlView runs in a sandboxed iframe (`allow-scripts` only, no same-origin access) and may load external CDN assets.",
		"For multi-step numerical iterations, physics/canvas simulations, or animations needing a loop (where openui-lang has no loops), prefer HtmlView over approximating with static Svg.",
		"For `<canvas>` inside HtmlView, keep the backing store synced via `ResizeObserver` (ignoring 0x0 measurements) and map pointer coordinates from `getBoundingClientRect()` using the live logical canvas size so clicks stay aligned after layout or sidebar resizes.",
	],
	externalMedia: [
		"Image and YouTube trigger outbound HTTPS requests. Use them only with URLs or video IDs provided by the user or a tool in this conversation; never invent one.",
	],
	forms: [
		'@ToAssistant(message: string, context?: any) — Optional action step available inside Forms. Its message and form values are copied to the clipboard for user review rather than auto-sent.',
		"Form submission (`@ToAssistant`) is shown to the user and copied for review rather than auto-sent. Always keep a clear submit Button label inside Form.",
	],
};

function isComponentAllowed(name: string, capabilities: GenerativeUiCapabilities): boolean {
	for (const key of Object.keys(CAPABILITY_COMPONENTS) as GenerativeUiCapabilityKey[]) {
		if (!capabilities[key] && CAPABILITY_COMPONENTS[key].has(name)) return false;
	}
	return true;
}

function wrapComponentForPrompt(component: (typeof intelligentComponents)[number]) {
	if (component.name === "Card") return { ...component, description: CARD_DESCRIPTION };
	if (component.name === "Button") return { ...component, description: BUTTON_DESCRIPTION };
	if (component.name === "Text") return { ...component, description: `${component.description}${TEXT_SIZE_NOTE}` };
	return component;
}

// `Col`/`Row` take `gap` as the 2nd arg while upstream `Card` puts `variant`
// before `gap`, so models repeatedly emit `Card([...], 4)` even with prompt
// rules loaded. Accept a numeric 2nd arg strictly at the runtime boundary and
// map it to `gap`; keep the prompt schema strict. Note: lang-core's lightweight
// validator skips checks inside `anyOf`, so the runtime `Card` wrapper does not
// raise a banner for invalid `variant` values (they fall back to `"outline"`).
function wrapCardForRuntime(component: (typeof intelligentComponents)[number]) {
	const upstreamCard = component as unknown as {
		props: z.ZodObject<{
			children: z.ZodTypeAny;
			gap: z.ZodOptional<z.ZodNumber>;
			padding: z.ZodOptional<z.ZodNumber>;
		}>;
		component: (args: {
			props: { children: unknown; variant?: "outline" | "soft" | number; gap?: number; padding?: number };
			renderNode: (node: unknown) => unknown;
			statementId?: string;
		}) => unknown;
	};
	return defineComponent({
		name: "Card",
		description: CARD_DESCRIPTION,
		props: z.object({
			children: upstreamCard.props.shape.children,
			variant: z.union([z.enum(["outline", "soft"]), z.number()]).optional(),
			gap: z.number().optional(),
			padding: z.number().optional(),
		}),
		component: (args) => {
			if (typeof args.props.variant === "number") {
				return upstreamCard.component({
					...args,
					props: {
						...args.props,
						variant: undefined,
						gap: args.props.gap ?? args.props.variant,
					},
				}) as never;
			}
			return upstreamCard.component(args) as never;
		},
	});
}

// Models occasionally copy Title's larger sizes (`"xl"`-`"3xl"`) onto `Text`,
// which triggers a validation banner even though Text only defines `xs`..`lg`.
// Keep the prompt schema strict and normalize those sizes to `"lg"` at runtime
// using a single enum so truly invalid values still fail validation.
function wrapTextForRuntime(component: (typeof intelligentComponents)[number]) {
	const upstreamText = component as unknown as {
		description: string;
		props: z.ZodObject<Record<string, z.ZodTypeAny>>;
		component: (args: {
			props: Record<string, unknown> & { size?: string };
			renderNode: (node: unknown) => unknown;
			statementId?: string;
		}) => unknown;
	};
	return defineComponent({
		name: "Text",
		description: `${upstreamText.description}${TEXT_SIZE_NOTE}`,
		props: z.object({
			...upstreamText.props.shape,
			size: z.enum(["xs", "sm", "md", "lg", "xl", "2xl", "3xl"]).optional(),
		}),
		component: (args) => {
			const size = args.props.size;
			if (size === "xl" || size === "2xl" || size === "3xl") {
				return upstreamText.component({
					...args,
					props: { ...args.props, size: "lg" },
				}) as never;
			}
			return upstreamText.component(args) as never;
		},
	});
}

function isOpenUiElement(node: unknown): node is { type: "element"; typeName: string } {
	return typeof node === "object"
		&& node !== null
		&& (node as { type?: unknown }).type === "element"
		&& typeof (node as { typeName?: unknown }).typeName === "string";
}

// Upstream `Svg` drops any child that is not already a drawable element AST
// node (including nested arrays and lazy `@Each(...)` `{ k: "Comp" }` nodes)
// outside `InSvg.Provider`, so each evaluated shape wraps itself in a
// standalone 160x160 `<svg viewBox="0 0 100 100">` column. Flatten arrays and
// wrap non-element dynamic expressions in a `G` element so they evaluate inside
// the main `<svg>` context while real non-SVG elements (e.g. `Text`) stay out.
function wrapSvgContainerForRuntime(component: (typeof intelligentComponents)[number]) {
	const upstream = component as unknown as {
		name: string;
		description: string;
		props: z.ZodObject<Record<string, z.ZodTypeAny>>;
		component: (args: {
			props: Record<string, unknown> & { children?: unknown };
			renderNode: (node: unknown) => unknown;
			statementId?: string;
		}) => unknown;
	};
	return defineComponent({
		name: upstream.name,
		description: upstream.description,
		props: upstream.props,
		component: (args) => {
			const rawChildren = args.props.children;
			if (!Array.isArray(rawChildren)) return upstream.component(args) as never;
			const flattened = rawChildren.some(Array.isArray)
				? rawChildren.flat(Number.POSITIVE_INFINITY)
				: rawChildren;
			if (upstream.name !== "Svg") {
				return flattened === rawChildren
					? (upstream.component(args) as never)
					: (upstream.component({ ...args, props: { ...args.props, children: flattened } }) as never);
			}
			let wrapped = false;
			const normalized = flattened.map((node) => {
				if (node == null || isOpenUiElement(node)) return node;
				wrapped = true;
				return {
					type: "element",
					typeName: "G",
					props: { children: [node] },
					partial: false,
					hasDynamicProps: true,
				};
			});
			if (!wrapped && flattened === rawChildren) return upstream.component(args) as never;
			return upstream.component({
				...args,
				props: { ...args.props, children: normalized },
			}) as never;
		},
	});
}

const HTML_VIEW_CANVAS_RE = /<canvas\b|\bgetContext\s*\(/i;
const HTML_VIEW_CLOSING_BODY_RE = /<\/body\s*>/gi;

// OpenUI's `HtmlView` prepends `<meta>`, `<style>`, `REPORTER`, and `STAY`
// before the model's `<!doctype html><html><head><style>...`. In Chromium,
// that can run an inline canvas script while `innerWidth`/`innerHeight` are
// already final (e.g. 900x540) yet `canvas.getBoundingClientRect()` is still
// 0x0, causing fallback sizing (e.g. 640x420) with no follow-up `window`
// `resize` event — skewing pointer coordinates permanently. Inject a tiny
// ResizeObserver/load sync shim strictly for canvas widgets at runtime (never
// in the prompt/schema) so both new and saved historical cards stay aligned.
const HTML_VIEW_CANVAS_RESIZE_SHIM =
	'<script>(function(){function s(){try{window.dispatchEvent(new Event("resize"))}catch(e){}}function b(c){var r=c.getBoundingClientRect();if(r.width<=0||r.height<=0)return false;var x=c.width/r.width,y=c.height/r.height,m=Math.max(window.devicePixelRatio||1,2)+0.05;return !isFinite(x)||!isFinite(y)||Math.abs(x-y)>0.02||x<0.98||y<0.98||x>m||y>m}var f=new WeakSet();function k(){var a=document.getElementsByTagName("canvas");for(var i=0;i<a.length;i++){var c=a[i];if(!f.has(c)&&b(c)){f.add(c);s()}}}addEventListener("load",function(){k();requestAnimationFrame(k)});if(typeof ResizeObserver==="function"){var p=new WeakMap(),o=new ResizeObserver(function(es){var d=false;for(var i=0;i<es.length;i++){var e=es[i],t=e.target,cr=e.contentRect,w=Math.round(cr.width),h=Math.round(cr.height);if(w<=0||h<=0)continue;var old=p.get(t);if(old&&(old[0]!==w||old[1]!==h))d=true;else if(!old&&!f.has(t)&&b(t)){f.add(t);d=true}p.set(t,[w,h])}if(d)s()});var w=function(){var a=document.getElementsByTagName("canvas");for(var i=0;i<a.length;i++)o.observe(a[i])};w();addEventListener("load",w)}})()</script>';

/** @internal Injects a canvas resize-sync shim into `HtmlView` HTML containing canvas usage. */
export function patchHtmlViewCanvasResize(html: string): string {
	if (!html || !HTML_VIEW_CANVAS_RE.test(html)) return html;
	if (html.includes(HTML_VIEW_CANVAS_RESIZE_SHIM)) return html;
	let insertAt = -1;
	HTML_VIEW_CLOSING_BODY_RE.lastIndex = 0;
	for (;;) {
		const match = HTML_VIEW_CLOSING_BODY_RE.exec(html);
		if (!match) break;
		insertAt = match.index;
	}
	return insertAt >= 0
		? `${html.slice(0, insertAt)}${HTML_VIEW_CANVAS_RESIZE_SHIM}${html.slice(insertAt)}`
		: `${html}${HTML_VIEW_CANVAS_RESIZE_SHIM}`;
}

const HTML_VIEW_FORBIDDEN_ELEMENTS = new Set(["base", "object", "embed", "applet", "frame", "frameset"]);
const HTML_VIEW_URL_ATTRS = ["href", "src", "action", "formaction", "xlink:href"];
const HTML_VIEW_DISALLOWED_PROTOCOLS_RE = /^\s*(?:javascript|vbscript|file):/i;
const HTML_VIEW_EXTERNAL_HTTP_RE = /^\s*https?:\/\//i;
const HTML_VIEW_BEACON_ELEMENTS = new Set(["img", "iframe", "audio", "video", "source", "track", "form"]);

/**
 * Defense-in-depth DOMParser sanitization before passing `HtmlView` markup into
 * the upstream sandboxed iframe component: strips `<base>`/`<object>`/`<embed>`,
 * meta refresh redirects, `javascript:`/`file:` URLs, `srcdoc` nesting, and
 * external HTTP(S) tracking beacons on media/form elements (preserving explicit
 * `<script>`/`<link>` CDN assets and local `data:`/`blob:` media).
 */
export function sanitizeHtmlViewMarkup(html: string): string {
	if (!html) return html;
	if (typeof DOMParser === "undefined") {
		return html
			.replace(/<(?:base|object|embed|applet|frame|frameset)\b[^>]*>(?:[\s\S]*?<\/(?:base|object|embed|applet|frame|frameset)>)?/gi, "")
			.replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "");
	}
	const isFullDoc = /<!doctype|<html\b|<head\b|<body\b/i.test(html);
	const parser = new DOMParser();
	const doc = parser.parseFromString(html, "text/html");
	const sanitizeContainer = (root: ParentNode) => {
		for (const el of Array.from(root.querySelectorAll("*"))) {
			const tag = el.tagName.toLowerCase();
			if (HTML_VIEW_FORBIDDEN_ELEMENTS.has(tag)) {
				el.remove();
				continue;
			}
			if (tag === "meta" && (el.getAttribute("http-equiv") ?? "").trim().toLowerCase() === "refresh") {
				el.remove();
				continue;
			}
			if (tag === "link") {
				const rel = (el.getAttribute("rel") ?? "").toLowerCase();
				if (/\b(?:import|prefetch|preconnect|dns-prefetch)\b/.test(rel)) {
					el.remove();
					continue;
				}
			}
			if (el.hasAttribute("srcdoc")) {
				el.removeAttribute("srcdoc");
			}
			for (const attr of HTML_VIEW_URL_ATTRS) {
				const val = el.getAttribute(attr);
				if (val == null) continue;
				if (HTML_VIEW_DISALLOWED_PROTOCOLS_RE.test(val)) {
					el.removeAttribute(attr);
					continue;
				}
				if (HTML_VIEW_BEACON_ELEMENTS.has(tag) && HTML_VIEW_EXTERNAL_HTTP_RE.test(val)) {
					el.removeAttribute(attr);
				}
			}
		}
	};
	sanitizeContainer(doc);
	if (isFullDoc) {
		const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>\n` : "";
		return `${doctype}${doc.documentElement.outerHTML}`;
	}
	return `${doc.head.innerHTML}${doc.body.innerHTML}`;
}

function wrapHtmlViewForRuntime(component: (typeof intelligentComponents)[number]) {
	const upstream = component as unknown as {
		name: string;
		description: string;
		props: z.ZodObject<Record<string, z.ZodTypeAny>>;
		component: (args: {
			props: Record<string, unknown> & { html?: unknown };
			renderNode: (node: unknown) => unknown;
			statementId?: string;
		}) => unknown;
	};
	return defineComponent({
		name: upstream.name,
		description: upstream.description,
		props: upstream.props,
		component: (args) => {
			if (typeof args.props.html !== "string") return upstream.component(args) as never;
			const sanitized = sanitizeHtmlViewMarkup(args.props.html);
			const patched = patchHtmlViewCanvasResize(sanitized);
			if (patched === args.props.html) return upstream.component(args) as never;
			return upstream.component({
				...args,
				props: { ...args.props, html: patched },
			}) as never;
		},
	});
}

function wrapComponentForRuntime(component: (typeof intelligentComponents)[number]) {
	if (component.name === "Card") return wrapCardForRuntime(component);
	if (component.name === "Text") return wrapTextForRuntime(component);
	if (component.name === "Svg" || component.name === "G") return wrapSvgContainerForRuntime(component);
	if (component.name === "HtmlView") return wrapHtmlViewForRuntime(component);
	return component;
}

function filterComponents(
	capabilities: GenerativeUiCapabilities,
	mode: "prompt" | "runtime",
): Parameters<typeof createLibrary>[0]["components"] {
	const wrap = mode === "runtime" ? wrapComponentForRuntime : wrapComponentForPrompt;
	return intelligentComponents
		.filter((component) => isComponentAllowed(component.name, capabilities))
		.map(wrap) as unknown as Parameters<typeof createLibrary>[0]["components"];
}

function filterGroups(capabilities: GenerativeUiCapabilities): ComponentGroup[] {
	return componentGroups
		.map((group) => {
			const components = group.components.filter((name) => isComponentAllowed(name, capabilities));
			const filteredNotes = group.notes?.filter((note) => {
				for (const key of Object.keys(RISKY_RULE_PATTERNS) as GenerativeUiCapabilityKey[]) {
					if (!capabilities[key] && RISKY_RULE_PATTERNS[key].test(note)) return false;
				}
				return true;
			});
			return {
				...group,
				components,
				...(filteredNotes && filteredNotes.length > 0 ? { notes: filteredNotes } : {}),
			};
		})
		.filter((group) => group.components.length > 0);
}

const MAX_CONCAT_ITEMS = 10_000;

// Accept 2..5 array arguments at runtime so `shapes = @Concat(a, b, c)` works
// instead of silently dropping the 3rd array.
function buildRuntimeFunctions() {
	const listSchema = z.array(z.any());
	const variadicConcat = defineFunction({
		name: "Concat",
		description: "Joins two or more lists",
		params: z.object({
			list: listSchema,
			more: listSchema,
			more2: listSchema.optional(),
			more3: listSchema.optional(),
			more4: listSchema.optional(),
		}),
		returns: listSchema,
		fn: ({ list, more, more2, more3, more4 }) => {
			const arrays = [list, more, more2, more3, more4].filter((item): item is unknown[] => Array.isArray(item));
			const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
			if (total > MAX_CONCAT_ITEMS) throw new Error(`more than ${MAX_CONCAT_ITEMS} items`);
			return arrays.flat();
		},
	});
	return Object.values(intelligentLibrary.functions ?? {}).map((fn) =>
		fn.name === "Concat" ? variadicConcat : fn,
	);
}

function buildPromptFunctions() {
	const all = buildRuntimeFunctions();
	const core = all.filter((fn) => CORE_PROMPT_FUNCTIONS.has(fn.name));
	const extraNames = all.filter((fn) => !CORE_PROMPT_FUNCTIONS.has(fn.name)).map((fn) => `@${fn.name}`);
	return { core, extraNames };
}

// Remove upstream prompt text that conflicts with our safe base mode and append
// the compact one-line index of remaining runtime `@functions`.
function sanitizeBasePrompt(rawPrompt: string, extraFunctionNames: string[]): string {
	const extraLine = extraFunctionNames.length > 0
		? `\nAdditional available functions (standard @Name(...) syntax): ${extraFunctionNames.join(", ")}.`
		: "";
	return rawPrompt
		.replace("(@ToAssistant, @OpenUrl, @Set, @Reset)", "(@OpenUrl, @Set, @Reset)")
		.replace(/## Action — Button Behavior[\s\S]*?(?=\n## )/, `${LOCAL_ACTION_SECTION}\n`)
		.replace("forms for input", "local inputs for interaction")
		.replace("\nBuiltins compose —", `${extraLine}\n\nBuiltins compose —`);
}

function filterBaseExamples(): string[] {
	// Keep upstream Example 1 (shopping list with Pressable/@Toggle/@Each) and
	// replace the verbose 3 KB static bookshelf SVG with a compact interactive
	// Grid + Slider + Svg(@Concat) example.
	const shoppingExample = examples.find((example) => example.includes("Example 1:"));
	return shoppingExample ? [shoppingExample, INTERACTIVE_SVG_EXAMPLE] : [INTERACTIVE_SVG_EXAMPLE];
}

/** Build a runtime library containing the safe base plus any explicitly enabled capabilities. */
export function buildGenerativeUiLibrary(capabilities: GenerativeUiCapabilities) {
	return createLibrary({
		root: GENERATIVE_UI_ROOT,
		components: filterComponents(capabilities, "runtime"),
		functions: buildRuntimeFunctions(),
		componentGroups: filterGroups(capabilities),
	});
}

function buildSafePromptOptions(): PromptOptions {
	return {
		...promptOptions,
		// Keep inlineMode off so lang-core does not inject its "output ONLY the
		// changed/new statements" rule, which contradicts full-program fences.
		inlineMode: false,
		toolCalls: false,
		bindings: true,
		builtinFunctions: true,
		preamble: PREAMBLE,
		additionalRules: BASE_RULES,
		examples: filterBaseExamples(),
	};
}

/** Compact safe base guide returned on demand by `openui_guide` (48 components + 59 `@functions`). */
export function buildGenerativeUiSystemPrompt(): string {
	const { core, extraNames } = buildPromptFunctions();
	const raw = createLibrary({
		root: GENERATIVE_UI_ROOT,
		components: filterComponents(DEFAULT_GENERATIVE_UI_CAPABILITIES, "prompt"),
		functions: core,
		componentGroups: filterGroups(DEFAULT_GENERATIVE_UI_CAPABILITIES),
	}).prompt(buildSafePromptOptions());
	return sanitizeBasePrompt(raw, extraNames);
}

export interface GenerativeUiCapabilitySchemaPart {
	components: string[];
	defs: Record<string, unknown>;
}

/**
 * Strict JSON Schema parts frozen into `src/agent/generative-ui-schema.ts` so
 * the backend `validate_openui` tool validates against the exact prompt
 * contract using pure-JS `@openuidev/lang-core` without loading React.
 */
export function buildGenerativeUiSchemaParts(): {
	base: Record<string, unknown>;
	capabilities: Record<GenerativeUiCapabilityKey, GenerativeUiCapabilitySchemaPart>;
} {
	const baseSchema = createLibrary({
		root: GENERATIVE_UI_ROOT,
		components: filterComponents(DEFAULT_GENERATIVE_UI_CAPABILITIES, "prompt"),
		functions: buildRuntimeFunctions(),
		componentGroups: filterGroups(DEFAULT_GENERATIVE_UI_CAPABILITIES),
	}).toJSONSchema() as unknown as Record<string, unknown>;

	const fullSchema = createLibrary({
		root: GENERATIVE_UI_ROOT,
		components: filterComponents({ htmlView: true, externalMedia: true, forms: true }, "prompt"),
		functions: buildRuntimeFunctions(),
		componentGroups: filterGroups({ htmlView: true, externalMedia: true, forms: true }),
	}).toJSONSchema() as unknown as { $defs?: Record<string, unknown> };

	const fullDefs = fullSchema.$defs ?? {};
	const pickPart = (names: ReadonlySet<string>): GenerativeUiCapabilitySchemaPart => {
		const components: string[] = [];
		const defs: Record<string, unknown> = {};
		for (const name of names) {
			if (fullDefs[name] !== undefined) {
				components.push(name);
				defs[name] = fullDefs[name];
			}
		}
		return { components, defs };
	};

	return {
		base: baseSchema,
		capabilities: {
			htmlView: pickPart(CAPABILITY_COMPONENTS.htmlView),
			externalMedia: pickPart(CAPABILITY_COMPONENTS.externalMedia),
			forms: pickPart(CAPABILITY_COMPONENTS.forms),
		},
	};
}

/**
 * Capability addendum appended to the frozen base prompt when an opt-in
 * component group is turned on. Signatures are pulled directly from the full
 * upstream library prompt so prop edits upstream are caught by `definitions.test.ts`.
 */
export function buildGenerativeUiCapabilityPrompt(key: GenerativeUiCapabilityKey): string {
	const fullPrompt = intelligentLibrary.prompt({
		...promptOptions,
		inlineMode: true,
		toolCalls: false,
	});
	const targetNames = CAPABILITY_COMPONENTS[key];
	const signatureLines = fullPrompt
		.split("\n")
		.filter((line) => {
			const match = /^([A-Z][A-Za-z0-9]*)\(/.exec(line);
			return match !== null && targetNames.has(match[1]);
		});
	const matchedRules = additionalRules.filter((rule) => {
		if (key === "htmlView") return RISKY_RULE_PATTERNS.htmlView.test(rule) && !rule.includes("Pick the medium");
		if (key === "externalMedia") {
			return (
				RISKY_RULE_PATTERNS.externalMedia.test(rule)
				&& !rule.includes("Keep cards compact and scannable")
				&& !rule.includes("Draw with Svg whenever")
			);
		}
		return RISKY_RULE_PATTERNS.forms.test(rule);
	});
	const matchedExamples = key === "forms"
		? examples.filter((example) => /\bForm\(|@ToAssistant\b/.test(example))
		: [];

	const title = key === "htmlView"
		? "## Optional Capability: HtmlView"
		: key === "externalMedia"
			? "## Optional Capability: External Media (Image / YouTube)"
			: "## Optional Capability: Interactive Forms (Form / @ToAssistant)";

	const sections = [
		title,
		"",
		"This capability is explicitly enabled for this session.",
		"",
		"### Component Signatures",
		...signatureLines,
		"",
		"### Rules",
		...[...matchedRules, ...EXTRA_CAPABILITY_RULES[key]].map((rule) => `- ${rule}`),
	];
	if (matchedExamples.length > 0) {
		sections.push("", "### Example", ...matchedExamples);
	}
	return sections.join("\n");
}
