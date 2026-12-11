import type { VendorIcon } from "./vendor-icons.js";

/**
 * A provider brand mark. Marks that change with the theme (OpenAI, Grok, Kimi,
 * MiMo, Z.ai) ship a dark-theme twin; the stylesheet shows the one matching
 * the active theme. Colored marks are the same in both.
 */
export function BrandIcon({ icon, size, className = "" }: { icon: VendorIcon; size: number; className?: string }) {
	const base = `inno-vendor-icon shrink-0 rounded object-contain${className ? ` ${className}` : ""}`;
	const style = { width: size, height: size };
	// Only a mark with a dark twin needs the light class; a colored mark is simply always shown.
	const lightClass = icon.darkSrc ? " inno-vendor-icon-light" : "";
	return (
		<>
			<img src={icon.src} className={`${base}${lightClass}`} style={style} alt="" aria-hidden="true" />
			{icon.darkSrc ? <img src={icon.darkSrc} className={`${base} inno-vendor-icon-dark`} style={style} alt="" aria-hidden="true" /> : null}
		</>
	);
}
