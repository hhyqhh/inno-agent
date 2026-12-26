import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { collectWebCssFiles, evaluateCssBudget, ratchetBudget } from "./check-css-budget.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

test("evaluateCssBudget fails when total lines exceed baseline or unlisted CSS file is added", () => {
	const budget = { maxTotalLines: 100, ratchetReminderDelta: 20, allowedFiles: ["app.css", "styles/a.css"] };
	const over = evaluateCssBudget([{ path: "app.css", lines: 20 }, { path: "styles/a.css", lines: 90 }], budget);
	assert.equal(over.ok, false);
	assert.equal(over.overBudgetBy, 10);

	const extra = evaluateCssBudget(
		[{ path: "app.css", lines: 10 }, { path: "styles/a.css", lines: 10 }, { path: "styles/new.css", lines: 5 }],
		budget,
	);
	assert.equal(extra.ok, false);
	assert.deepEqual(extra.unexpectedFiles, ["styles/new.css"]);
});

test("ratchetBudget only lowers baseline and rejects increases", () => {
	const budget = { maxTotalLines: 100, ratchetReminderDelta: 20, allowedFiles: ["app.css", "styles/a.css"] };
	const tightened = ratchetBudget([{ path: "app.css", lines: 30 }], budget);
	assert.equal(tightened.maxTotalLines, 30);
	assert.deepEqual(tightened.allowedFiles, ["app.css"]);

	assert.throws(
		() => ratchetBudget([{ path: "app.css", lines: 120 }], budget),
		/Cannot ratchet CSS budget/,
	);
});

test("current repository CSS stays within scripts/css-budget.json", () => {
	const budget = JSON.parse(readFileSync(resolve(REPO_ROOT, "scripts/css-budget.json"), "utf8"));
	const files = collectWebCssFiles(resolve(REPO_ROOT, "apps/inno-agent/web/src"));
	const result = evaluateCssBudget(files, budget);
	assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});
