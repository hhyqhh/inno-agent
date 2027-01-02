#!/usr/bin/env node
// Lightweight documentation hygiene gate for maintained Markdown files.
// Checks:
//   1. Relative Markdown links resolve to existing files or directories.
//   2. No source line-number anchors (#L123 / #L10-L20) or hardcoded file:// URLs.
//   3. Standing instruction files stay within scripts/docs-budget.json byte caps.
//
// Usage:
//   node scripts/check-docs.mjs            # verify links, refs, and byte budgets
//   node scripts/check-docs.mjs --update   # tighten shrinkable byte ceilings downward
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_BUDGET_PATH = join(REPO_ROOT, "scripts", "docs-budget.json");

const IGNORED_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"dist-electron",
	"runtime",
	"workspace",
	"pptist",
]);

const SKIP_CONTENT_PREFIXES = [
	"docs/archive/",
	"scripts/content-hub-server/content-example/",
];

const LINK_RE = /!?\[[^\]]*\]\(([^)]+)\)/g;
const LINE_HASH_RE = /^L\d+(-L?\d+)?$/i;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;

function shouldSkipContent(relPath) {
	return SKIP_CONTENT_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function stripInlineCode(line) {
	let result = "";
	let i = 0;
	while (i < line.length) {
		if (line[i] !== "`") {
			result += line[i++];
			continue;
		}
		let ticks = 0;
		while (i + ticks < line.length && line[i + ticks] === "`") ticks++;
		const closing = line.indexOf("`".repeat(ticks), i + ticks);
		if (closing === -1) {
			result += line.slice(i, i + ticks);
			i += ticks;
			continue;
		}
		i = closing + ticks;
	}
	return result;
}

function extractLinkTarget(rawInsideParens) {
	const trimmed = rawInsideParens.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("<")) {
		const endAngle = trimmed.indexOf(">");
		return endAngle === -1 ? trimmed.slice(1) : trimmed.slice(1, endAngle);
	}
	return trimmed.split(/\s+/)[0];
}

export function collectMarkdownFiles(repoRoot = REPO_ROOT) {
	const found = [];

	function walk(dir) {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (IGNORED_DIRS.has(entry.name)) continue;
				walk(join(dir, entry.name));
			} else if (entry.isFile() && entry.name.endsWith(".md")) {
				const full = join(dir, entry.name);
				const rel = relative(repoRoot, full).replaceAll("\\", "/");
				found.push({ path: rel, fullPath: full });
			}
		}
	}

	walk(repoRoot);
	found.sort((a, b) => a.path.localeCompare(b.path));
	return found;
}

export function scanMarkdownLinks(content, fileRelPath, repoRoot = REPO_ROOT) {
	const issues = [];
	const lines = content.split(/\r?\n/);
	const fileAbsPath = join(repoRoot, fileRelPath);
	const fileDir = dirname(fileAbsPath);
	let activeFenceChar = "";
	let activeFenceLen = 0;

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const fenceMatch = line.match(FENCE_RE);
		if (fenceMatch) {
			const marker = fenceMatch[1];
			if (!activeFenceChar) {
				activeFenceChar = marker[0];
				activeFenceLen = marker.length;
			} else if (
				marker[0] === activeFenceChar
				&& marker.length >= activeFenceLen
				&& line.slice(fenceMatch[0].length).trim() === ""
			) {
				activeFenceChar = "";
				activeFenceLen = 0;
			}
			continue;
		}
		if (activeFenceChar) continue;

		const scrubbed = stripInlineCode(line);
		for (const match of scrubbed.matchAll(LINK_RE)) {
			const target = extractLinkTarget(match[1]);
			if (!target || /^(https?:|mailto:|data:|#)/i.test(target)) continue;

			if (/^file:\/\//i.test(target)) {
				issues.push({ path: fileRelPath, line: index + 1, target, kind: "file_url" });
				continue;
			}

			const hashIdx = target.indexOf("#");
			const filePart = hashIdx === -1 ? target : target.slice(0, hashIdx);
			const fragment = hashIdx === -1 ? "" : target.slice(hashIdx + 1);

			if (fragment && LINE_HASH_RE.test(fragment)) {
				issues.push({ path: fileRelPath, line: index + 1, target, kind: "line_ref" });
			}

			if (!filePart) continue;
			let decoded;
			try {
				decoded = decodeURIComponent(filePart);
			} catch {
				issues.push({ path: fileRelPath, line: index + 1, target, kind: "invalid_uri" });
				continue;
			}

			const resolved = resolve(fileDir, decoded);
			const relFromRoot = relative(resolve(repoRoot), resolved);
			if (relFromRoot === ".." || relFromRoot.startsWith(`..${sep}`) || isAbsolute(relFromRoot)) {
				issues.push({ path: fileRelPath, line: index + 1, target, kind: "escapes_repo" });
				continue;
			}
			if (!existsSync(resolved)) {
				issues.push({ path: fileRelPath, line: index + 1, target, kind: "broken_link" });
			}
		}
	}

	return issues;
}

export function evaluateDocs(repoRoot = REPO_ROOT, budget = { budgets: {} }) {
	const files = collectMarkdownFiles(repoRoot);
	const linkIssues = [];
	const budgetViolations = [];
	const shrinkableBudgets = [];
	const budgets = budget.budgets ?? {};
	const reminderDelta = budget.ratchetReminderDelta ?? 500;
	const headroomRatio = budget.headroomRatio ?? 0.1;

	for (const file of files) {
		if (shouldSkipContent(file.path)) continue;
		const content = readFileSync(file.fullPath, "utf8");
		linkIssues.push(...scanMarkdownLinks(content, file.path, repoRoot));
	}

	for (const [relPath, limitBytes] of Object.entries(budgets)) {
		const absPath = join(repoRoot, relPath);
		if (!existsSync(absPath)) {
			budgetViolations.push({ path: relPath, kind: "budget_missing", limit: limitBytes, bytes: 0 });
			continue;
		}
		const bytes = readFileSync(absPath).length;
		if (bytes > limitBytes) {
			budgetViolations.push({ path: relPath, kind: "budget_exceeded", limit: limitBytes, bytes });
			continue;
		}
		const suggested = Math.ceil((bytes * (1 + headroomRatio)) / 100) * 100;
		if (limitBytes - bytes >= reminderDelta && suggested < limitBytes) {
			shrinkableBudgets.push({ path: relPath, bytes, limit: limitBytes, suggested });
		}
	}

	const ok = linkIssues.length === 0 && budgetViolations.length === 0;
	return { ok, scannedFiles: files.length, linkIssues, budgetViolations, shrinkableBudgets };
}

export function formatDocsReport(result) {
	const lines = [];
	if (result.linkIssues.length > 0) {
		lines.push(`Markdown link/reference violations (${result.linkIssues.length}):`);
		for (const issue of result.linkIssues) {
			lines.push(`  - [${issue.kind}] ${issue.path}:${issue.line} -> ${issue.target}`);
		}
	}
	if (result.budgetViolations.length > 0) {
		lines.push(`Standing-doc budget violations (${result.budgetViolations.length}):`);
		for (const item of result.budgetViolations) {
			if (item.kind === "budget_missing") {
				lines.push(`  - [budget_missing] ${item.path} (budgeted at ${item.limit} B)`);
			} else {
				lines.push(`  - [budget_exceeded] ${item.path}: ${item.bytes} B > limit ${item.limit} B`);
			}
		}
	}
	if (result.shrinkableBudgets.length > 0) {
		lines.push("Shrinkable standing-doc budgets (run `node scripts/check-docs.mjs --update` to ratchet down):");
		for (const item of result.shrinkableBudgets) {
			lines.push(`  - ${item.path}: ${item.bytes} B (limit ${item.limit} B -> suggested ${item.suggested} B)`);
		}
	}
	if (result.ok) {
		lines.push(`Docs check passed (${result.scannedFiles} Markdown files scanned).`);
	}
	return lines.join("\n");
}

function runMain(argv) {
	const shouldUpdate = argv.includes("--update");
	const budget = JSON.parse(readFileSync(DEFAULT_BUDGET_PATH, "utf8"));
	const result = evaluateDocs(REPO_ROOT, budget);

	if (shouldUpdate && result.ok && result.shrinkableBudgets.length > 0) {
		const nextBudgets = { ...budget.budgets };
		for (const item of result.shrinkableBudgets) {
			nextBudgets[item.path] = item.suggested;
		}
		const updated = { ...budget, budgets: nextBudgets };
		writeFileSync(DEFAULT_BUDGET_PATH, `${JSON.stringify(updated, null, "\t")}\n`, "utf8");
		console.log(`Updated ${DEFAULT_BUDGET_PATH} (${result.shrinkableBudgets.length} budget(s) tightened).`);
		return;
	}

	const output = formatDocsReport(result);
	if (result.ok) {
		console.log(output);
	} else {
		console.error(output);
		process.exit(1);
	}
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	runMain(process.argv.slice(2));
}
