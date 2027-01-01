import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REACT_ROOT = resolve(fileURLToPath(new URL("./react", import.meta.url)));

const ALLOWED_RESIZE_LISTENER_FILES = new Set([
	"App.tsx",
	"DesktopWindowResizeHandles.tsx",
	"WorkspacePanel.tsx",
	"WorkspacePreviewTabs.tsx",
	"chat/ContextUsage.tsx",
	"chat/QuestionPrimitives.tsx",
	"chat/UserMessageContent.tsx",
	"chat/smart-input/SmartInputOverlay.tsx",
	"chat/smart-input/engine.ts",
	"home/HomeShortcuts.tsx",
	"sidebar/SidebarChrome.tsx",
	"ui/NoticeHost.tsx",
	"ui/Tooltip.tsx",
	// Shell breakpoints depend on viewport width. The hook also cancels pending Office refits on cleanup.
	"use-app-shell-resize.ts",
]);

async function listProductionReactFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const fullPath = resolve(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...await listProductionReactFiles(fullPath));
		} else if (
			/\.(ts|tsx)$/.test(entry.name)
			&& !entry.name.includes(".test.")
			&& !entry.name.endsWith(".d.ts")
		) {
			files.push(fullPath);
		}
	}
	return files;
}

function extractAppStoreHookCalls(content: string): string[] {
	const results: string[] = [];
	// Match React hook subscriptions `useAppStore(...)` while ignoring imperative
	// `useAppStore.getState()` / `useAppStore.subscribe(...)` calls.
	const needle = /\buseAppStore\s*\(/g;
	for (const match of content.matchAll(needle)) {
		let index = match.index ?? 0;
		let depth = 0;
		let end = content.length;
		for (; index < content.length; index++) {
			const ch = content[index];
			if (ch === "(") depth++;
			else if (ch === ")") {
				depth--;
				if (depth === 0) {
					end = index + 1;
					break;
				}
			}
		}
		results.push(content.slice(match.index, end));
	}
	return results;
}

describe("window resize render and reflow hygiene", () => {
	it("never subscribes production React components to appStore.workspaceWidth or appStore.sidebarWidth via useAppStore", async () => {
		const files = await listProductionReactFiles(REACT_ROOT);
		const offenders: string[] = [];

		for (const file of files) {
			const content = await readFile(file, "utf8");
			for (const call of extractAppStoreHookCalls(content)) {
				if (/^useAppStore\s*\(\s*\)$/.test(call) || /\b(?:workspaceWidth|sidebarWidth)\b/.test(call)) {
					offenders.push(relative(REACT_ROOT, file));
				}
			}
		}

		expect(offenders).toEqual([]);
	});

	it("keeps global window resize listeners strictly scoped to the reviewed allowlist", async () => {
		const files = await listProductionReactFiles(REACT_ROOT);
		const unexpectedListeners: string[] = [];

		for (const file of files) {
			const rel = relative(REACT_ROOT, file).replace(/\\/g, "/");
			if (ALLOWED_RESIZE_LISTENER_FILES.has(rel)) continue;
			const content = await readFile(file, "utf8");
			if (/addEventListener\(\s*["']resize["']/.test(content)) {
				unexpectedListeners.push(rel);
			}
		}

		expect(unexpectedListeners).toEqual([]);
	});
});
