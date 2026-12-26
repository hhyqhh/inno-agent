#!/usr/bin/env node
// Verify key parity across i18n locale catalogs (zh-CN and en).
// Handles i18next v4 plural suffixes (_zero/_one/_two/_few/_many/_other) by
// comparing normalized base keys while still validating that pluralized English
// keys include an `_other` fallback.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/;
const DEFAULT_LOCALES_DIR = resolve(
	fileURLToPath(new URL("../apps/inno-agent/web/src/i18n/locales", import.meta.url)),
);

export function flattenKeys(obj, prefix = "") {
	const keys = [];
	for (const [key, value] of Object.entries(obj)) {
		const fullKey = prefix ? `${prefix}.${key}` : key;
		if (value !== null && typeof value === "object" && !Array.isArray(value)) {
			keys.push(...flattenKeys(value, fullKey));
		} else {
			keys.push(fullKey);
		}
	}
	return keys;
}

function normalizeBaseKey(key) {
	return key.replace(PLURAL_SUFFIX_RE, "");
}

export function checkLocaleParity(zhCatalog, enCatalog) {
	const zhRaw = flattenKeys(zhCatalog);
	const enRaw = flattenKeys(enCatalog);

	const zhBase = new Set(zhRaw.map(normalizeBaseKey));
	const enBase = new Set(enRaw.map(normalizeBaseKey));
	const enRawSet = new Set(enRaw);

	const missingInEn = [...zhBase].filter((k) => !enBase.has(k)).sort();
	const missingInZh = [...enBase].filter((k) => !zhBase.has(k)).sort();

	// Any English key using a plural suffix must also define `_other`.
	const incompleteEnPlurals = [];
	const seenPluralBases = new Set();
	for (const key of enRaw) {
		if (!PLURAL_SUFFIX_RE.test(key)) continue;
		const base = normalizeBaseKey(key);
		if (seenPluralBases.has(base)) continue;
		seenPluralBases.add(base);
		if (!enRawSet.has(`${base}_other`)) {
			incompleteEnPlurals.push(base);
		}
	}
	incompleteEnPlurals.sort();

	return {
		zhCount: zhRaw.length,
		enCount: enRaw.length,
		missingInEn,
		missingInZh,
		incompleteEnPlurals,
		ok: missingInEn.length === 0 && missingInZh.length === 0 && incompleteEnPlurals.length === 0,
	};
}

export function checkTranslationsDir(localesDir = DEFAULT_LOCALES_DIR) {
	const zh = JSON.parse(readFileSync(resolve(localesDir, "zh-CN.json"), "utf8"));
	const en = JSON.parse(readFileSync(resolve(localesDir, "en.json"), "utf8"));
	return checkLocaleParity(zh, en);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const result = checkTranslationsDir();
	if (!result.ok) {
		if (result.missingInEn.length > 0) {
			console.error(`Missing in en.json (${result.missingInEn.length}):\n  ${result.missingInEn.join("\n  ")}`);
		}
		if (result.missingInZh.length > 0) {
			console.error(`Missing in zh-CN.json (${result.missingInZh.length}):\n  ${result.missingInZh.join("\n  ")}`);
		}
		if (result.incompleteEnPlurals.length > 0) {
			console.error(
				`English plural keys missing _other (${result.incompleteEnPlurals.length}):\n  ${result.incompleteEnPlurals.join("\n  ")}`,
			);
		}
		process.exit(1);
	}
	console.log(`Translations OK (zh-CN: ${result.zhCount} keys, en: ${result.enCount} keys).`);
}
