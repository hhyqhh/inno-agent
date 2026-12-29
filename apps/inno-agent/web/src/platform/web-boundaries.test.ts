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

interface RelativeImportEdge {
	target: string;
	typeOnly: boolean;
}

function isTypeOnlyImportClause(clause: string): boolean {
	const trimmed = clause.trim();
	if (/^type(?:\s*\{|\s+[A-Za-z_$*])/.test(trimmed)) return true;
	if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
		const specifiers = trimmed
			.slice(1, -1)
			.split(",")
			.map((item) => item.trim())
			.filter(Boolean);
		return specifiers.length > 0 && specifiers.every((item) => /^type\s+/.test(item));
	}
	return false;
}

function resolveRelativeTarget(filePath: string, spec: string): string {
	const resolved = resolve(dirname(filePath), spec).replace(/\.js$/, ".ts");
	return relative(WEB_SRC_DIR, resolved).replaceAll("\\", "/");
}

function extractRelativeImports(filePath: string): RelativeImportEdge[] {
	const source = stripComments(readFileSync(filePath, "utf8"));
	const imports: RelativeImportEdge[] = [];
	const staticFromRe = /(?:^|;|\n)[ \t]*(?:import|export)\s+([^;"']+)\s+from\s+["'](\.\.?\/[^"']+)["']/gm;
	for (const match of source.matchAll(staticFromRe)) {
		imports.push({
			target: resolveRelativeTarget(filePath, match[2]),
			typeOnly: isTypeOnlyImportClause(match[1]),
		});
	}
	const sideEffectRe = /(?:^|;|\n)[ \t]*import\s+["'](\.\.?\/[^"']+)["']/gm;
	for (const match of source.matchAll(sideEffectRe)) {
		imports.push({
			target: resolveRelativeTarget(filePath, match[1]),
			typeOnly: false,
		});
	}
	const dynamicRe = /\bimport\s*\(\s*["'](\.\.?\/[^"']+)["']\s*(?:,[^)]*)?\)/g;
	for (const match of source.matchAll(dynamicRe)) {
		const before = source.slice(0, match.index);
		const typeOnly = /(?:typeof|:|<|\btype\s+[A-Za-z_$][\w$]*\s*=)\s*$/.test(before);
		imports.push({
			target: resolveRelativeTarget(filePath, match[1]),
			typeOnly,
		});
	}
	return imports;
}

function extractPackageImports(filePath: string): string[] {
	const source = stripComments(readFileSync(filePath, "utf8"));
	const imports: string[] = [];
	const staticRe = /(?:^|;|\n)[ \t]*(?:import|export)\s+(?:type\s+)?(?:[^;"']+\s+from\s+)?["']([^."'][^"']*)["']/gm;
	for (const match of source.matchAll(staticRe)) {
		imports.push(match[1]);
	}
	const dynamicRe = /\bimport\s*\(\s*["']([^."'][^"']*)["']\s*(?:,[^)]*)?\)/g;
	for (const match of source.matchAll(dynamicRe)) {
		imports.push(match[1]);
	}
	return imports;
}

interface WebBoundaryRule {
	id: string;
	description: string;
	from: (relPath: string) => boolean;
	forbidTarget: (targetRelPath: string) => boolean;
	/** Skip TypeScript `import type` edges when type-only contract imports are intentional. */
	ignoreTypeOnly?: boolean;
	/** Locked grandfathered edges only — never add new entries here. */
	allowedExceptions?: ReadonlySet<string>;
}

const CHAT_PRESENTATIONAL_PURE_FILES = new Set([
	"react/chat/MessageBubble.tsx",
	"react/chat/AgentTraceTimeline.tsx",
	"react/chat/AnsweredQuestionCard.tsx",
	"react/chat/CancelledQuestionCard.tsx",
	"react/chat/ModelSwitchDivider.tsx",
	"react/chat/UserMessageContent.tsx",
	"react/chat/TraceTimelinePrimitives.tsx",
	"react/chat/TraceDetails.tsx",
	"react/chat/FollowUpQueueBar.tsx",
	"react/chat/WorkspaceSwitchConfirm.tsx",
	"react/chat/QuestionCard.tsx",
	"react/chat/OfficeDocumentCards.tsx",
	"react/chat/SlashCommandPalette.tsx",
	"react/chat/TodoWidget.tsx",
	"react/chat/ModelPicker.tsx",
	"react/chat/ComposerActionMenu.tsx",
	"react/chat/ChatWelcome.tsx",
	"react/chat/ContextUsage.tsx",
	"react/chat/ModelProviderIcon.tsx",
]);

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
		allowedExceptions: new Set([
			"utils/model-switch.ts -> react/chat/thinking-level.ts",
			"utils/mermaid-runtime.ts -> react/MermaidMarkdownRuntime.ts",
			"utils/mermaid-runtime.ts -> react/markdown/MermaidArtifactRenderer.ts",
		]),
	},
	{
		id: "ui-primitives-pure",
		description: "keeps shared UI primitives (react/ui/) free of stores/, api/, and feature react modules",
		from: (rel) => rel.startsWith("react/ui/"),
		forbidTarget: (target) =>
			/^(?:stores|api)\//.test(target)
			|| (target.startsWith("react/") && !target.startsWith("react/ui/") && target !== "react/hooks.ts"),
	},
	{
		id: "chat-presentational-pure",
		description: "keeps pure presentational react/chat/ primitives free of runtime stores/ and api/ imports",
		from: (rel) => CHAT_PRESENTATIONAL_PURE_FILES.has(rel),
		ignoreTypeOnly: true,
		forbidTarget: (target) => /^(?:stores|api)\//.test(target),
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
			for (const { target, typeOnly } of extractRelativeImports(file)) {
				if (rule.ignoreTypeOnly && typeOnly) continue;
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
			if (/(?<![.\w$])fetch\s*\(|\b(?:window|globalThis)\s*(?:\.\s*fetch|\[\s*["']fetch["']\s*\])\s*\(/.test(code)) {
				violations.push(relative(WEB_SRC_DIR, file).replaceAll("\\", "/"));
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids direct window.innoDesktop access in react/ (use platform/desktop-bridge.ts instead)", () => {
		const violations: string[] = [];
		for (const file of reactFiles) {
			const code = stripComments(readFileSync(file, "utf8"));
			if (/\b(?:window|globalThis)\s*(?:\.\s*innoDesktop\b|\[\s*["']innoDesktop["']\s*\])/.test(code)) {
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
