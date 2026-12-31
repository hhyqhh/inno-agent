import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateDocs, scanMarkdownLinks } from "./check-docs.mjs";

function withTempRepo(fn) {
	const dir = mkdtempSync(join(tmpdir(), "inno-check-docs-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("scanMarkdownLinks flags broken links, #L line anchors, and file:// URLs while skipping code", () => {
	withTempRepo((root) => {
		writeFileSync(join(root, "real.md"), "# Real\n", "utf8");
		const doc = [
			"Valid: [real](./real.md#section) and [web](https://example.com) and [local](#heading).",
			"Inline code ignored: `[ghost](./missing.md)` and `[line](./real.md#L10)`.",
			"```md",
			"[fenced](./also-missing.md)",
			"[fenced-line](./real.md#L1-L5)",
			"```",
			"Broken: [missing](./missing.md).",
			"Line ref: [line](./real.md#L12-L20).",
			"Absolute file URL: [abs](file:///tmp/secret.md).",
			"Repo escape: [escape](../../../../etc/passwd).",
		].join("\n");

		const issues = scanMarkdownLinks(doc, "guide.md", root);
		assert.deepEqual(issues, [
			{ path: "guide.md", line: 7, target: "./missing.md", kind: "broken_link" },
			{ path: "guide.md", line: 8, target: "./real.md#L12-L20", kind: "line_ref" },
			{ path: "guide.md", line: 9, target: "file:///tmp/secret.md", kind: "file_url" },
			{ path: "guide.md", line: 10, target: "../../../../etc/passwd", kind: "escapes_repo" },
		]);
	});
});

test("scanMarkdownLinks allows valid tilde-fenced examples and ignores numeric non-L anchors", () => {
	withTempRepo((root) => {
		writeFileSync(join(root, "target.md"), "# Target\n", "utf8");
		const doc = [
			"Heading anchor: [step](./target.md#1-setup).",
			"~~~markdown",
			"[example](./does-not-exist.md#L99)",
			"~~~",
		].join("\n");

		assert.deepEqual(scanMarkdownLinks(doc, "README.md", root), []);
	});
});

test("evaluateDocs enforces standing-doc byte budgets and skips docs/archive links", () => {
	withTempRepo((root) => {
		mkdirSync(join(root, "docs", "archive"), { recursive: true });
		writeFileSync(join(root, "AGENTS.md"), "a".repeat(1200), "utf8");
		writeFileSync(join(root, "docs", "archive", "old.md"), "[old](./gone.md#L3)\n", "utf8");

		const over = evaluateDocs(root, { budgets: { "AGENTS.md": 1000, "MISSING.md": 500 } });
		assert.equal(over.ok, false);
		assert.deepEqual(over.linkIssues, []);
		assert.deepEqual(over.budgetViolations, [
			{ path: "AGENTS.md", kind: "budget_exceeded", limit: 1000, bytes: 1200 },
			{ path: "MISSING.md", kind: "budget_missing", limit: 500, bytes: 0 },
		]);

		const shrinkable = evaluateDocs(root, {
			ratchetReminderDelta: 500,
			headroomRatio: 0.1,
			budgets: { "AGENTS.md": 2500 },
		});
		assert.equal(shrinkable.ok, true);
		assert.deepEqual(shrinkable.shrinkableBudgets, [
			{ path: "AGENTS.md", bytes: 1200, limit: 2500, suggested: 1400 },
		]);
	});
});
