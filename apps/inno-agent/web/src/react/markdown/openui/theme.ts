import type { IntelligentTheme, Theme } from "@openuidev/intelligent-ui-library";
import { createTheme } from "@openuidev/react-components/theme";

/**
 * Map `@openuidev/intelligent-ui-library` + `@openuidev/react-components`
 * design tokens onto Inno Agent's `--inno-*` CSS variables so generated cards
 * follow light/dark theme switches without hardcoding a second palette.
 *
 * Keep `@openuidev/react-components` keys separate from `intelligent*` keys so
 * `createTheme()` only validates component keys and never emits
 * `Unknown theme key` console warnings in development/test runs.
 */
const COMPONENT_TOKENS = {
	fontBody: "inherit",
	fontHeading: "inherit",
	fontLabel: "inherit",
	fontNumbers: "inherit",
	fontCode: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
	background: "var(--inno-surface-muted)",
	foreground: "var(--inno-surface)",
	popoverBackground: "var(--inno-surface-raised)",
	overlay: "rgba(0, 0, 0, 0.4)",
	invertedBackground: "var(--inno-primary-bg)",
	textNeutralPrimary: "var(--inno-text)",
	textNeutralSecondary: "var(--inno-text-muted)",
	textNeutralTertiary: "var(--inno-text-subtle)",
	textNeutralLink: "var(--inno-accent)",
	textBrand: "var(--inno-accent)",
	textAccentPrimary: "var(--inno-primary-fg)",
	textSuccessPrimary: "var(--inno-success)",
	textAlertPrimary: "var(--inno-warning)",
	textDangerPrimary: "var(--inno-danger)",
	textInfoPrimary: "var(--inno-accent)",
	infoBackground: "var(--inno-accent-soft)",
	successBackground: "var(--inno-success-bg)",
	alertBackground: "var(--inno-warning-bg)",
	dangerBackground: "var(--inno-danger-bg)",
	interactiveAccentDefault: "var(--inno-primary-bg)",
	interactiveAccentHover: "var(--inno-primary-bg-hover)",
	interactiveAccentPressed: "var(--inno-primary-bg-hover)",
	interactiveDestructiveDefault: "var(--inno-danger)",
	borderDefault: "var(--inno-border)",
	borderInteractive: "var(--inno-border-strong)",
	borderInteractiveEmphasis: "var(--inno-border-strong)",
	borderInteractiveSelected: "var(--inno-accent)",
	borderInfo: "color-mix(in srgb, var(--inno-accent) 26%, transparent)",
	borderSuccess: "var(--inno-success-border)",
	borderAlert: "var(--inno-warning-border)",
	borderDanger: "var(--inno-danger-border)",
	radiusS: "6px",
	radiusM: "8px",
	radiusL: "8px",
	radiusXl: "12px",
};

const INTELLIGENT_TOKENS = {
	intelligentMono: "var(--font-mono)",
	intelligentCanvas: "var(--inno-surface)",
	intelligentSurface: "color-mix(in srgb, var(--inno-surface-muted) 68%, var(--inno-surface))",
	intelligentBorder: "var(--inno-border)",
	intelligentBorderStrong: "var(--inno-border-strong)",
	intelligentInfo: "var(--inno-accent)",
	intelligentInfoSoft: "var(--inno-accent-soft)",
	intelligentRangeTrack: "linear-gradient(var(--inno-border-strong) 0 0) center / 100% 4px no-repeat",
	intelligentRangeThumb: "var(--inno-slider-fill)",
	intelligentFocus: "var(--inno-accent)",
	intelligentRadiusSm: "6px",
	intelligentRadiusMd: "8px",
	intelligentRadiusLg: "12px",
	intelligentRadiusXl: "12px",
	// Tighter vertical rhythm so interactive controls and live visuals stay on screen together.
	intelligentSpaceTight: "4px",
	intelligentSpaceInner: "6px",
	intelligentSpaceGroup: "10px",
	intelligentSpaceGroupLg: "12px",
	intelligentSpaceSection: "14px",
	intelligentControlGap: "6px",
	intelligentFieldGap: "14px",
	intelligentActionGap: "16px",
} satisfies IntelligentTheme;

// Override the SDK's fixed sizes within this preview only. Use its adaptive
// column template for control groups where a fixed grid would crush the fields.
export const OPENUI_CONTENT_CLASS = [
	"min-w-0 text-sm leading-relaxed [overflow-wrap:anywhere]",
	"[&_.openui-intelligent-card]:p-3! [&_.openui-intelligent-card]:text-sm!",
	"[&_.openui-intelligent-grid:has(.openui-intelligent-field,.openui-intelligent-slider)]:[grid-template-columns:var(--_openui-intelligent-grid-fill)]",
	"[&_.openui-intelligent-title]:font-semibold! [&_.openui-intelligent-title]:tracking-normal!",
	"[&_.openui-intelligent-title--size-sm]:text-sm! [&_.openui-intelligent-title--size-md]:text-base!",
	"[&_.openui-intelligent-title--size-lg]:text-base! [&_.openui-intelligent-title--size-xl]:text-lg!",
	"[&_.openui-intelligent-title--size-2xl]:text-xl! [&_.openui-intelligent-title--size-3xl]:text-2xl!",
	"[&_.openui-intelligent-text--size-xs]:text-xs! [&_.openui-intelligent-text--size-sm]:text-inno-caption!",
	"[&_.openui-intelligent-text--size-md]:text-sm! [&_.openui-intelligent-text--size-default]:text-sm!",
	"[&_.openui-intelligent-text--size-lg]:text-base! [&_.openui-intelligent-caption]:text-xs!",
	"[&_.openui-intelligent-markdown]:text-sm! [&_.openui-intelligent-markdown-code]:text-xs!",
	"[&_.openui-intelligent-markdown-heading--level-1]:text-lg! [&_.openui-intelligent-markdown-heading--level-2]:text-base!",
	"[&_.openui-intelligent-markdown-heading--level-3]:text-sm! [&_.openui-intelligent-markdown-heading--level-4]:text-sm!",
	"[&_.openui-intelligent-quote-text]:text-sm! [&_.openui-intelligent-radio-group-text]:text-sm! [&_.openui-intelligent-list]:text-sm!",
	"[&_.openui-intelligent-slider-head]:text-inno-caption! [&_.openui-intelligent-slider-range]:h-8!",
	"[&_.openui-intelligent-slider-range]:[--_openui-intelligent-slider-thumb-size:16px] [&_.openui-intelligent-slider-range::-webkit-slider-thumb]:mt-px!",
	"[&_.openui-intelligent-slider-output]:rounded-md [&_.openui-intelligent-slider-output]:bg-inno-accent-soft",
	"[&_.openui-intelligent-slider-output]:px-2 [&_.openui-intelligent-slider-output]:text-xs!",
	"[&_.openui-intelligent-slider-output]:font-medium! [&_.openui-intelligent-slider-output]:text-inno-accent!",
].join(" ");

const LIGHT_CHART_PALETTE = ["#0b57d0", "#137333", "#6846ff", "#9a5200", "#be1f1c", "#0f766e"];
const DARK_CHART_PALETTE = ["#aecbfa", "#8bd3a0", "#c4b5fd", "#f7bd55", "#f39a92", "#5eead4"];

export const INNO_OPENUI_LIGHT_THEME = {
	...createTheme({
		...COMPONENT_TOKENS,
		defaultChartPalette: LIGHT_CHART_PALETTE,
		barChartPalette: LIGHT_CHART_PALETTE,
		lineChartPalette: LIGHT_CHART_PALETTE,
		areaChartPalette: LIGHT_CHART_PALETTE,
		pieChartPalette: LIGHT_CHART_PALETTE,
		radarChartPalette: LIGHT_CHART_PALETTE,
		radialChartPalette: LIGHT_CHART_PALETTE,
		horizontalBarChartPalette: LIGHT_CHART_PALETTE,
	}),
	...INTELLIGENT_TOKENS,
	intelligentChart1: LIGHT_CHART_PALETTE[0],
	intelligentChart2: LIGHT_CHART_PALETTE[1],
	intelligentChart3: LIGHT_CHART_PALETTE[2],
	intelligentChart4: LIGHT_CHART_PALETTE[3],
	intelligentChart5: LIGHT_CHART_PALETTE[4],
	intelligentChart6: LIGHT_CHART_PALETTE[5],
} as Theme;

export const INNO_OPENUI_DARK_THEME = {
	...createTheme({
		...COMPONENT_TOKENS,
		defaultChartPalette: DARK_CHART_PALETTE,
		barChartPalette: DARK_CHART_PALETTE,
		lineChartPalette: DARK_CHART_PALETTE,
		areaChartPalette: DARK_CHART_PALETTE,
		pieChartPalette: DARK_CHART_PALETTE,
		radarChartPalette: DARK_CHART_PALETTE,
		radialChartPalette: DARK_CHART_PALETTE,
		horizontalBarChartPalette: DARK_CHART_PALETTE,
	}),
	...INTELLIGENT_TOKENS,
	intelligentChart1: DARK_CHART_PALETTE[0],
	intelligentChart2: DARK_CHART_PALETTE[1],
	intelligentChart3: DARK_CHART_PALETTE[2],
	intelligentChart4: DARK_CHART_PALETTE[3],
	intelligentChart5: DARK_CHART_PALETTE[4],
	intelligentChart6: DARK_CHART_PALETTE[5],
} as Theme;
