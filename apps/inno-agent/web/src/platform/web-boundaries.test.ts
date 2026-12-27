import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC_DIR = resolve(import.meta.dirname, "..");

function collectSourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			files.push(...collectSourceFiles(full));
		} else if (/\.(?:ts|tsx)$/.test(entry) && !/\.test\.(?:ts|tsx)$/.test(entry)) {
			files.push(full);
		}
	}
	return files;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function extractRelativeImports(filePath: string): string[] {
	const source = stripComments(readFileSync(filePath, "utf8"));
	const imports: string[] = [];
	const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']/g;
	for (const match of source.matchAll(re)) {
		const spec = match[1];
		const resolved = resolve(dirname(filePath), spec).replace(/\.js$/, ".ts");
		imports.push(relative(WEB_SRC_DIR, resolved).replaceAll("\\", "/"));
	}
	return imports;
}

function extractPackageImports(filePath: string): string[] {
	const source = stripComments(readFileSync(filePath, "utf8"));
	const imports: string[] = [];
	const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^."'][^"']*)["']/g;
	for (const match of source.matchAll(re)) {
		imports.push(match[1]);
	}
	return imports;
}

interface WebBoundaryRule {
	id: string;
	description: string;
	from: (relPath: string) => boolean;
	forbidTarget: (targetRelPath: string) => boolean;
	/** Locked grandfathered edges only — never add new entries here. */
	allowedExceptions?: ReadonlySet<string>;
}

const WEB_LAYER_POLICY: readonly WebBoundaryRule[] = [
	{
		id: "types-leaf",
		description: "keeps types/ free of api/, stores/, platform/, and react/ imports",
		from: (rel) => rel.startsWith("types/"),
		forbidTarget: (target) => /^(?:api|stores|platform|react)\//.test(target),
	},
	{
		id: "platform-boundary",
		description: "keeps platform/ free of api/, stores/, and react/ imports",
		from: (rel) => rel.startsWith("platform/"),
		forbidTarget: (target) => /^(?:api|stores|react)\//.test(target),
	},
	{
		id: "api-boundary",
		description: "keeps api/ transport pure (no stores/ or react/ imports)",
		from: (rel) => rel.startsWith("api/"),
		forbidTarget: (target) => /^(?:stores|react)\//.test(target),
	},
	{
		id: "stores-unidirectional",
		description: "forbids stores/ from importing react/ components",
		from: (rel) => rel.startsWith("stores/"),
		forbidTarget: (target) => target.startsWith("react/"),
		allowedExceptions: new Set(["stores/settings-store.ts -> react/sidebar/sidebar-prefs.ts"]),
	},
	{
		id: "utils-unidirectional",
		description: "forbids utils/ from importing stores/ or react/",
		from: (rel) => rel.startsWith("utils/"),
		forbidTarget: (target) => /^(?:stores|react)\//.test(target),
		allowedExceptions: new Set(["utils/model-switch.ts -> react/chat/thinking-level.ts"]),
	},
	{
		id: "ui-primitives-pure",
		description: "keeps shared UI primitives (react/ui/) free of stores/, api/, and feature react modules",
		from: (rel) => rel.startsWith("react/ui/"),
		forbidTarget: (target) =>
			/^(?:stores|api)\//.test(target)
			|| (target.startsWith("react/") && !target.startsWith("react/ui/") && target !== "react/hooks.ts"),
	},
];

const FORBIDDEN_LEGACY_PACKAGES = new Set([
	"@earendil-works/pi-web-ui",
	"@mariozechner/mini-lit",
	"lit",
	"docx-preview",
	"react-dnd",
	"react-dnd-html5-backend",
	"react-dnd-touch-backend",
]);

describe("web UI and store boundaries", () => {
	const allSourceFiles = collectSourceFiles(WEB_SRC_DIR);
	const reactFiles = collectSourceFiles(join(WEB_SRC_DIR, "react"));
	const storeFiles = collectSourceFiles(join(WEB_SRC_DIR, "stores"));

	it("defines unique web policy rule ids", () => {
		const ids = WEB_LAYER_POLICY.map((rule) => rule.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it.each(WEB_LAYER_POLICY)("$id: $description", (rule) => {
		const violations: string[] = [];
		for (const file of allSourceFiles) {
			const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
			if (!rule.from(rel)) continue;
			for (const target of extractRelativeImports(file)) {
				const edge = `${rel} -> ${target}`;
				if (rule.allowedExceptions?.has(edge)) continue;
				if (rule.forbidTarget(target)) violations.push(edge);
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids direct fetch() calls in react/ and stores/ (use web/src/api/ instead)", () => {
		const violations: string[] = [];
		for (const file of [...reactFiles, ...storeFiles]) {
			const code = stripComments(readFileSync(file, "utf8"));
			if (/(?<![.\w$])fetch\s*\(/.test(code)) {
				violations.push(relative(WEB_SRC_DIR, file).replaceAll("\\", "/"));
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids direct window.innoDesktop access in react/ (use platform/desktop-bridge.ts instead)", () => {
		const violations: string[] = [];
		for (const file of reactFiles) {
			const code = stripComments(readFileSync(file, "utf8"));
			if (/\bwindow\.innoDesktop\b/.test(code)) {
				violations.push(relative(WEB_SRC_DIR, file).replaceAll("\\", "/"));
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids reintroducing retired legacy UI or DnD packages", () => {
		const violations: string[] = [];
		for (const file of allSourceFiles) {
			const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
			for (const pkg of extractPackageImports(file)) {
				const rootPkg = pkg.startsWith("@")
					? pkg.split("/", 2).join("/")
					: pkg.split("/", 1)[0];
				if (FORBIDDEN_LEGACY_PACKAGES.has(pkg) || FORBIDDEN_LEGACY_PACKAGES.has(rootPkg)) {
					violations.push(`${rel} -> ${pkg}`);
				}
			}
		}
		expect(violations).toEqual([]);
	});
});
