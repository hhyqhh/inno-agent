import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { defineConfig, type Plugin, type ResolvedConfig } from "vite";
import { patchWordEditorMath } from "./src/react/office/word-editor-math-compat.js";
import { patchWordEditorRendering } from "./src/react/office/word-editor-render-compat.js";
import { patchWordEditorVml } from "./src/react/office/word-editor-vml-compat.js";
import { zodRootAliasPlugin } from "./vite.zod-alias.js";

const webDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(webDir, "..", "..", "..");
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function readGit(args: string[]): string {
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

function resolveBuildInfo() {
	const envSha = (process.env.INNO_BUILD_SHA || process.env.GITHUB_SHA || "").trim();
	const rawSha = envSha || readGit(["rev-parse", "HEAD"]);
	const commitSha = COMMIT_SHA_RE.test(rawSha) ? rawSha.toLowerCase() : "";
	const shortSha = commitSha ? commitSha.slice(0, 8) : "";

	const envTime = (process.env.INNO_BUILD_TIME || "").trim();
	const rawTime = envTime || readGit(["show", "-s", "--format=%cI", "HEAD"]);
	const commitTime = rawTime && Number.isFinite(Date.parse(rawTime)) ? rawTime : "";

	// Only inspect local working tree when commit came from git, so CI builds
	// with fetched binaries or patched assets never report a false dirty suffix.
	const dirty = !envSha && Boolean(commitSha) && Boolean(readGit(["status", "--porcelain"]));

	return {
		"import.meta.env.VITE_INNO_COMMIT_SHA": JSON.stringify(commitSha),
		"import.meta.env.VITE_INNO_COMMIT_SHORT_SHA": JSON.stringify(shortSha),
		"import.meta.env.VITE_INNO_COMMIT_TIME": JSON.stringify(commitTime),
		"import.meta.env.VITE_INNO_BUILD_DIRTY": JSON.stringify(dirty ? "1" : ""),
	};
}

const COMPRESSIBLE_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".json", ".svg"]);
const HEAVY_LAZY_CHUNK_PATTERNS = [
	"PromptDialog",
	"markdown-editor",
	"codemirror",
	"cytoscape",
	"xlsx",
	"ooxml",
];

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/**
 * Precompress static assets into `.br` / `.gz` siblings for `server/static-serve.ts`.
 * Disabled by default because compressing ~45 MB of bundles with Brotli adds ~46s to
 * every local build, while Electron and local dev serve over loopback. Set
 * `INNO_PRECOMPRESS=1` (used in `Dockerfile`) to enable concurrent precompression.
 */
function precompressStaticAssetsPlugin(thresholdBytes = 10 * 1024): Plugin {
	let resolvedConfig: ResolvedConfig;

	async function compressFile(filePath: string): Promise<void> {
		const source = await readFile(filePath);
		// Quality 6 + level 6 gives near-optimal web ratios at ~10x faster throughput than quality 11.
		const [br, gz] = await Promise.all([
			brotliCompressAsync(source, {
				params: {
					[zlibConstants.BROTLI_PARAM_QUALITY]: 6,
				},
			}),
			gzipAsync(source, { level: 6 }),
		]);
		const writes: Promise<void>[] = [];
		if (br.length < source.length) writes.push(writeFile(`${filePath}.br`, br));
		if (gz.length < source.length) writes.push(writeFile(`${filePath}.gz`, gz));
		if (writes.length > 0) await Promise.all(writes);
	}

	async function collectFiles(dir: string, out: string[]): Promise<void> {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const fullPath = join(dir, entry.name);
			if (entry.isDirectory()) {
				await collectFiles(fullPath, out);
			} else if (entry.isFile()) {
				const ext = extname(fullPath);
				if (!COMPRESSIBLE_EXTENSIONS.has(ext) || fullPath.endsWith(".br") || fullPath.endsWith(".gz")) continue;
				const fileStat = await stat(fullPath);
				if (fileStat.size >= thresholdBytes) out.push(fullPath);
			}
		}
	}

	return {
		name: "inno-precompress-static-assets",
		apply(_config, { command }) {
			return command === "build" && process.env.INNO_PRECOMPRESS === "1";
		},
		configResolved(config) {
			resolvedConfig = config;
		},
		async closeBundle() {
			const files: string[] = [];
			await collectFiles(resolve(resolvedConfig.root, resolvedConfig.build.outDir), files);
			const concurrency = Math.max(2, Math.min(8, cpus().length));
			let index = 0;
			async function worker(): Promise<void> {
				while (index < files.length) {
					const file = files[index++];
					await compressFile(file);
				}
			}
			await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));
		},
	};
}

export default defineConfig({
	define: resolveBuildInfo(),
	optimizeDeps: {
		// Keep the pinned math projector visible to the compatibility transform,
		// and keep @silurus/ooxml unbundled so its WASM/worker assets resolve.
		exclude: ["@docx-editor.dev/core", "@docx-editor.dev/react", "@silurus/ooxml"],
	},
	plugins: [
		{ name: "inno-docx-vml-compat", enforce: "pre", transform: async (code, id) => { const patched = await patchWordEditorVml(code, id); return patched === null ? null : { code: patched, map: null }; } },
		{ name: "inno-docx-render-compat", enforce: "pre", transform: (code, id) => { const patched = patchWordEditorRendering(code, id); return patched === null ? null : { code: patched, map: null }; } },
		{ name: "inno-docx-math-compat", enforce: "pre", transform: (code, id) => { const patched = patchWordEditorMath(code, id); return patched === null ? null : { code: patched, map: null }; } },
	react(),
	zodRootAliasPlugin(webDir),
	precompressStaticAssetsPlugin(),
		tailwindcss(),
	],
	server: {
		port: 5173,
		proxy: {
			"/api": {
				// Avoid Windows resolving localhost to ::1 while the Node server is
				// listening on IPv4, which otherwise turns every dev API call into 502.
				// Preserve the incoming Host header (do not set changeOrigin: true) so
				// backend Origin/Host validation sees matching localhost:5173 headers.
				target: "http://127.0.0.1:3000",
				ws: true,
			},
			"/health": "http://127.0.0.1:3000",
		},
	},
	worker: {
		// BetterOffice 0.5.0 spawns its resident layout engine through
		// `new Worker(new URL(...))`; code-splitting that worker requires ESM
		// output (Vite's iife default cannot split chunks).
		format: "es",
	},
	build: {
		// DOCX's HarfBuzz WASM loader uses top-level await. The desktop shell
		// and supported current browsers provide ES2022 module evaluation.
		target: "es2022",
		// The editor and office-preview dependencies are intentionally lazy-loaded
		// and can produce large, standalone chunks. Keep the warning focused on
		// accidental growth of the initial application payload.
		chunkSizeWarningLimit: 2048,
		modulePreload: {
			resolveDependencies: (_filename, deps) => deps.filter((dep) => !HEAVY_LAZY_CHUNK_PATTERNS.some((pattern) => dep.includes(pattern))),
		},
		rollupOptions: {
			output: {
				// Vite 8 (Rolldown) assigns modules explicitly matched by manualChunks.
				// Isolate the React runtime in its own vendor chunk and let
				// `LazyMarkdownEditor.tsx`'s dynamic `import("@uiw/react-md-editor")`
				// form a natural async boundary; otherwise Rolldown absorbs CJS `react`
				// into a forced `markdown-editor` chunk and makes the initial boot
				// entry synchronously import 1+ MB of editor JS and CSS.
				manualChunks(id) {
					if (id.includes("vite/preload-helper")) {
						return "vite-preload-helper";
					}
					if (!id.includes("node_modules")) return undefined;
					if (
						id.includes("/node_modules/react/") ||
						id.includes("/node_modules/react-dom/") ||
						id.includes("/node_modules/scheduler/")
					) {
						return "react-vendor";
					}
					// Match Cytoscape itself, not related packages such as
					// cytoscape-cose-bilkent/cytoscape-fcose. Those extensions are
					// loaded by Mermaid and have a dependency cycle with Cytoscape;
					// forcing both sides into named manual chunks makes the browser
					// evaluate the extension before Cytoscape's default export exists.
					if (id.includes("/node_modules/cytoscape/")) {
						return "cytoscape";
					}
					if (id.includes("/node_modules/katex/")) {
						return "katex";
					}
					if (id.includes("/node_modules/xlsx/")) {
						return "xlsx";
					}
					return undefined;
				},
			},
		},
	},
});
