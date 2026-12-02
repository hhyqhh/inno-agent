import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { mkdirSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { defineConfig, type Plugin, type ResolvedConfig } from "vite";
import { patchWordEditorMath } from "./src/react/office/word-editor-math-compat.js";
import { patchWordEditorRendering } from "./src/react/office/word-editor-render-compat.js";
import { patchWordEditorVml } from "./src/react/office/word-editor-vml-compat.js";
import { linkKatexFontsPlugin, patchMiniLitMarkedPlugin, stubLmStudioPlugin } from "./vite-shared-plugins.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const monoRoot = resolve(__dirname, "../../..");
const COMPRESSIBLE_EXTENSIONS = new Set([".js", ".mjs", ".css", ".html", ".json", ".svg"]);
const HEAVY_LAZY_CHUNK_PATTERNS = [
	"pi-web-ui",
	"PromptDialog",
	"markdown-editor",
	"codemirror",
	"cytoscape",
	"xlsx",
	"docx-preview",
	"ooxml",
];

function sanitizeUploadName(name: string): string {
	const cleaned = name
		.replace(/[/\\?%*:|"<>]/g, "-")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned || "upload";
}

function uploadExtension(fileName: string, mimeType: string): string {
	const ext = extname(fileName);
	if (ext) return ext;
	if (mimeType === "application/pdf") return ".pdf";
	if (mimeType.includes("wordprocessingml")) return ".docx";
	if (mimeType.includes("spreadsheetml")) return ".xlsx";
	if (mimeType.includes("presentationml")) return ".pptx";
	if (mimeType === "text/markdown") return ".md";
	if (mimeType.startsWith("image/")) return `.${mimeType.slice("image/".length).replace("jpeg", "jpg")}`;
	if (mimeType.startsWith("text/")) return ".txt";
	return ".bin";
}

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
	optimizeDeps: {
		// Serve mini-lit as plain ESM so patchMiniLitMarkedPlugin's transform
		// hook sees MarkdownBlock.js in dev mode (prebundled deps skip transforms).
		// Keep the pinned math projector visible to the compatibility transform.
		exclude: ["@mariozechner/mini-lit", "@docx-editor.dev/core", "@docx-editor.dev/react"],
		// mini-lit is deliberately excluded, but both it and pi-web-ui import
		// highlight.js. Its ESM facade default-imports a CommonJS core module;
		// serving that facade raw makes browsers fail with "does not provide an
		// export named default" when the first assistant Markdown is rendered.
		// Prebundle highlight.js so Vite supplies the required CJS interop wrapper.
		include: [
			"highlight.js",
			"highlight.js/lib/core",
			"highlight.js/lib/languages/bash",
			"highlight.js/lib/languages/css",
			"highlight.js/lib/languages/javascript",
			"highlight.js/lib/languages/json",
			"highlight.js/lib/languages/python",
			"highlight.js/lib/languages/sql",
			"highlight.js/lib/languages/typescript",
			"highlight.js/lib/languages/xml",
		],
	},
	plugins: [
		{ name: "inno-docx-vml-compat", enforce: "pre", transform: async (code, id) => { const patched = await patchWordEditorVml(code, id); return patched === null ? null : { code: patched, map: null }; } },
		{ name: "inno-docx-render-compat", enforce: "pre", transform: (code, id) => { const patched = patchWordEditorRendering(code, id); return patched === null ? null : { code: patched, map: null }; } },
		{ name: "inno-docx-math-compat", enforce: "pre", transform: (code, id) => { const patched = patchWordEditorMath(code, id); return patched === null ? null : { code: patched, map: null }; } },
		stubLmStudioPlugin,
		patchMiniLitMarkedPlugin,
		react(),
		linkKatexFontsPlugin(monoRoot),
		{
			name: "inno-dev-upload-api",
			configureServer(server) {
				server.middlewares.use("/api/l2/raw/upload", (req, res, next) => {
					if (req.method !== "POST") {
						next();
						return;
					}

					let raw = "";
					req.on("data", (chunk: Buffer) => {
						raw += chunk.toString();
					});
					req.on("end", () => {
						try {
							const body = JSON.parse(raw || "{}") as Record<string, unknown>;
							const fileName = typeof body.fileName === "string" ? body.fileName : "";
							const mimeType = typeof body.mimeType === "string" ? body.mimeType : "application/octet-stream";
							const dataBase64 = typeof body.dataBase64 === "string" ? body.dataBase64 : "";
							if (!fileName || !dataBase64) {
								res.statusCode = 400;
								res.setHeader("Content-Type", "application/json; charset=utf-8");
								res.end(JSON.stringify({ error: "Missing fileName or dataBase64" }));
								return;
							}

							const dir = join(process.cwd(), "..", "data", "l2", "raw", "uploads");
							mkdirSync(dir, { recursive: true });
							const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
							const safeName = sanitizeUploadName(fileName);
							const ext = uploadExtension(safeName, mimeType);
							const base = basename(safeName, ext).slice(0, 80) || "upload";
							const outputName = `${timestamp}-${base}${ext}`;
							const outputPath = join(dir, outputName);
							const data = Buffer.from(dataBase64, "base64");
							writeFileSync(outputPath, data);

							res.statusCode = 201;
							res.setHeader("Content-Type", "application/json; charset=utf-8");
							res.end(JSON.stringify({
								fileName,
								mimeType,
								size: data.length,
								rawPath: join("raw", "uploads", outputName),
							}));
						} catch (err) {
							res.statusCode = 500;
							res.setHeader("Content-Type", "application/json; charset=utf-8");
							res.end(JSON.stringify({ error: err instanceof Error ? err.message : "Upload failed" }));
						}
					});
				});
			},
		},
		precompressStaticAssetsPlugin(),
		tailwindcss(),
	],
	optimizeDeps: {
		exclude: ["@silurus/ooxml"],
	},
	server: {
		port: 5173,
		proxy: {
			"/api": {
				// Avoid Windows resolving localhost to ::1 while the Node server is
				// listening on IPv4, which otherwise turns every dev API call into 502.
				target: "http://127.0.0.1:3000",
				changeOrigin: true,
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
				// Only assign modules that explicitly match manualChunks below.
				// Without this, Rollup merges each matched module's whole dependency
				// subtree into the manual chunk — which dragged mini-lit's
				// MarkdownBlock.js (statically imported by main.tsx for QuestionDialog)
				// into the pi-web-ui chunk, making that 2MB chunk a static dependency
				// of the entry and defeating the lazy loading entirely.
				onlyExplicitManualChunks: true,
				manualChunks(id) {
					if (id.includes("vite/preload-helper")) {
						return "vite-preload-helper";
					}
					if (!id.includes("node_modules")) return undefined;
					if (
						id.includes("/node_modules/@uiw/react-md-editor/") ||
						id.includes("/node_modules/@uiw/react-markdown-preview/")
					) {
						return "markdown-editor";
					}
					// NOTE: @mariozechner/mini-lit is deliberately NOT assigned here.
					// main.tsx statically imports mini-lit/dist/MarkdownBlock.js (needed by
					// QuestionDialog), so forcing all of mini-lit into the pi-web-ui chunk
					// would make that chunk a static dependency of the entry and defeat the
					// lazy loading of pi-web-ui (and its katex/docx-preview/xlsx deps).
					// Leaving mini-lit unassigned lets Rollup put only MarkdownBlock's
					// closure into the entry graph; the rest stays inside the lazy chunk.
					if (
						id.includes("/node_modules/@earendil-works/pi-web-ui/") ||
						id.includes("/node_modules/@juicesharp/")
					) {
						return "pi-web-ui";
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
					if (id.includes("/node_modules/docx-preview/")) {
						return "docx-preview";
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
