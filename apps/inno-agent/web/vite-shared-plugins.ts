import { cpSync, existsSync, lstatSync, symlinkSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Shared Vite plugins used by both `apps/inno-agent/web` and `apps/showcase`
 * so `@earendil-works/pi-web-ui` and `@mariozechner/mini-lit` bundle and run
 * identically without duplicated config.
 */

/** pi-web-ui depends on @lmstudio/sdk for model discovery; stub it out. */
export const stubLmStudioPlugin: Plugin = {
	name: "stub-lmstudio-sdk",
	enforce: "pre",
	resolveId(id: string) {
		if (id === "@lmstudio/sdk") return "\0stub:@lmstudio/sdk";
	},
	load(id: string) {
		if (id === "\0stub:@lmstudio/sdk") return "export const LMStudioClient = class {};";
	},
};

const MINILIT_MARKED_GUARD = "__innoRegisterMarkedExtensionsOnce";

/**
 * Guard `@mariozechner/mini-lit`'s MarkdownBlock `marked.use()` call so KaTeX
 * extensions register once per page load instead of growing unboundedly on
 * every render. Requires `@mariozechner/mini-lit` to be excluded from
 * `optimizeDeps`.
 */
export const patchMiniLitMarkedPlugin: Plugin = {
	name: "inno-patch-minilit-marked",
	enforce: "pre",
	transform(code: string, id: string) {
		const path = id.split("?", 1)[0];
		if (!path.includes("@mariozechner/mini-lit") || !path.endsWith("MarkdownBlock.js")) return null;
		if (code.includes(MINILIT_MARKED_GUARD)) return null;
		if (code.split("marked.use({").length !== 2) {
			console.warn("[inno-patch-minilit-marked] unexpected marked.use() count in MarkdownBlock.js — leaving upstream code untouched");
			return null;
		}
		const prelude = `function ${MINILIT_MARKED_GUARD}(markedInstance, options) {\n\tif (globalThis.__innoMarkedExtensionsDone) return;\n\tglobalThis.__innoMarkedExtensionsDone = true;\n\tmarkedInstance.use(options);\n}\n`;
		return {
			code: prelude + code.replace("marked.use({", `${MINILIT_MARKED_GUARD}(marked, {`),
			map: null,
		};
	},
};

/**
 * Link (or copy as fallback) KaTeX fonts into pi-web-ui's dist/fonts directory
 * so relative `url(fonts/KaTeX_...)` references in pi-web-ui's CSS resolve.
 */
export function linkKatexFontsPlugin(monoRoot: string): Plugin {
	return {
		name: "link-katex-fonts",
		buildStart() {
			const source = resolve(monoRoot, "node_modules/katex/dist/fonts");
			const target = resolve(monoRoot, "node_modules/@earendil-works/pi-web-ui/dist/fonts");
			if (existsSync(target)) return;
			// Clean up dangling symlinks (existsSync returns false, symlinkSync would fail with EEXIST).
			try {
				const stat = lstatSync(target);
				if (stat.isSymbolicLink()) unlinkSync(target);
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			}
			try {
				symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "EEXIST" && existsSync(target)) return;
				if (code !== "EPERM") throw err;
				cpSync(source, target, { recursive: true });
			}
		},
	};
}
