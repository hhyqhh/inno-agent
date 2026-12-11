import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

function resolveAppCssPath(): string {
	// Avoid `new URL("./app.css", import.meta.url)` because Vite rewrites static
	// asset URLs in the web test environment to non-file schemes.
	if (import.meta.url.startsWith("file:")) {
		return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app.css");
	}
	return path.resolve(process.cwd(), "apps/inno-agent/web/src/app.css");
}

const APP_CSS_PATH = resolveAppCssPath();

/**
 * Reads app.css and inlines relative `./styles/*.css` @import statements in order
 * so CSS contract tests continue to inspect the full composed stylesheet.
 */
export async function readAppCss(): Promise<string> {
	const entry = await readFile(APP_CSS_PATH, "utf8");
	const baseDir = path.dirname(APP_CSS_PATH);
	const lines = entry.split("\n");
	const parts: string[] = [];

	for (const line of lines) {
		const match = line.match(/^\s*@import\s+["'](\.\/styles\/[^"']+)["']\s*;\s*$/);
		if (match) {
			const targetPath = path.resolve(baseDir, match[1]);
			parts.push(await readFile(targetPath, "utf8"));
		} else {
			parts.push(line);
		}
	}

	return parts.join("\n");
}
