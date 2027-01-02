import { resolve } from "node:path";
import type { Plugin } from "vite";

/**
 * Pin `zod` imports from web sources to the repo-root copy.
 *
 * `@openuidev/lang-core` is hoisted to the repo root and so resolves `zod`
 * to `node_modules/zod` there (3.25.x). Web sources sit under
 * `apps/inno-agent`, whose nested `zod@4` shadows that copy on disk. The two
 * must share one zod: lang-core creates `Component.ref` schemas with its own
 * zod and web code composes them inside `z.union` (see
 * `src/react/markdown/openui/definitions.ts`). Two zod versions do not
 * type-check together and composing across them is undefined, so npm cannot
 * fix this (it places a workspace's deps by link location, not real path).
 *
 * Shared by `vite.config.ts` and the root `vitest.config.ts`. Scope is the
 * importer: only files under web `src/` are redirected, so dependencies keep
 * whatever zod npm resolved for them.
 */
export function zodRootAliasPlugin(webDir: string): Plugin {
	const webSrc = `${resolve(webDir, "src")}/`;
	// Resolving from a path at the repo root makes Vite pick the same hoisted
	// copy lang-core sees, through the package's normal `exports` map.
	const rootImporter = resolve(webDir, "../../../package.json");

	return {
		name: "inno-web-zod-root-alias",
		enforce: "pre",
		async resolveId(source, importer, options) {
			if (importer === undefined || !importer.startsWith(webSrc)) return null;
			if (source !== "zod" && !source.startsWith("zod/")) return null;
			return this.resolve(source, rootImporter, { ...options, skipSelf: true });
		},
	};
}
