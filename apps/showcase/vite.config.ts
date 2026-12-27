import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const webSrc = resolve(__dirname, "../inno-agent/web/src");

export default defineConfig({
	// Relative base so the site works under any sub-path (GitHub Pages project
	// sites, S3 prefixes, etc.).
	base: "./",
	optimizeDeps: {
		exclude: ["@silurus/ooxml"],
	},
	resolve: {
		alias: {
			// Import the main app's rendering components straight from source so
			// the showcase always reflects the current frontend at build time.
			"@inno-web": webSrc,
		},
	},
	plugins: [
		react(),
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
