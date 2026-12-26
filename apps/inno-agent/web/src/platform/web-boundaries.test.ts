import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_SRC_DIR = resolve(import.meta.dirname, "..");

function collectSourceFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			files.push(...collectSourceFiles(full));
		} else if (/\.(?:ts|tsx)$/.test(entry) && !/\.test\.(?:ts|tsx)$/.test(entry)) {
			files.push(full);
		}
	}
	return files;
}

function stripComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

describe("web UI and store boundaries", () => {
	const reactFiles = collectSourceFiles(join(WEB_SRC_DIR, "react"));
	const storeFiles = collectSourceFiles(join(WEB_SRC_DIR, "stores"));

	it("forbids direct fetch() calls in react/ and stores/ (use web/src/api/ instead)", () => {
		const violations: string[] = [];
		for (const file of [...reactFiles, ...storeFiles]) {
			const code = stripComments(readFileSync(file, "utf8"));
			if (/(?<![.\w$])fetch\s*\(/.test(code)) {
				violations.push(relative(WEB_SRC_DIR, file).replaceAll("\\", "/"));
			}
		}
		expect(violations).toEqual([]);
	});

	it("forbids direct window.innoDesktop access in react/ (use platform/desktop-bridge.ts instead)", () => {
		const violations: string[] = [];
		for (const file of reactFiles) {
			const code = stripComments(readFileSync(file, "utf8"));
			if (/\bwindow\.innoDesktop\b/.test(code)) {
				violations.push(relative(WEB_SRC_DIR, file).replaceAll("\\", "/"));
			}
		}
		expect(violations).toEqual([]);
	});
});
