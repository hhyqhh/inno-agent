// Share geometry with loading placeholders without imposing a wrapper on interactive banners.
const frame = "relative isolate w-full min-w-0 overflow-hidden inno-corner-card border border-inno-border";
const standard = `${frame} min-h-[184px] py-5 @max-[620px]:min-h-[160px] @max-[620px]:py-4`;
const compact = `${frame} min-h-[144px]`;

export const PAGE_BANNER = {
	overview: `${standard} px-4 @[620px]:px-6 @[840px]:px-8`,
	checkIn: `${standard} flex flex-wrap items-center px-4 @[620px]/jobs:flex-nowrap @[620px]/jobs:px-6 @[760px]/jobs:pl-0`,
	spotlight: `${standard} flex flex-col items-start justify-center pl-4 pr-[36%] @[620px]:pl-6 @[840px]:pl-8 @max-[480px]:pr-4`,
	pack: `${compact} flex flex-col p-4 @[920px]:p-5`,
	settings: `${compact} flex flex-col justify-center p-4 @[480px]:px-6 @[480px]:py-5 bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-accent-soft)_65%,var(--inno-settings-card-bg)),var(--inno-settings-card-bg)_72%)]`,
} as const;

export const PAGE_BANNER_WASH =
	"bg-[radial-gradient(ellipse_at_58%_106%,color-mix(in_srgb,var(--inno-brand-1)_12%,transparent),transparent_52%),linear-gradient(115deg,color-mix(in_srgb,var(--inno-accent)_6%,var(--inno-surface)),color-mix(in_srgb,var(--inno-surface-muted)_65%,var(--inno-surface))_46%,color-mix(in_srgb,var(--inno-brand-2)_9%,var(--inno-surface)))]";

export const PAGE_BANNER_TONE = {
	accent: "bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-brand-1)_5%,var(--inno-surface)),color-mix(in_srgb,var(--inno-brand-1)_14%,var(--inno-surface)))]",
	violet: "bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-brand-2)_5%,var(--inno-surface)),color-mix(in_srgb,var(--inno-brand-2)_13%,var(--inno-surface)))]",
	gold: "bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-art-gold)_6%,var(--inno-surface)),color-mix(in_srgb,var(--inno-art-gold)_15%,var(--inno-surface)))]",
	mint: "bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-art-mint)_5%,var(--inno-surface)),color-mix(in_srgb,var(--inno-art-mint)_13%,var(--inno-surface)))]",
} as const;
