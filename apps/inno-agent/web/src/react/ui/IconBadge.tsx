import { useEffect, useState, type ReactNode } from "react";
import { cn } from "./cn.js";

export type IconBadgeSize = "sm" | "md" | "lg";

const BADGE_SIZE_CLASS: Record<IconBadgeSize, string> = {
	sm: "h-7 w-7",
	md: "h-9 w-9",
	lg: "h-11 w-11",
};

/** Artwork pixel size for borderless multi-tone SVG assets. */
export const ASSET_ICON_SIZE: Record<IconBadgeSize, number> = {
	sm: 28,
	md: 36,
	lg: 44,
};

/** Artwork pixel size for wireframe fallback glyphs inside each slot. */
export const FALLBACK_GLYPH_SIZE: Record<IconBadgeSize, number> = {
	sm: 22,
	md: 28,
	lg: 34,
};

/**
 * Renders a static SVG asset via `<img>` to avoid SVG gradient ID collisions
 * across the DOM, falling back seamlessly when no asset exists or loading fails.
 */
export function AssetIcon({
	src,
	size,
	fallback,
}: {
	src?: string;
	size: number;
	fallback: ReactNode;
}) {
	const [failedSrc, setFailedSrc] = useState<string | null>(null);

	useEffect(() => {
		setFailedSrc((prev) => (prev === src ? prev : null));
	}, [src]);

	if (src && failedSrc !== src) {
		return (
			<img
				src={src}
				width={size}
				height={size}
				alt=""
				aria-hidden="true"
				draggable={false}
				className="shrink-0 select-none object-contain [filter:drop-shadow(0_1px_2px_rgba(15,23,42,0.08))] dark:[filter:drop-shadow(0_2px_6px_rgba(0,0,0,0.34))_brightness(0.95)_saturate(0.96)]"
				style={{ width: size, height: size }}
				onError={() => setFailedSrc(src)}
			/>
		);
	}

	return <>{fallback}</>;
}

/** Borderless square alignment slot used by skill and plugin icons across themes. */
export function IconBadgeFrame({
	size = "md",
	className = "",
	children,
}: {
	size?: IconBadgeSize;
	className?: string;
	children: ReactNode;
}) {
	return (
		<span
			aria-hidden="true"
			className={cn(
				"flex shrink-0 items-center justify-center",
				BADGE_SIZE_CLASS[size],
				className,
			)}
		>
			{children}
		</span>
	);
}
