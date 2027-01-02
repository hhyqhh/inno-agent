import { useEffect, useState } from "react";
import type { VendorIcon } from "./vendor-icons.js";

/**
 * A provider brand mark. Marks that change with the theme (OpenAI, Grok, Kimi,
 * MiMo, Z.ai) ship a dark-theme twin; the stylesheet shows the one matching
 * the active theme. Colored marks are the same in both.
 */
export function BrandIcon({ icon, size, className = "" }: { icon: VendorIcon; size: number; className?: string }) {
	const [failedSrc, setFailedSrc] = useState<string | null>(null);
	const [failedDarkSrc, setFailedDarkSrc] = useState<string | null>(null);

	useEffect(() => {
		setFailedSrc((prev) => (prev === icon.src ? prev : null));
	}, [icon.src]);

	useEffect(() => {
		setFailedDarkSrc((prev) => (prev === icon.darkSrc ? prev : null));
	}, [icon.darkSrc]);

	const showLight = Boolean(icon.src) && failedSrc !== icon.src;
	const showDark = Boolean(icon.darkSrc) && failedDarkSrc !== icon.darkSrc;
	if (!showLight && !showDark) return null;

	const base = `inno-vendor-icon shrink-0 rounded object-contain${className ? ` ${className}` : ""}`;
	const style = { width: size, height: size };
	// Only a mark with a dark twin needs the light class; a colored mark is simply always shown.
	const lightClass = icon.darkSrc ? " inno-vendor-icon-light" : "";
	return (
		<>
			{showLight ? (
				<img
					src={icon.src}
					className={`${base}${lightClass}`}
					style={style}
					alt=""
					aria-hidden="true"
					onError={() => setFailedSrc(icon.src)}
				/>
			) : null}
			{showDark && icon.darkSrc ? (
				<img
					src={icon.darkSrc}
					className={`${base} inno-vendor-icon-dark`}
					style={style}
					alt=""
					aria-hidden="true"
					onError={() => setFailedDarkSrc(icon.darkSrc ?? null)}
				/>
			) : null}
		</>
	);
}
