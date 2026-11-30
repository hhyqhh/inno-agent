import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { linkKatexFontsPlugin, patchMiniLitMarkedPlugin, stubLmStudioPlugin } from "../inno-agent/web/vite-shared-plugins.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const monoRoot = resolve(__dirname, "../..");
const webSrc = resolve(__dirname, "../inno-agent/web/src");

export default defineConfig({
	// Relative base so the site works under any sub-path (GitHub Pages project
	// sites, S3 prefixes, etc.).
	base: "./",
	optimizeDeps: {
		// The main app's vite config discovers pi-web-ui statically (it lives
		// inside that app's root), so highlight.js etc. get prebundled with
		// CJS→ESM interop. Here pi-web-ui is only reached through the @inno-web
		// source alias at runtime, which the dep scanner doesn't follow — raw
		// mini-lit then imports raw highlight.js/lib (CJS) and crashes with
		// "does not provide an export named 'default'". Force-prebundle it.
		// mini-lit is served raw (excluded below, so the marked patch transform
		// applies), and its CodeBlock.js deep-imports these CJS subpaths — they
		// must each be prebundled with interop or dev mode crashes with
		// "does not provide an export named 'default'".
		include: [
			"@earendil-works/pi-web-ui",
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
		exclude: ["@mariozechner/mini-lit"],
	},
	resolve: {
		alias: {
			// Import the main app's rendering components straight from source so
			// the showcase always reflects the current frontend at build time.
			"@inno-web": webSrc,
		},
	},
	plugins: [
		stubLmStudioPlugin,
		patchMiniLitMarkedPlugin,
		react(),
		linkKatexFontsPlugin(monoRoot),
		tailwindcss(),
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
				onlyExplicitManualChunks: true,
				manualChunks(id) {
					if (!id.includes("node_modules")) return undefined;
					if (
						id.includes("/node_modules/react/") ||
						id.includes("/node_modules/react-dom/") ||
						id.includes("/node_modules/scheduler/")
					) {
						return "react-vendor";
					}
					if (id.includes("/node_modules/@earendil-works/pi-web-ui/")) {
						return "pi-web-ui";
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
