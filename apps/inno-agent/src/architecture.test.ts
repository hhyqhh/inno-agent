import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_DIR = resolve(import.meta.dirname);

function collectTsFiles(dir: string): string[] {
	const files: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			files.push(...collectTsFiles(full));
		} else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
			files.push(full);
		}
	}
	return files;
}

function extractRelativeImports(filePath: string): string[] {
	const source = readFileSync(filePath, "utf-8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/(^|[^:\\])\/\/.*$/gm, "$1");
	const imports: string[] = [];
	const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.\.?\/[^"']+)["']/g;
	for (const match of source.matchAll(re)) {
		const spec = match[1];
		const resolved = resolve(dirname(filePath), spec).replace(/\.js$/, ".ts");
		imports.push(relative(SRC_DIR, resolved).replaceAll("\\", "/"));
	}
	return imports;
}

describe("backend module dependency boundaries", () => {
	const files = collectTsFiles(SRC_DIR);

	function violationsFor(
		sourceMatch: (relPath: string) => boolean,
		forbiddenTarget: (targetRelPath: string) => boolean,
	): string[] {
		const violations: string[] = [];
		for (const file of files) {
			const rel = relative(SRC_DIR, file).replaceAll("\\", "/");
			if (!sourceMatch(rel)) continue;
			for (const target of extractRelativeImports(file)) {
				if (forbiddenTarget(target)) {
					violations.push(`${rel} -> ${target}`);
				}
			}
		}
		return violations;
	}

	it("keeps storage/ leaf-level with zero sibling or parent module dependencies", () => {
		expect(violationsFor(
			(rel) => rel.startsWith("storage/"),
			(target) => !target.startsWith("storage/"),
		)).toEqual([]);
	});

	it("forbids domain modules (memory, agent) from importing server/", () => {
		expect(violationsFor(
			(rel) => /^(memory|agent)\//.test(rel),
			(target) => target.startsWith("server/") || target === "server.ts",
		)).toEqual([]);
	});

	it("forbids reverse edge runtime -> office", () => {
		expect(violationsFor(
			(rel) => rel === "runtime.ts",
			(target) => target.startsWith("office/"),
		)).toEqual([]);
	});
});
