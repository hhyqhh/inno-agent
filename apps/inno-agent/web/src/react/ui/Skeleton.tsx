import type { HTMLAttributes } from "react";

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {}

export function Skeleton({ className = "", ...props }: SkeletonProps) {
	return (
		<div
			aria-hidden="true"
			data-skeleton="true"
			className={`inno-skeleton rounded-md ${className}`.trim()}
			{...props}
		/>
	);
}
