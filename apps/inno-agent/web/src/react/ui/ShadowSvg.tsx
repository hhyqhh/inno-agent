import { useLayoutEffect, useRef, type CSSProperties } from "react";

const BASE_SHADOW_CSS = ":host{display:block;}";

export interface ShadowSvgProps {
	/** Already-sanitized SVG markup string (output of `sanitizeSvgMarkup`). */
	svg: string;
	/** Scoped CSS applied strictly inside the shadow root (never leaks to the main document). */
	shadowCss?: string;
	className?: string;
	style?: CSSProperties;
}

/**
 * Renders sanitized static SVG markup inside an isolated Shadow DOM so any
 * internal `<style>` rules (e.g. Mermaid diagram or PPTX slide stylesheets)
 * cannot leak into or override host application CSS.
 */
export function ShadowSvg({ svg, shadowCss = "", className, style }: ShadowSvgProps) {
	const hostRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		if (typeof host.attachShadow !== "function") {
			host.innerHTML = svg;
			return;
		}
		const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
		shadow.innerHTML = `<style>${BASE_SHADOW_CSS}${shadowCss}</style>${svg}`;
	}, [svg, shadowCss]);

	return <div ref={hostRef} className={className} style={style} />;
}
