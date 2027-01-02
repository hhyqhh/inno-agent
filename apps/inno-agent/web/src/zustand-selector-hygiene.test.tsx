// @vitest-environment jsdom
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./react/test-utils.js";
import { App } from "./react/App.js";
import { ChatCenter } from "./react/ChatCenter.js";
import { BtwPanel } from "./react/BtwPanel.js";
import { useAppStore } from "./stores/app-store.js";
import { useBtwStore } from "./stores/btw-store.js";
import { useChatStore } from "./stores/chat-store.js";
import { useHomeShortcutsStore } from "./stores/home-shortcuts-store.js";
import { useJobsStore } from "./stores/jobs-store.js";
import { useSessionsStore } from "./stores/sessions-store.js";
import { useSettingsStore } from "./stores/settings-store.js";
import { useSkillsStore } from "./stores/skills-store.js";
import { useTerminalStore } from "./stores/terminal-store.js";
import { useWorkspaceStore } from "./stores/workspace-store.js";
import { useWorkspacesStore } from "./stores/workspaces-store.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string) => (typeof fallback === "string" ? fallback : key),
		i18n: { language: "zh-CN" },
	}),
}));

const WEB_SRC_ROOT = resolve(process.cwd(), "apps/inno-agent/web/src");
const SHOWCASE_SRC_ROOT = resolve(process.cwd(), "apps/showcase/src");

async function listProductionFiles(dir: string): Promise<string[]> {
	const entries = await readdir(dir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const fullPath = resolve(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...await listProductionFiles(fullPath));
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

function stripCommentsPreservingLines(src: string): string {
	// Replace comment contents with spaces while keeping newlines so reported line numbers stay exact.
	return src
		.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
		.replace(/(^|[^:\\])\/\/[^\n]*/g, (_match, prefix: string) => prefix);
}

function extractStoreHookCalls(rawSrc: string): Array<{ hook: string; arg: string; line: number }> {
	const src = stripCommentsPreservingLines(rawSrc);
	const results: Array<{ hook: string; arg: string; line: number }> = [];
	const re = /\b(use[A-Z]\w*Store)\s*\(/g;
	for (const match of src.matchAll(re)) {
		const hook = match[1]!;
		const matchIndex = match.index ?? 0;
		const start = matchIndex + match[0].length - 1;
		let depth = 0;
		let i = start;
		let inStr: string | null = null;
		let escaped = false;
		for (; i < src.length; i++) {
			const ch = src[i]!;
			if (inStr) {
				if (escaped) {
					escaped = false;
					continue;
				}
				if (ch === "\\") {
					escaped = true;
					continue;
				}
				if (ch === inStr) inStr = null;
				continue;
			}
			if (ch === "\"" || ch === "'" || ch === "`") {
				inStr = ch;
				continue;
			}
			if (ch === "(") depth++;
			else if (ch === ")") {
				depth--;
				if (depth === 0) break;
			}
		}
		results.push({
			hook,
			arg: src.slice(start + 1, i).trim(),
			line: src.slice(0, matchIndex).split("\n").length,
		});
	}
	return results;
}

describe("Zustand v5 selector stability hygiene", () => {
	it("never allocates fresh arrays, objects, Sets, or Maps inside Zustand selectors", async () => {
		const files = [
			...await listProductionFiles(WEB_SRC_ROOT),
			...await listProductionFiles(SHOWCASE_SRC_ROOT),
		];
		const offenders: string[] = [];

		for (const file of files) {
			const content = await readFile(file, "utf8");
			for (const { hook, arg, line } of extractStoreHookCalls(content)) {
				const rel = relative(WEB_SRC_ROOT, file).replace(/\\/g, "/");
				const usesShallow = /^useShallow\s*\(/.test(arg);
				if (!arg) {
					offenders.push(`${rel}:${line} selectorless ${hook}()`);
					continue;
				}
				if (!usesShallow && (/\(\s*\{/.test(arg) || /return\s*[{[]/.test(arg))) {
					offenders.push(`${rel}:${line} object/array literal without useShallow in ${hook}`);
				}
				if (/\[\s*\]|\{\s*\}|\.\.\.|new\s+(?:Set|Map|Date|Array)\b|\.(?:filter|map|slice|concat|flatMap|toSorted|keys|values|entries)\(/.test(arg)) {
					offenders.push(`${rel}:${line} unstable allocation inside ${hook} selector`);
				}
			}
		}

		expect(offenders).toEqual([]);
	});

	describe("cold-boot render stability (settings === null)", () => {
		beforeEach(() => {
			vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
			vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
			vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })));
			useAppStore.setState(useAppStore.getInitialState(), true);
			useBtwStore.setState(useBtwStore.getInitialState(), true);
			useChatStore.setState(useChatStore.getInitialState(), true);
			useHomeShortcutsStore.setState(useHomeShortcutsStore.getInitialState(), true);
			useJobsStore.setState(useJobsStore.getInitialState(), true);
			useSessionsStore.setState(useSessionsStore.getInitialState(), true);
			useSettingsStore.setState(useSettingsStore.getInitialState(), true);
			useSkillsStore.setState(useSkillsStore.getInitialState(), true);
			useTerminalStore.setState(useTerminalStore.getInitialState(), true);
			useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
			useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
			// Stub async loads so cold boot keeps settings === null during initial mount.
			useChatStore.setState({ refreshQueue: vi.fn(async () => undefined) });
			useJobsStore.setState({ load: vi.fn(async () => undefined) });
			useSkillsStore.setState({ load: vi.fn(async () => undefined) });
		});

		afterEach(() => {
			cleanup();
			useAppStore.setState(useAppStore.getInitialState(), true);
			useBtwStore.setState(useBtwStore.getInitialState(), true);
			useChatStore.setState(useChatStore.getInitialState(), true);
			useHomeShortcutsStore.setState(useHomeShortcutsStore.getInitialState(), true);
			useJobsStore.setState(useJobsStore.getInitialState(), true);
			useSessionsStore.setState(useSessionsStore.getInitialState(), true);
			useSettingsStore.setState(useSettingsStore.getInitialState(), true);
			useSkillsStore.setState(useSkillsStore.getInitialState(), true);
			useTerminalStore.setState(useTerminalStore.getInitialState(), true);
			useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
			useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		});

		it("renders ChatCenter on cold boot without triggering React error #185", () => {
			expect(useSettingsStore.getState().settings).toBeNull();
			expect(() => render(<ChatCenter onPreviewFile={vi.fn()} />)).not.toThrow();
		});

		it("renders BtwPanel on cold boot without triggering React error #185", () => {
			expect(useSettingsStore.getState().settings).toBeNull();
			expect(() => render(<BtwPanel />)).not.toThrow();
		});

		it("renders full App on cold boot without triggering React error #185 or getSnapshot warnings", () => {
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
			useSessionsStore.setState({ load: vi.fn(async () => undefined) });
			useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
			useSettingsStore.setState({ load: vi.fn(async () => undefined) });
			expect(useSettingsStore.getState().settings).toBeNull();
			expect(() => render(<App />)).not.toThrow();
			const snapshotWarnings = errorSpy.mock.calls.filter((args) =>
				args.some((arg) => typeof arg === "string" && arg.includes("getSnapshot")),
			);
			expect(snapshotWarnings).toEqual([]);
		});

		it("renders active conversation + open workspace shell on cold boot without React error #185", () => {
			const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
			useSessionsStore.setState({
				currentSessionId: "session-1.jsonl",
				pendingNewSession: false,
				sessions: [
					{
						id: "session-1.jsonl",
						name: "Session 1",
						createdAt: "2026-12-26T00:00:00.000Z",
						updatedAt: "2026-12-26T00:00:00.000Z",
						messageCount: 1,
						preview: "hello",
						channels: ["web"],
						origin: "web",
						hasTopic: true,
					},
				],
				load: vi.fn(async () => undefined),
			});
			useChatStore.setState({
				messages: [{ role: "user", content: "hello", timestamp: 1700000000000, entryId: "u-1" }],
			});
			useAppStore.setState({ workspaceMode: "half" });
			useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
			useSettingsStore.setState({ load: vi.fn(async () => undefined) });
			useWorkspaceStore.setState({
				loadTree: vi.fn(async () => undefined),
				loadActivity: vi.fn(async () => undefined),
			});

			expect(() => render(<App />)).not.toThrow();
			const snapshotWarnings = errorSpy.mock.calls.filter((args) =>
				args.some((arg) => typeof arg === "string" && arg.includes("getSnapshot")),
			);
			expect(snapshotWarnings).toEqual([]);
		});
	});
});
