import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	checkLocaleParity,
	checkStaticKeyCoverage,
	checkTranslationsDir,
	extractStaticTranslationKeys,
} from "./check-translations.mjs";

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

test("extractStaticTranslationKeys parses static calls while ignoring comments, dynamic templates, and unrelated methods", () => {
	const src = `
		// t("commented.line")
		/* i18n.t("commented.block") */
		const a = t("sidebar.untitled");
		const b = i18n.t('skills.fileCount', { count: 3 });
		const c = t(\`common.collapse\`);
		const d = t(\`categories.\${cat}\`);
		const e = foo.split("not.a.key");
		const f = emit("also.not.key");
		const g = <Trans i18nKey="workspace.discardUnsavedChanges" />;
		const url = "https://example.com//not-a-comment";
		const h = t("chat.reconnect");
	`;
	assert.deepEqual(extractStaticTranslationKeys(src), [
		"chat.reconnect",
		"common.collapse",
		"sidebar.untitled",
		"skills.fileCount",
		"workspace.discardUnsavedChanges",
	]);
});

test("checkStaticKeyCoverage catches keys missing in both catalogs and validates plural variants", () => {
	const zh = {
		common: { ok: "确定" },
		skills: { fileCount: "{{count}} 个文件" },
		broken: { item: "{{count}} 项" },
	};
	const en = {
		common: { ok: "OK" },
		skills: { fileCount_one: "{{count}} file", fileCount_other: "{{count}} files" },
		broken: { item_one: "{{count}} item" },
	};
	const res = checkStaticKeyCoverage(zh, en, {
		"common.ok": ["a.tsx"],
		"skills.fileCount": ["b.tsx"],
		"broken.item": ["c.tsx"],
		"sidebar.untitled": ["HomeShortcuts.tsx"],
	});
	assert.equal(res.ok, false);
	assert.deepEqual(res.missingInBoth, [{ key: "sidebar.untitled", files: ["HomeShortcuts.tsx"] }]);
	assert.deepEqual(res.missingInZh, []);
	assert.deepEqual(res.missingInEn, [{ key: "broken.item", files: ["c.tsx"] }]);
});

test("checkTranslationsDir detects static callsites missing in both catalogs via temp fixture", () => {
	const root = mkdtempSync(join(tmpdir(), "inno-i18n-check-"));
	try {
		const localesDir = join(root, "locales");
		const srcDir = join(root, "src");
		mkdirSync(localesDir, { recursive: true });
		mkdirSync(srcDir, { recursive: true });
		writeFileSync(join(localesDir, "zh-CN.json"), JSON.stringify({ common: { ok: "确定" } }));
		writeFileSync(join(localesDir, "en.json"), JSON.stringify({ common: { ok: "OK" } }));
		writeFileSync(join(srcDir, "Demo.tsx"), 'export const x = t("common.ok") + t("sidebar.untitled");\n');
		writeFileSync(join(srcDir, "Demo.test.tsx"), 'export const y = t("test.onlyKey");\n');

		const res = checkTranslationsDir(localesDir, { sourceDirs: [srcDir], rootDir: root });
		assert.equal(res.ok, false);
		assert.deepEqual(res.staticKeys.missingInBoth, [{ key: "sidebar.untitled", files: ["src/Demo.tsx"] }]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("current repository locale catalogs are in sync and cover all static translation callsites", () => {
	const result = checkTranslationsDir();
	assert.equal(result.ok, true, JSON.stringify(result, null, 2));
	assert.ok(result.staticKeys.checkedKeyCount > 2000);
});
