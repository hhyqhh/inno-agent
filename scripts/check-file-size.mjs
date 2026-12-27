#!/usr/bin/env node
// Ratcheting file-size gate for production JS/TS/TSX source files.
// Enforces a hard line cap (`maxLines`) for all new and compliant files while
// locking grandfathered legacy files in `scripts/file-size-budget.json` so they
// can only shrink over time.
//
// Usage:
//   node scripts/check-file-size.mjs            # verify against scripts/file-size-budget.json
//   node scripts/check-file-size.mjs --update   # tighten ceilings downward and retire <= maxLines entries
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_BUDGET_PATH = join(REPO_ROOT, "scripts", "file-size-budget.json");

export const DEFAULT_SCAN_ROOTS = [
	"apps/inno-agent/src",
	"apps/inno-agent/web/src",
	"electron",
	"apps/showcase/src",
];

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRS = new Set(["node_modules", "dist", "dist-electron", ".git"]);

function countLines(content) {
	if (content.length === 0) return 0;
	let newlines = 0;
	for (let i = 0; i < content.length; i++) {
		if (content.charCodeAt(i) === 10) newlines++;
	}
	return content.charCodeAt(content.length - 1) === 10 ? newlines : newlines + 1;
}

function isProductionSourceFile(fileName) {
	if (!SOURCE_EXTENSIONS.has(extname(fileName))) return false;
	if (fileName.endsWith(".d.ts")) return false;
	if (/\.(test|spec)\.[^.]+$/.test(fileName)) return false;
	return true;
}

export function collectProductionSourceFiles(repoRoot = REPO_ROOT, scanRoots = DEFAULT_SCAN_ROOTS) {
	const found = [];

	function walk(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (IGNORED_DIRS.has(entry.name)) continue;
				walk(join(dir, entry.name));
			} else if (entry.isFile() && isProductionSourceFile(entry.name)) {
				const full = join(dir, entry.name);
				const rel = relative(repoRoot, full).replaceAll("\\", "/");
				const content = readFileSync(full, "utf8");
				found.push({ path: rel, lines: countLines(content) });
			}
		}
	}

	for (const rootRel of scanRoots) {
		const rootAbs = join(repoRoot, rootRel);
		if (existsSync(rootAbs)) walk(rootAbs);
	}

	found.sort((a, b) => a.path.localeCompare(b.path));
	return found;
}

export function evaluateFileSizeBudget(files, budget) {
	const maxLines = budget.maxLines;
	const reminderDelta = budget.ratchetReminderDelta ?? 20;
	const overrides = budget.overrides ?? {};
	const currentByPath = new Map(files.map((f) => [f.path, f.lines]));

	const violations = [];
	const retiredOverrides = [];
	const shrinkableOverrides = [];
	const staleOverrides = [];

	for (const file of files) {
		const overrideLimit = overrides[file.path];
		if (overrideLimit !== undefined) {
			if (file.lines > overrideLimit) {
				violations.push({
					path: file.path,
					lines: file.lines,
					limit: overrideLimit,
					kind: "override_grew",
				});
			} else if (file.lines <= maxLines) {
				retiredOverrides.push({ path: file.path, lines: file.lines, oldLimit: overrideLimit });
			} else if (overrideLimit - file.lines >= reminderDelta) {
				shrinkableOverrides.push({ path: file.path, lines: file.lines, oldLimit: overrideLimit });
			}
		} else if (file.lines > maxLines) {
			violations.push({
				path: file.path,
				lines: file.lines,
				limit: maxLines,
				kind: "exceeds_max",
			});
		}
	}

	for (const overridePath of Object.keys(overrides)) {
		if (!currentByPath.has(overridePath)) {
			staleOverrides.push(overridePath);
		}
	}

	const ok = violations.length === 0;
	const shouldRatchet = ok && (
		retiredOverrides.length > 0
		|| shrinkableOverrides.length > 0
		|| staleOverrides.length > 0
	);

	return {
		ok,
		maxLines,
		checkedCount: files.length,
		overrideCount: Object.keys(overrides).length,
		violations,
		retiredOverrides,
		shrinkableOverrides,
		staleOverrides,
		shouldRatchet,
	};
}

export function ratchetFileSizeBudget(files, budget) {
	const evaluation = evaluateFileSizeBudget(files, budget);
	if (!evaluation.ok) {
		const summary = evaluation.violations
			.map((v) => `${v.path} (${v.lines} > ${v.limit})`)
			.join(", ");
		throw new Error(`Cannot ratchet file-size budget while violations exist: ${summary}`);
	}

	const overrides = budget.overrides ?? {};
	const nextOverrides = {};
	for (const file of files) {
		const existing = overrides[file.path];
		if (existing === undefined) continue;
		if (file.lines <= budget.maxLines) continue;
		nextOverrides[file.path] = Math.min(existing, file.lines);
	}

	return {
		...budget,
		overrides: nextOverrides,
	};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const update = process.argv.includes("--update");
	const budget = JSON.parse(readFileSync(DEFAULT_BUDGET_PATH, "utf8"));
	const files = collectProductionSourceFiles(REPO_ROOT, budget.scanRoots ?? DEFAULT_SCAN_ROOTS);

	if (update) {
		const next = ratchetFileSizeBudget(files, budget);
		writeFileSync(DEFAULT_BUDGET_PATH, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
		console.log(
			`File-size budget ratcheted: ${Object.keys(budget.overrides ?? {}).length} -> ${Object.keys(next.overrides).length} grandfathered overrides (maxLines=${next.maxLines}).`,
		);
		process.exit(0);
	}

	const result = evaluateFileSizeBudget(files, budget);
	if (!result.ok) {
		console.error(`File-size budget check FAILED (default cap: ${result.maxLines} lines):`);
		for (const v of result.violations) {
			if (v.kind === "override_grew") {
				console.error(`  - ${v.path}: ${v.lines} lines (grandfathered ceiling is ${v.limit}; split logic instead of growing)`);
			} else {
				console.error(`  - ${v.path}: ${v.lines} lines (exceeds ${v.limit}-line cap; split into focused modules)`);
			}
		}
		process.exit(1);
	}

	console.log(
		`File-size budget OK: ${result.checkedCount} production source files checked (cap ${result.maxLines} lines, ${result.overrideCount} grandfathered overrides).`,
	);
	if (result.shouldRatchet) {
		console.log(
			"Tip: legacy oversized files shrank or were removed — run `node scripts/check-file-size.mjs --update` to tighten scripts/file-size-budget.json.",
		);
	}
}
