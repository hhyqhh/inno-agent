import assert from "node:assert/strict";
import { test } from "node:test";
import { checkLocaleParity, checkTranslationsDir } from "./check-translations.mjs";

test("checkLocaleParity accepts matching keys and i18next plural forms", () => {
	const result = checkLocaleParity(
		{ common: { ok: "确定" }, files: { fileCount: "{{count}} 个文件" } },
		{ common: { ok: "OK" }, files: { fileCount_one: "{{count}} file", fileCount_other: "{{count}} files" } },
	);
	assert.equal(result.ok, true);
	assert.deepEqual(result.missingInEn, []);
	assert.deepEqual(result.missingInZh, []);
	assert.deepEqual(result.incompleteEnPlurals, []);
});

test("checkLocaleParity reports missing keys in either locale and incomplete English plurals", () => {
	const result = checkLocaleParity(
		{ a: "1", onlyZh: "仅中文" },
		{ a: "1", onlyEn: "only en", items_one: "1 item" },
	);
	assert.equal(result.ok, false);
	assert.deepEqual(result.missingInEn, ["onlyZh"]);
	assert.deepEqual(result.missingInZh, ["items", "onlyEn"]);
	assert.deepEqual(result.incompleteEnPlurals, ["items"]);
});

test("current repository locale catalogs are in sync", () => {
	const result = checkTranslationsDir();
	assert.equal(result.ok, true, JSON.stringify(result, null, 2));
});
