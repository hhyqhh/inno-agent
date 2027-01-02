import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { createOfficeCompatPlugins, resolveBuildInfo, SHARED_OPTIMIZE_DEPS_EXCLUDE } from "../inno-agent/web/vite.shared.js";
import { zodRootAliasPlugin } from "../inno-agent/web/vite.zod-alias.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(__dirname, "..", "..");
const webDir = resolve(__dirname, "../inno-agent/web");
const webSrc = resolve(webDir, "src");
const webPublicDir = resolve(webDir, "public");
const SHARED_ICON_DIRS = ["provider-icons", "plugin-icons", "skill-icons", "tab-icons"] as const;
const SHARED_ICON_PATH = new RegExp(`^/(${SHARED_ICON_DIRS.join("|")})/(.+)$`);
const ICON_MIME_BY_EXT: Record<string, string> = {
	".svg": "image/svg+xml; charset=utf-8",
	".png": "image/png",
	".webp": "image/webp",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
};

function shareProductIconsPlugin(): Plugin {
	let outDir = resolve(__dirname, "dist");
	return {
		name: "showcase-share-product-icons",
		configResolved(config) {
			outDir = resolve(config.root, config.build.outDir);
		},
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const rawUrl = req.url?.split("?")[0] ?? "";
				const match = rawUrl.match(SHARED_ICON_PATH);
				if (!match) {
					next();
					return;
				}
				const [, dirName, rawSubpath] = match;
				const dirRoot = resolve(webPublicDir, dirName);
				let decodedSubpath: string;
				try {
					decodedSubpath = decodeURIComponent(rawSubpath);
				} catch {
					next();
					return;
				}
				const targetFile = resolve(dirRoot, decodedSubpath);
				if (!targetFile.startsWith(`${dirRoot}${sep}`) || !existsSync(targetFile) || !statSync(targetFile).isFile()) {
					next();
					return;
				}
				const contentType = ICON_MIME_BY_EXT[extname(targetFile).toLowerCase()];
				if (contentType) res.setHeader("Content-Type", contentType);
				res.end(readFileSync(targetFile));
			});
		},
		closeBundle() {
			for (const dirName of SHARED_ICON_DIRS) {
				const srcDir = resolve(webPublicDir, dirName);
				if (!existsSync(srcDir)) continue;
				cpSync(srcDir, resolve(outDir, dirName), { recursive: true });
			}
		},
	};
}

export default defineConfig({
	// Relative base so the site works under any sub-path (GitHub Pages project
	// sites, S3 prefixes, etc.).
	base: "./",
	define: resolveBuildInfo(repoRoot),
	optimizeDeps: {
		exclude: SHARED_OPTIMIZE_DEPS_EXCLUDE,
	},
	resolve: {
		alias: {
			// Import the main app's rendering components straight from source so
			// the showcase always reflects the current frontend at build time.
			"@inno-web": webSrc,
		},
	},
	plugins: [
		...createOfficeCompatPlugins(),
		react(),
		zodRootAliasPlugin(webDir),
		tailwindcss(),
		shareProductIconsPlugin(),
	],
	server: {
		port: 5174,
	},
	worker: {
		// Mirror apps/inno-agent/web: BetterOffice spawns ESM workers that require chunk splitting.
		format: "es",
	},
	build: {
		// Mirror apps/inno-agent/web: DOCX HarfBuzz WASM loader uses top-level await.
		target: "es2022",
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (!id.includes("node_modules")) return undefined;
					if (
						id.includes("/node_modules/react/") ||
						id.includes("/node_modules/react-dom/") ||
						id.includes("/node_modules/scheduler/")
					) {
						return "react-vendor";
					}
					if (id.includes("/node_modules/katex/")) {
						return "katex";
					}
					return undefined;
				},
			},
		},
	},
});
