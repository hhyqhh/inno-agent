import { fontResolver, officeFontSubstitutions, type FontSource } from "@silurus/ooxml/docx";
import { apiRawFetch } from "../../api/client.js";
import type { LocalFontFace } from "./word-editor-fonts.js";

const normalizeFontName = (name: string) => name.trim().toLowerCase();

let cachedCatalog: Promise<readonly LocalFontFace[]> | null = null;

function getLocalFontCatalog(): Promise<readonly LocalFontFace[]> {
	if (!cachedCatalog) {
		cachedCatalog = apiRawFetch("/api/settings/fonts")
			.then(async (res) => {
				if (!res.ok) return [] as LocalFontFace[];
				const data = await res.json() as { faces?: LocalFontFace[] };
				return Array.isArray(data.faces) ? data.faces : [];
			})
			.catch(() => {
				cachedCatalog = null;
				return [] as LocalFontFace[];
			});
	}
	return cachedCatalog;
}

/**
 * Bridge the host's installed system fonts (/api/settings/fonts) into @silurus/ooxml
 * so Chinese fonts (宋体, 仿宋_GB2312, 华文细黑, etc.) and Times New Roman use
 * authentic local glyphs and metrics instead of generic browser fallbacks.
 */
export function createOoxmlFontSources(): readonly FontSource[] {
	const resolver = fontResolver(
		async (demand) => {
			const catalog = await getLocalFontCatalog();
			if (catalog.length === 0) return [];
			const requested = new Set([...demand.authoredFamilies, ...demand.fallbackFamilies]);
			const declarations: Array<{ family: string; url: string; weight: number; style: string }> = [];
			for (const family of requested) {
				const target = normalizeFontName(family);
				if (!target) continue;
				// Browser FontFace cannot pick non-zero TTC faceIndex; prefer faceIndex 0.
				const candidates = catalog.filter(
					(face) =>
						face.faceIndex === 0
						&& [face.family, ...face.aliases].some((alias) => normalizeFontName(alias) === target),
				);
				if (candidates.length === 0) continue;
				const seen = new Set<string>();
				for (const weight of [400, 700]) {
					for (const style of ["normal", "italic"] as const) {
						const best = [...candidates].sort(
							(a, b) =>
								(Number(a.style !== style) * 1000 + Math.abs(a.weight - weight))
								- (Number(b.style !== style) * 1000 + Math.abs(b.weight - weight)),
						)[0];
						if (!best) continue;
						const key = `${best.weight}:${best.style}`;
						if (seen.has(key)) continue;
						seen.add(key);
						declarations.push({
							family,
							url: `/api/settings/fonts/${encodeURIComponent(best.id)}`,
							weight: best.weight,
							style: best.style,
						});
					}
				}
			}
			return declarations;
		},
		{ substitutions: officeFontSubstitutions },
	);
	return [resolver];
}
