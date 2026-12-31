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
	"react/chat/trace-flow-stages.tsx",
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
	"react/chat/SubagentMotionIcons.tsx",
	"react/chat/SubagentCard.tsx",
	"react/chat/SubagentStatusPill.tsx",
	"react/subagent/SubagentDetailView.tsx",
	"react/subagent/SubagentComposer.tsx",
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

/**
 * Ratchet baseline for raw `<button>` occurrences outside `react/ui/`.
 * Only lower or delete entries when migrating to `Button` / `IconButton`
 * from `react/ui/index.ts`; never add new files or increase ceilings.
 */
const RAW_BUTTON_CEILING: Readonly<Record<string, number>> = {
	"react/DesktopWindowControls.tsx": 1,
	"react/btw/BtwComposer.tsx": 4,
	"react/btw/BtwExchangeItem.tsx": 1,
	"react/chat/AgentTraceTimeline.tsx": 1,
	"react/chat/AnsweredQuestionCard.tsx": 1,
	"react/chat/CancelledQuestionCard.tsx": 1,
	"react/chat/ChatComposer.tsx": 2,
	"react/chat/ChatConversation.tsx": 1,
	"react/chat/ContextUsage.tsx": 1,
	"react/chat/MessageBubble.tsx": 2,
	"react/chat/ModelPicker.tsx": 2,
	"react/chat/PermissionModeControl.tsx": 2,
	"react/chat/TraceTimelinePrimitives.tsx": 2,
	"react/chat/UserMessageContent.tsx": 4,
	"react/DesktopWindowChrome.tsx": 5,
	"react/home/HomeShortcutsOrganizer.tsx": 3,
	"react/home/RecentConversationsCard.tsx": 1,
	"react/home/ReminderStackCard.tsx": 3,
	"react/home/ReminderTimelineDialog.tsx": 2,
	"react/home/ShortcutLibraryDialog.tsx": 3,
	"react/home/ShortcutShelf.tsx": 2,
	"react/home/WorkspaceIconPicker.tsx": 2,
	"react/jobs/CheckInHeatmap.tsx": 4,
	"react/JobsPanel.tsx": 2,
	"react/markdown/ArtifactRenderers.tsx": 1,
	"react/markdown/shared.tsx": 1,
	"react/Notebook.tsx": 1,
	"react/notebook/GraphView.tsx": 3,
	"react/notebook/NotebookSidebar.tsx": 1,
	"react/notebook/PageView.tsx": 2,
	"react/office/XlsxPreview.tsx": 2,
	"react/plugins/PluginRowCard.tsx": 1,
	"react/plugins/PluginSpotlight.tsx": 2,
	"react/PluginsPanel.tsx": 1,
	"react/settings/ConnectionSettingsPanel.tsx": 1,
	"react/settings/IntegrationsSettings.tsx": 5,
	"react/settings/ModelFacetRow.tsx": 1,
	"react/settings/ModelListCards.tsx": 2,
	"react/settings/ModelsSettings.tsx": 1,
	"react/settings/primitives.tsx": 1,
	"react/settings/ProviderWizardViews.tsx": 5,
	"react/settings/SettingsOverlay.tsx": 1,
	"react/settings/SmartInputSettings.tsx": 4,
	"react/sidebar/SidebarDialogs.tsx": 2,
	"react/sidebar/SidebarItems.tsx": 1,
	"react/sidebar/SidebarRail.tsx": 1,
	"react/sidebar/WorkspaceGroupList.tsx": 4,
	"react/skills/FeaturedSkillsShowcase.tsx": 1,
	"react/skills/SkillDetailView.tsx": 1,
	"react/skills/SkillRow.tsx": 1,
	"react/skills/SkillScenarioModal.tsx": 1,
	"react/skills/SkillsPanelHeader.tsx": 1,
	"react/terminal/RunButton.tsx": 1,
	"react/terminal/RunsPanel.tsx": 1,
	"react/terminal/TerminalDrawer.tsx": 3,
	"react/workspace/PrivateSkillDetailModal.tsx": 3,
	"react/workspace/PrivateSkillsSection.tsx": 6,
	"react/workspace/StartPageFileItems.tsx": 2,
	"react/workspace/StartPageFilterBar.tsx": 7,
	"react/workspace/StartPageLaunchpad.tsx": 3,
	"react/workspace/StartPagePinnedGrid.tsx": 4,
	"react/workspace/WorkspaceBrowserTreePane.tsx": 1,
	"react/WorkspacePanel.tsx": 1,
	"react/WorkspaceSwitcher.tsx": 8,
};

/** Ratchet baseline for non-semantic `role="button"` elements outside `react/ui/`. */
const RAW_ROLE_BUTTON_CEILING: Readonly<Record<string, number>> = {
	"react/chat/ChatComposer.tsx": 1,
	"react/sidebar/SidebarItems.tsx": 1,
	"react/skills/SkillRow.tsx": 4,
};

/** Ratchet baseline for raw `<textarea>` elements outside `react/ui/`. */
const RAW_TEXTAREA_CEILING: Readonly<Record<string, number>> = {
	"react/btw/BtwComposer.tsx": 2,
	"react/chat/ChatComposer.tsx": 1,
	"react/markdown/EnhancedCodeRenderer.tsx": 2,
};

const FORBIDDEN_RAW_UI_PATTERNS: readonly { label: string; pattern: RegExp; hint: string }[] = [
	{
		label: "raw <input> (non-file/hidden)",
		pattern: /<input\b(?![^>]*type=["'](?:file|hidden)["'])/g,
		hint: "use Input, Checkbox, Slider, DatePicker, or TimePicker from react/ui/index.ts",
	},
	{ label: "raw <select>", pattern: /<select\b/g, hint: "use Select or SearchableSelect from react/ui/index.ts" },
	{ label: "raw <dialog>", pattern: /<dialog\b/g, hint: "use Dialog from react/ui/index.ts" },
	{ label: "raw <progress>", pattern: /<progress\b/g, hint: "use ProgressRing or progress bar component" },
	{ label: "raw <hr>", pattern: /<hr\b/g, hint: "use Separator from react/ui/index.ts" },
	{ label: 'JSX role="switch"', pattern: /<[A-Za-z][^>]*\brole=["']switch["']/g, hint: "use Switch from react/ui/index.ts" },
	{ label: 'JSX role="menu"', pattern: /<[A-Za-z][^>]*\brole=["']menu["']/g, hint: "use DropdownMenu or ContextMenu from react/ui/index.ts" },
	{ label: "<Loader2 animate-spin>", pattern: /<Loader2\b[^>]*\banimate-spin\b/g, hint: "use Spinner from react/ui/index.ts" },
];

function collectRatchetIssues(
	files: readonly string[],
	pattern: RegExp,
	ceilingMap: Readonly<Record<string, number>>,
	name: string,
	hint: string,
): string[] {
	const actual = new Map<string, number>();
	for (const file of files) {
		const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
		if (rel.startsWith("react/ui/")) continue;
		const code = stripComments(readFileSync(file, "utf8"));
		const count = code.match(pattern)?.length ?? 0;
		if (count > 0) actual.set(rel, count);
	}
	const issues: string[] = [];
	for (const [rel, count] of [...actual.entries()].sort(([a], [b]) => a.localeCompare(b))) {
		const ceiling = ceilingMap[rel];
		if (ceiling === undefined) {
			issues.push(`${rel}: ${count} new ${name} (${hint})`);
		} else if (count > ceiling) {
			issues.push(`${rel}: ${count} ${name} exceeds ceiling ${ceiling}`);
		}
	}
	for (const [rel, ceiling] of Object.entries(ceilingMap)) {
		const count = actual.get(rel) ?? 0;
		if (count < ceiling) {
			issues.push(`${rel}: ${count} < ceiling ${ceiling} (tighten or remove ceiling entry)`);
		}
	}
	return issues;
}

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

	it("ratchets raw <button> usage in react/ outside react/ui/ (use Button/IconButton from react/ui/index.ts)", () => {
		expect(
			collectRatchetIssues(reactFiles, /<button\b/g, RAW_BUTTON_CEILING, "raw <button>", "use Button/IconButton from react/ui/index.ts"),
		).toEqual([]);
	});

	it('ratchets raw role="button" and <textarea> usage in react/ outside react/ui/', () => {
		expect(
			collectRatchetIssues(reactFiles, /<[A-Za-z][^>]*\brole=["']button["']/g, RAW_ROLE_BUTTON_CEILING, 'role="button"', "use Button/IconButton or refactor nested action"),
		).toEqual([]);
		expect(
			collectRatchetIssues(reactFiles, /<textarea\b/g, RAW_TEXTAREA_CEILING, "raw <textarea>", "use Textarea from react/ui/index.ts"),
		).toEqual([]);
	});

	it("forbids zero-stock raw UI primitives outside react/ui/", () => {
		const violations: string[] = [];
		for (const file of reactFiles) {
			const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
			if (rel.startsWith("react/ui/")) continue;
			const code = stripComments(readFileSync(file, "utf8"));
			for (const rule of FORBIDDEN_RAW_UI_PATTERNS) {
				const count = code.match(rule.pattern)?.length ?? 0;
				if (count > 0) violations.push(`${rel}: ${count} ${rule.label} (${rule.hint})`);
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids direct window.confirm/alert/prompt calls outside react/ui/PromptHost.tsx", () => {
		const violations: string[] = [];
		for (const file of allSourceFiles) {
			const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
			if (rel === "react/ui/PromptHost.tsx") continue;
			const code = stripComments(readFileSync(file, "utf8"));
			if (/\b(?:window|globalThis)\s*(?:\.\s*(?:confirm|alert|prompt)|\[\s*["'](?:confirm|alert|prompt)["']\s*\])\s*\(/.test(code)) {
				violations.push(rel);
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids Tailwind viewport breakpoints inside split-pane chat/btw/workspace modules (use @container queries instead)", () => {
		const isSplitPaneModule = (rel: string) =>
			rel.startsWith("react/chat/")
			|| rel.startsWith("react/btw/")
			|| rel === "react/BtwPanel.tsx"
			|| rel === "react/WorkspaceStartPage.tsx"
			|| rel === "react/WorkspacePanel.tsx";
		// Match Tailwind viewport variants (`sm:`, `md:`, `max-md:`, etc.) while
		// allowing container queries (`@md:`, `@max-md:`, `@max-[42rem]/...`) and
		// plain TS object keys followed by whitespace (`{ md: ... }`).
		const viewportVariantPattern = /(?<![@\w-])(?:max-)?(?:sm|md|lg|xl|2xl):(?=[A-Za-z0-9_\[!-])/g;
		const violations: string[] = [];
		for (const file of reactFiles) {
			const rel = relative(WEB_SRC_DIR, file).replaceAll("\\", "/");
			if (!isSplitPaneModule(rel)) continue;
			const code = stripComments(readFileSync(file, "utf8"));
			const matches = code.match(viewportVariantPattern);
			if (matches?.length) {
				violations.push(`${rel}: ${[...new Set(matches)].join(", ")} (use @container/* queries so window expansion never re-wraps narrow panes)`);
			}
		}
		expect(violations).toEqual([]);
	});
});
