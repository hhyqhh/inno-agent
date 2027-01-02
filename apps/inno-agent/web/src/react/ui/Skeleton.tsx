import type { HTMLAttributes } from "react";
import { cn } from "./cn.js";

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {}

export function Skeleton({ className, ...props }: SkeletonProps) {
	return (
		<div
			aria-hidden="true"
			data-skeleton="true"
			className={cn(
				"inno-skeleton relative overflow-hidden rounded-md",
				"bg-[color-mix(in_srgb,var(--inno-surface-muted)_90%,var(--inno-text)_5%)]",
				"dark:bg-[color-mix(in_srgb,var(--inno-surface-muted)_88%,var(--inno-text)_4%)]",
				"after:content-[''] after:absolute after:inset-0 after:[transform:translateX(-100%)] after:pointer-events-none",
				"after:bg-[linear-gradient(90deg,transparent_0%,color-mix(in_srgb,var(--inno-surface)_78%,transparent)_50%,transparent_100%)]",
				"dark:after:bg-[linear-gradient(90deg,transparent_0%,color-mix(in_srgb,var(--inno-text)_9%,transparent)_50%,transparent_100%)]",
				"after:animate-[inno-skeleton-shimmer_1.6s_cubic-bezier(0.4,0,0.2,1)_infinite]",
				"motion-reduce:after:hidden motion-reduce:after:animate-none",
				className,
			)}
			{...props}
		/>
	);
}
