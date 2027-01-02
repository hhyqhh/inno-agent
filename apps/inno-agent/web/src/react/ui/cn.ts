import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Register custom `@theme inline` utility tokens from themes.css so tailwind-merge
// classifies `text-inno-{2xs,micro,caption}` as font-size instead of text-color
// (otherwise `cn("text-inno-primary-fg", "text-inno-caption")` strips the text color!),
// and merges `shadow-inno-*` / `ease-inno-*` cleanly against arbitrary overrides.
const twMerge = extendTailwindMerge({
	extend: {
		classGroups: {
			"font-size": [{ text: ["inno-2xs", "inno-micro", "inno-caption"] }],
			shadow: [{ shadow: ["inno-soft", "inno-card", "inno-panel", "inno-ring", "inno-settings-control"] }],
			ease: [{ ease: ["inno-out", "inno-in-out"] }],
			rounded: ["inno-corner-sm", "inno-corner-md", "inno-corner-card", "inno-corner-dialog"],
			"rounded-t": ["inno-corner-card-t"],
		},
	},
});

/**
 * Merge conditional class names and resolve Tailwind utility conflicts.
 * Preferred class helper for new React UI components.
 */
export function cn(...inputs: ClassValue[]): string {
	return twMerge(clsx(inputs));
}

export { cva } from "class-variance-authority";
