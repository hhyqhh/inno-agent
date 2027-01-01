import {
	buildGenerativeUiLibrary,
	DEFAULT_GENERATIVE_UI_CAPABILITIES,
	type GenerativeUiCapabilities,
} from "./definitions.js";

type GenerativeUiLibrary = ReturnType<typeof buildGenerativeUiLibrary>;

// `<Renderer>` memoises its streaming parser by library identity, so cache one
// instance per capability bitmask (at most 8 combinations).
const LIBRARY_CACHE = new Map<number, GenerativeUiLibrary>();

export function capabilityMask(capabilities: GenerativeUiCapabilities): number {
	return (capabilities.htmlView ? 1 : 0)
		| (capabilities.externalMedia ? 2 : 0)
		| (capabilities.forms ? 4 : 0);
}

export function getGenerativeUiLibrary(capabilities: GenerativeUiCapabilities): GenerativeUiLibrary {
	const mask = capabilityMask(capabilities);
	const cached = LIBRARY_CACHE.get(mask);
	if (cached) return cached;
	const next = buildGenerativeUiLibrary(capabilities);
	LIBRARY_CACHE.set(mask, next);
	return next;
}

/** Default safe library (all optional high-risk capability groups disabled). */
export const generativeUiLibrary = getGenerativeUiLibrary(DEFAULT_GENERATIVE_UI_CAPABILITIES);
