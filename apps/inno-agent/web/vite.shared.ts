import { execFileSync } from "node:child_process";
import type { Plugin } from "vite";
import { patchPdfViewerSelection } from "./src/react/office/pdf-viewer-compat.js";
import { patchWordEditorMath } from "./src/react/office/word-editor-math-compat.js";
import { patchWordEditorRendering } from "./src/react/office/word-editor-render-compat.js";

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

/** Packages excluded from Vite pre-bundling so compat transforms and WASM/worker assets resolve identically in web and showcase. */
export const SHARED_OPTIMIZE_DEPS_EXCLUDE = [
	"@docx-editor.dev/core",
	"@docx-editor.dev/react",
	"@silurus/ooxml",
	"pdfjs-dist/web/pdf_viewer.mjs",
];

function readGit(repoRoot: string, args: string[]): string {
	try {
		return execFileSync("git", args, {
			cwd: repoRoot,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
	} catch {
		return "";
	}
}

/** Resolve build commit metadata injected via Vite `define` for both web and showcase builds. */
export function resolveBuildInfo(repoRoot: string): Record<string, string> {
	const envSha = (process.env.INNO_BUILD_SHA || process.env.GITHUB_SHA || "").trim();
	const rawSha = envSha || readGit(repoRoot, ["rev-parse", "HEAD"]);
	const commitSha = COMMIT_SHA_RE.test(rawSha) ? rawSha.toLowerCase() : "";
	const shortSha = commitSha ? commitSha.slice(0, 8) : "";

	const envTime = (process.env.INNO_BUILD_TIME || "").trim();
	const rawTime = envTime || readGit(repoRoot, ["show", "-s", "--format=%cI", "HEAD"]);
	const commitTime = rawTime && Number.isFinite(Date.parse(rawTime)) ? rawTime : "";

	// Only inspect local working tree when commit came from git, so CI builds
	// with fetched binaries or patched assets never report a false dirty suffix.
	const dirty = !envSha && Boolean(commitSha) && Boolean(readGit(repoRoot, ["status", "--porcelain"]));

	return {
		"import.meta.env.VITE_INNO_COMMIT_SHA": JSON.stringify(commitSha),
		"import.meta.env.VITE_INNO_COMMIT_SHORT_SHA": JSON.stringify(shortSha),
		"import.meta.env.VITE_INNO_COMMIT_TIME": JSON.stringify(commitTime),
		"import.meta.env.VITE_INNO_BUILD_DIRTY": JSON.stringify(dirty ? "1" : ""),
	};
}

/** Keep the same document engines in the desktop app, web and showcase. */
export function createOfficeCompatPlugins(): Plugin[] {
	return [
		{
			name: "inno-pdf-selection-compat",
			enforce: "pre",
			transform: (code, id) => {
				const patched = patchPdfViewerSelection(code, id);
				return patched === null ? null : { code: patched, map: null };
			},
		},
		{
			name: "inno-docx-render-compat",
			enforce: "pre",
			transform: (code, id) => {
				const patched = patchWordEditorRendering(code, id);
				return patched === null ? null : { code: patched, map: null };
			},
		},
		{
			name: "inno-docx-math-compat",
			enforce: "pre",
			transform: (code, id) => {
				const patched = patchWordEditorMath(code, id);
				return patched === null ? null : { code: patched, map: null };
			},
		},
	];
}
