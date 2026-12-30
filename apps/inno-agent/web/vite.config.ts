import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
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

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const SWAP_LOCK_TIMEOUT_MS = 15_000;
const SWAP_LOCK_STALE_MS = 60_000;

async function sleep(ms: number): Promise<void> {
	await new Promise((r) => setTimeout(r, ms));
}

async function renameWithRetry(from: string, to: string): Promise<void> {
	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			await rename(from, to);
			return;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (!code || !RETRYABLE_RENAME_CODES.has(code) || attempt === 4) throw err;
			await sleep(50 * (attempt + 1));
		}
	}
}

function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function acquireSwapLock(lockDir: string): Promise<void> {
	const ownerFile = join(lockDir, "owner.json");
	await mkdir(dirname(lockDir), { recursive: true });
	const deadline = Date.now() + SWAP_LOCK_TIMEOUT_MS;
	for (;;) {
		try {
			await mkdir(lockDir);
			await writeFile(ownerFile, JSON.stringify({ pid: process.pid, createdAt: Date.now() }), "utf8").catch(() => {});
			return;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
			let isStale = false;
			try {
				const raw = await readFile(ownerFile, "utf8");
				const parsed = JSON.parse(raw) as { pid?: unknown; createdAt?: unknown };
				const dead = typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0 && !isProcessAlive(parsed.pid);
				const expired = typeof parsed.createdAt === "number" && Date.now() - parsed.createdAt > SWAP_LOCK_STALE_MS;
				isStale = dead || expired;
			} catch {
				const info = await stat(lockDir).catch(() => null);
				isStale = Boolean(info && Date.now() - info.mtimeMs > SWAP_LOCK_STALE_MS);
			}
			if (isStale) {
				await rm(lockDir, { recursive: true, force: true }).catch(() => {});
				continue;
			}
			if (Date.now() >= deadline) {
				throw new Error(`Timed out waiting for web dist swap lock: ${lockDir}`);
			}
			await sleep(50);
		}
	}
}

async function precompressDirectory(targetDir: string, thresholdBytes: number): Promise<void> {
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

	const files: string[] = [];
	await collectFiles(targetDir, files);
	const concurrency = Math.max(2, Math.min(8, cpus().length));
	let index = 0;
	async function worker(): Promise<void> {
		while (index < files.length) {
			const file = files[index++];
			await compressFile(file);
		}
	}
	await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, () => worker()));
}

/**
 * Stage Vite builds into a sibling directory under `.dist-tmp/` and swap into
 * `dist/` only after bundle write (and optional precompression) succeeds.
 * Keeping precompression inside the same `closeBundle` hook avoids Vite 8's
 * parallel `closeBundle` race, while running Electron / local servers never see
 * an emptied or partially written `dist/`.
 */
function atomicDistBuildPlugin(thresholdBytes = 10 * 1024): Plugin {
	let resolvedConfig: ResolvedConfig;
	let useAtomicSwap = false;
	let finalDir = "";
	let tmpRoot = "";
	let stagingDir = "";
	let backupDir = "";
	let lockDir = "";
	let buildFailed = false;
	let writeSucceeded = false;

	return {
		name: "inno-atomic-dist-build",
		apply(_config, { command }) {
			return command === "build";
		},
		config(userConfig) {
			const explicitlyTargeted = Boolean(userConfig.build?.outDir);
			const watchMode = Boolean(userConfig.build?.watch);
			const disabled = process.env.INNO_ATOMIC_DIST === "0";
			if (explicitlyTargeted || watchMode || userConfig.build?.write === false || disabled) {
				useAtomicSwap = false;
				return null;
			}
			const rootDir = resolve(userConfig.root ?? webDir);
			const token = `${process.pid}-${randomUUID()}`;
			useAtomicSwap = true;
			finalDir = resolve(rootDir, "dist");
			tmpRoot = resolve(dirname(finalDir), ".dist-tmp");
			const relStaging = `.dist-tmp/staging-${token}`;
			stagingDir = resolve(rootDir, relStaging);
			backupDir = join(tmpRoot, `backup-${token}`);
			lockDir = join(tmpRoot, "swap.lock");
			return {
				build: {
					outDir: relStaging,
					emptyOutDir: true,
				},
			};
		},
		configResolved(config) {
			resolvedConfig = config;
		},
		buildStart() {
			buildFailed = false;
			writeSucceeded = false;
		},
		buildEnd(error) {
			if (error) buildFailed = true;
		},
		renderError() {
			buildFailed = true;
		},
		writeBundle: {
			order: "post",
			handler() {
				writeSucceeded = true;
			},
		},
		async closeBundle(error) {
			const shouldPrecompress = process.env.INNO_PRECOMPRESS === "1";
			if (!useAtomicSwap) {
				if (!error && !buildFailed && writeSucceeded && shouldPrecompress) {
					await precompressDirectory(resolve(resolvedConfig.root, resolvedConfig.build.outDir), thresholdBytes);
				}
				return;
			}

			if (error || buildFailed || !writeSucceeded) {
				await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
				await rmdir(tmpRoot).catch(() => {});
				return;
			}

			try {
				if (shouldPrecompress) {
					await precompressDirectory(stagingDir, thresholdBytes);
				}
				// Guard against swapping an empty directory if an upstream plugin swallowed an error.
				await stat(join(stagingDir, "index.html"));

				await acquireSwapLock(lockDir);
				let movedExisting = false;
				try {
					const existing = await stat(finalDir).catch((err: NodeJS.ErrnoException) => {
						if (err.code === "ENOENT") return null;
						throw err;
					});
					if (existing) {
						await renameWithRetry(finalDir, backupDir);
						movedExisting = true;
					}
					try {
						await renameWithRetry(stagingDir, finalDir);
					} catch (swapErr) {
						if (movedExisting) {
							await renameWithRetry(backupDir, finalDir).catch((rollbackErr) => {
								resolvedConfig.logger.error(`[inno-atomic-dist-build] rollback failed: ${String(rollbackErr)}`);
							});
						}
						throw swapErr;
					}
				} finally {
					await rm(lockDir, { recursive: true, force: true }).catch(() => {});
				}

				if (movedExisting) {
					await rm(backupDir, { recursive: true, force: true }).catch((cleanupErr) => {
						resolvedConfig.logger.warn(`[inno-atomic-dist-build] backup cleanup failed: ${String(cleanupErr)}`);
					});
				}
				await rmdir(tmpRoot).catch(() => {});
			} catch (finalizeErr) {
				await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
				await rmdir(tmpRoot).catch(() => {});
				throw finalizeErr;
			}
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
	atomicDistBuildPlugin(),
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
