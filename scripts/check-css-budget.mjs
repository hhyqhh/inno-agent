#!/usr/bin/env node
// Ratcheting budget gate for hand-written Web CSS (`app.css` + `styles/*.css`).
// Prevents further growth of legacy stylesheets while encouraging Tailwind v4 +
// `themes.css` semantic tokens for new UI work.
//
// Usage:
//   node scripts/check-css-budget.mjs            # verify against scripts/css-budget.json
//   node scripts/check-css-budget.mjs --update   # tighten baseline downward only
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_WEB_SRC = join(REPO_ROOT, "apps", "inno-agent", "web", "src");
const DEFAULT_BUDGET_PATH = join(REPO_ROOT, "scripts", "css-budget.json");

function countLines(content) {
	if (content.length === 0) return 0;
	let count = 0;
	for (let i = 0; i < content.length; i++) {
		if (content.charCodeAt(i) === 10) count++;
	}
	return count;
}

export function collectWebCssFiles(webSrcDir) {
	const found = [];
	function walk(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full);
			} else if (entry.isFile() && entry.name.endsWith(".css")) {
				const rel = relative(webSrcDir, full).replaceAll("\\", "/");
				// themes.css is the sole global token bridge, excluded from legacy style budget.
				if (rel === "themes.css") continue;
				const content = readFileSync(full, "utf8");
				found.push({ path: rel, lines: countLines(content) });
			}
		}
	}
	walk(webSrcDir);
	found.sort((a, b) => a.path.localeCompare(b.path));
	return found;
}

export function evaluateCssBudget(files, budget) {
	const allowed = new Set(budget.allowedFiles);
	const currentPaths = new Set(files.map((f) => f.path));
	const totalLines = files.reduce((sum, f) => sum + f.lines, 0);
	const unexpectedFiles = files.map((f) => f.path).filter((p) => !allowed.has(p));
	const removedFiles = budget.allowedFiles.filter((p) => !currentPaths.has(p));
	const overBudgetBy = Math.max(0, totalLines - budget.maxTotalLines);
	const headroom = Math.max(0, budget.maxTotalLines - totalLines);
	const reminderDelta = budget.ratchetReminderDelta ?? 200;
	const shouldRatchet = overBudgetBy === 0 && unexpectedFiles.length === 0 && (headroom >= reminderDelta || removedFiles.length > 0);

	return {
		ok: overBudgetBy === 0 && unexpectedFiles.length === 0,
		totalLines,
		maxTotalLines: budget.maxTotalLines,
		overBudgetBy,
		headroom,
		unexpectedFiles,
		removedFiles,
		shouldRatchet,
	};
}

export function ratchetBudget(files, budget) {
	const evaluation = evaluateCssBudget(files, budget);
	if (!evaluation.ok) {
		throw new Error(
			`Cannot ratchet CSS budget while over budget (over by ${evaluation.overBudgetBy} lines, unexpected files: ${evaluation.unexpectedFiles.join(", ") || "none"}).`,
		);
	}
	return {
		...budget,
		maxTotalLines: Math.min(budget.maxTotalLines, evaluation.totalLines),
		allowedFiles: files.map((f) => f.path),
	};
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const update = process.argv.includes("--update");
	const budget = JSON.parse(readFileSync(DEFAULT_BUDGET_PATH, "utf8"));
	const files = collectWebCssFiles(DEFAULT_WEB_SRC);

	if (update) {
		const next = ratchetBudget(files, budget);
		writeFileSync(DEFAULT_BUDGET_PATH, `${JSON.stringify(next, null, "\t")}\n`, "utf8");
		console.log(
			`CSS budget ratcheted: ${budget.maxTotalLines} -> ${next.maxTotalLines} lines (${next.allowedFiles.length} files).`,
		);
		process.exit(0);
	}

	const result = evaluateCssBudget(files, budget);
	if (!result.ok) {
		if (result.unexpectedFiles.length > 0) {
			console.error(
				`New legacy CSS files are forbidden (use Tailwind v4 + themes.css tokens instead):\n  ${result.unexpectedFiles.join("\n  ")}`,
			);
		}
		if (result.overBudgetBy > 0) {
			console.error(
				`Web CSS budget exceeded: ${result.totalLines} lines > max ${result.maxTotalLines} (+${result.overBudgetBy} lines).`,
			);
		}
		process.exit(1);
	}

	console.log(`CSS budget OK (${result.totalLines}/${result.maxTotalLines} lines across ${files.length} files).`);
	if (result.shouldRatchet) {
		console.log(
			`Tip: CSS shrunk by ${result.headroom} lines (${result.removedFiles.length} removed files). Run \`npm run check:css-budget -- --update\` to tighten the baseline.`,
		);
	}
}
