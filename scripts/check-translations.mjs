#!/usr/bin/env node
// Verify key parity across i18n locale catalogs (zh-CN and en) and verify that
// every statically referenced translation key in source code exists in both
// catalogs (including i18next v4 plural variants).
// Handles i18next v4 plural suffixes (_zero/_one/_two/_few/_many/_other) by
// comparing normalized base keys while still validating that pluralized English
// keys include an `_other` fallback.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PLURAL_SUFFIX_RE = /_(?:zero|one|two|few|many|other)$/;
const DEFAULT_LOCALES_DIR = resolve(REPO_ROOT, "apps/inno-agent/web/src/i18n/locales");
const DEFAULT_SOURCE_DIRS = [
	resolve(REPO_ROOT, "apps/inno-agent/web/src"),
	resolve(REPO_ROOT, "apps/showcase/src"),
	resolve(REPO_ROOT, "electron"),
];
const SOURCE_FILE_RE = /\.(?:ts|tsx|js|cjs|mjs)$/;
const TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx|js|cjs|mjs)$/;
const SKIP_DIR_NAMES = new Set(["node_modules", "dist", "__tests__"]);

const STATIC_TRANSLATION_RE =
	/(?<![.\w$])(?:(?:i18n|i18next)\.)?t\(\s*(?:"([a-zA-Z][a-zA-Z0-9_.-]*)"|'([a-zA-Z][a-zA-Z0-9_.-]*)'|`([a-zA-Z][a-zA-Z0-9_.-]*)`)|i18nKey\s*=\s*(?:"([a-zA-Z][a-zA-Z0-9_.-]*)"|'([a-zA-Z][a-zA-Z0-9_.-]*)')/g;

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

/**
 * Strip `//` and `/* ... *\/` comments while keeping string and template
 * literals intact so commented-out `t("...")` calls do not cause false alerts.
 */
function stripCommentsPreservingStrings(source) {
	let out = "";
	let i = 0;
	const len = source.length;
	while (i < len) {
		const ch = source[i];
		const next = source[i + 1];
		if (ch === '"' || ch === "'" || ch === "`") {
			const quote = ch;
			out += ch;
			i += 1;
			while (i < len) {
				const c = source[i];
				out += c;
				if (c === "\\" && i + 1 < len) {
					out += source[i + 1];
					i += 2;
					continue;
				}
				i += 1;
				if (c === quote) break;
			}
			continue;
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < len && source[i] !== "\n") i += 1;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < len && !(source[i] === "*" && source[i + 1] === "/")) {
				if (source[i] === "\n") out += "\n";
				i += 1;
			}
			i += 2;
			continue;
		}
		out += ch;
		i += 1;
	}
	return out;
}

/** Extract distinct static dotted translation keys referenced in a JS/TS file. */
export function extractStaticTranslationKeys(source) {
	const cleaned = stripCommentsPreservingStrings(source);
	const keys = new Set();
	STATIC_TRANSLATION_RE.lastIndex = 0;
	let match;
	while ((match = STATIC_TRANSLATION_RE.exec(cleaned)) !== null) {
		const key = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5];
		if (!key || !key.includes(".")) continue;
		keys.add(key);
	}
	return [...keys].sort();
}

/** Collect static translation key -> source file paths across one or more roots. */
export function collectStaticTranslationKeys(sourceDirs = DEFAULT_SOURCE_DIRS, rootDir = REPO_ROOT) {
	const locations = new Map();
	const walk = (dir) => {
		if (!existsSync(dir)) return;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (SKIP_DIR_NAMES.has(entry.name)) continue;
				walk(resolve(dir, entry.name));
				continue;
			}
			if (!SOURCE_FILE_RE.test(entry.name) || TEST_FILE_RE.test(entry.name)) continue;
			const filePath = resolve(dir, entry.name);
			const relPath = relative(rootDir, filePath).replaceAll("\\", "/");
			const source = readFileSync(filePath, "utf8");
			for (const key of extractStaticTranslationKeys(source)) {
				let files = locations.get(key);
				if (!files) {
					files = [];
					locations.set(key, files);
				}
				files.push(relPath);
			}
		}
	};
	for (const dir of sourceDirs) walk(dir);
	for (const files of locations.values()) files.sort();
	return locations;
}

function hasKeyOrPlural(rawSet, baseSet, key, requireEnOther) {
	if (rawSet.has(key)) return true;
	const base = normalizeBaseKey(key);
	if (requireEnOther) {
		return rawSet.has(base) || rawSet.has(`${base}_other`);
	}
	return baseSet.has(base);
}

export function checkStaticKeyCoverage(zhCatalog, enCatalog, keyLocations) {
	const zhRaw = new Set(flattenKeys(zhCatalog));
	const enRaw = new Set(flattenKeys(enCatalog));
	const zhBase = new Set([...zhRaw].map(normalizeBaseKey));
	const enBase = new Set([...enRaw].map(normalizeBaseKey));

	const missingInBoth = [];
	const missingInZh = [];
	const missingInEn = [];

	const entries = keyLocations instanceof Map
		? [...keyLocations.entries()].sort(([a], [b]) => a.localeCompare(b))
		: Object.entries(keyLocations).sort(([a], [b]) => a.localeCompare(b));

	for (const [key, files] of entries) {
		const inZh = hasKeyOrPlural(zhRaw, zhBase, key, false);
		const inEn = hasKeyOrPlural(enRaw, enBase, key, true);
		if (!inZh && !inEn) {
			missingInBoth.push({ key, files: [...files] });
		} else if (!inZh) {
			missingInZh.push({ key, files: [...files] });
		} else if (!inEn) {
			missingInEn.push({ key, files: [...files] });
		}
	}

	return {
		checkedKeyCount: entries.length,
		missingInBoth,
		missingInZh,
		missingInEn,
		ok: missingInBoth.length === 0 && missingInZh.length === 0 && missingInEn.length === 0,
	};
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

export function checkTranslationsDir(localesDir = DEFAULT_LOCALES_DIR, options = {}) {
	const resolvedLocalesDir = resolve(localesDir);
	const zh = JSON.parse(readFileSync(resolve(resolvedLocalesDir, "zh-CN.json"), "utf8"));
	const en = JSON.parse(readFileSync(resolve(resolvedLocalesDir, "en.json"), "utf8"));
	const parity = checkLocaleParity(zh, en);
	const sourceDirs = options.sourceDirs !== undefined
		? options.sourceDirs
		: (resolvedLocalesDir === DEFAULT_LOCALES_DIR ? DEFAULT_SOURCE_DIRS : null);
	if (!sourceDirs) {
		return parity;
	}
	const keyLocations = collectStaticTranslationKeys(sourceDirs, options.rootDir ?? REPO_ROOT);
	const staticKeys = checkStaticKeyCoverage(zh, en, keyLocations);
	return {
		...parity,
		staticKeys,
		ok: parity.ok && staticKeys.ok,
	};
}

function formatStaticMissing(items) {
	return items.map((item) => `  ${item.key} (${item.files.join(", ")})`).join("\n");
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
		if (result.staticKeys?.missingInBoth.length > 0) {
			console.error(
				`Static keys missing in BOTH zh-CN.json and en.json (${result.staticKeys.missingInBoth.length}):\n${formatStaticMissing(result.staticKeys.missingInBoth)}`,
			);
		}
		if (result.staticKeys?.missingInZh.length > 0) {
			console.error(
				`Static keys missing in zh-CN.json (${result.staticKeys.missingInZh.length}):\n${formatStaticMissing(result.staticKeys.missingInZh)}`,
			);
		}
		if (result.staticKeys?.missingInEn.length > 0) {
			console.error(
				`Static keys missing in en.json (${result.staticKeys.missingInEn.length}):\n${formatStaticMissing(result.staticKeys.missingInEn)}`,
			);
		}
		process.exit(1);
	}
	const staticSummary = result.staticKeys ? `, ${result.staticKeys.checkedKeyCount} static keys` : "";
	console.log(`Translations OK (zh-CN: ${result.zhCount} keys, en: ${result.enCount} keys${staticSummary}).`);
}
