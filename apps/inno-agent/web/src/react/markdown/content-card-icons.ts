const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const CONTENT_CARD_ICON_DIR = `${prefix}content-card-icons`;

export type ContentCardIconKind = "py" | "svg" | "txt" | "js" | "json" | "html" | "md" | "csv" | "bash";

export const CONTENT_CARD_ICON_ORDER: readonly ContentCardIconKind[] = [
	"py",
	"svg",
	"txt",
	"js",
	"json",
	"html",
	"md",
	"csv",
	"bash",
];

/** Bundled gradient SVG paths under `public/content-card-icons/` keyed by card kind. */
export const CONTENT_CARD_ICONS: Record<ContentCardIconKind, string> = {
	py: `${CONTENT_CARD_ICON_DIR}/py.svg`,
	svg: `${CONTENT_CARD_ICON_DIR}/svg.svg`,
	txt: `${CONTENT_CARD_ICON_DIR}/txt.svg`,
	js: `${CONTENT_CARD_ICON_DIR}/js.svg`,
	json: `${CONTENT_CARD_ICON_DIR}/json.svg`,
	html: `${CONTENT_CARD_ICON_DIR}/html.svg`,
	md: `${CONTENT_CARD_ICON_DIR}/md.svg`,
	csv: `${CONTENT_CARD_ICON_DIR}/csv.svg`,
	bash: `${CONTENT_CARD_ICON_DIR}/bash.svg`,
};

const LANGUAGE_TO_ICON_KIND: Record<string, ContentCardIconKind> = {
	py: "py",
	python: "py",
	svg: "svg",
	txt: "txt",
	text: "txt",
	plain: "txt",
	plaintext: "txt",
	js: "js",
	javascript: "js",
	jsx: "js",
	mjs: "js",
	cjs: "js",
	ts: "js",
	typescript: "js",
	tsx: "js",
	json: "json",
	jsonc: "json",
	html: "html",
	htm: "html",
	md: "md",
	markdown: "md",
	mdx: "md",
	csv: "csv",
	tsv: "csv",
	bash: "bash",
	sh: "bash",
	shell: "bash",
	zsh: "bash",
};

/** Resolve a fenced block language to its bundled gradient icon path, or null if unmapped. */
export function resolveContentCardIcon(language: string | undefined): string | null {
	const key = (language ?? "").trim().toLowerCase();
	const kind = LANGUAGE_TO_ICON_KIND[key];
	return kind ? CONTENT_CARD_ICONS[kind] : null;
}

const FRIENDLY_LANGUAGE_TITLES: Record<string, string> = {
	py: "Python",
	python: "Python",
	js: "JavaScript",
	javascript: "JavaScript",
	jsx: "JSX",
	mjs: "JavaScript",
	cjs: "JavaScript",
	ts: "TypeScript",
	typescript: "TypeScript",
	tsx: "TSX",
	json: "JSON",
	jsonc: "JSON",
	html: "HTML",
	htm: "HTML",
	svg: "SVG",
	md: "Markdown",
	markdown: "Markdown",
	mdx: "MDX",
	bash: "Shell",
	sh: "Shell",
	shell: "Shell",
	zsh: "Shell",
	sql: "SQL",
	css: "CSS",
	scss: "SCSS",
	yaml: "YAML",
	yml: "YAML",
	xml: "XML",
};

/** Format fenced language tokens into clean card titles matching the content-card design. */
export function formatContentCardTitle(language: string | undefined, plainTextLabel = "纯文本"): string {
	const raw = (language ?? "").trim();
	const key = raw.toLowerCase();
	if (!key || key === "txt" || key === "text" || key === "plain" || key === "plaintext") {
		return plainTextLabel;
	}
	return FRIENDLY_LANGUAGE_TITLES[key] ?? raw;
}
