import type { HTMLAttributes } from "react";

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {}

export function Skeleton({ className = "", ...props }: SkeletonProps) {
	return (
		<div
			aria-hidden="true"
			data-skeleton="true"
			className={`animate-pulse rounded-md bg-[var(--inno-surface-muted)] ${className}`.trim()}
			{...props}
		/>
	);
}
