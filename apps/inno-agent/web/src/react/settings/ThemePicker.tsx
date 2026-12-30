import { useId } from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTranslation } from "react-i18next";
import { THEME_IDS, useThemeStore, type ThemePreference } from "../../stores/theme-store.js";
import { Button } from "../ui/index.js";

const icons = { light: Sun, dark: Moon, system: Monitor };

const NIGHT_STARS: readonly (readonly [number, number])[] = [
	[6, 16],
	[12, 6],
	[24, 14],
	[30, 5],
	[46, 10],
	[72, 8],
	[39, 17],
];

/** Day/night landscape preview SVG adapted from Inno-Model-Rows.html; system splits vertically at x=40 so sun and moon stay intact. */
function LandscapePreview({ theme }: { theme: ThemePreference }) {
	const rawId = useId();
	const idPrefix = `theme-land-${rawId.replaceAll(":", "")}`;
	const showDay = theme !== "dark";
	const showNight = theme !== "light";

	const renderScene = (isNight: boolean) => (
		<g>
			<rect width="80" height="43" fill={`url(#${idPrefix}-${isNight ? "n" : "d"})`} />
			{isNight ? (
				<>
					<path d="M58 6a8 8 0 1 0 9 11A8.5 8.5 0 0 1 58 6" fill="#fdf4d3" />
					{NIGHT_STARS.map(([cx, cy]) => (
						<circle key={cx} cx={cx} cy={cy} r=".8" fill="#fff" opacity=".85" />
					))}
					<path fill="#fff" d="M20 4l.8 3 3 .8-3 .8-.8 3-.8-3-3-.8 3-.8z" />
				</>
			) : (
				<>
					<circle cx="19" cy="15" r="9" fill="#fff9ca" opacity=".35" />
					<circle cx="19" cy="15" r="6.5" fill="#fff3b2" />
					<path fill="#fff" opacity=".76" d="M43 14q1-4 6-3q4-6 10 0q4-1 6 3z" />
				</>
			)}
			<path d="M0 25L11 21Q17 19 25 24L40 31L58 18Q64 15 71 20L80 25V43H0Z" fill={isNight ? "#6468d7" : "#9eb9fc"} />
			<path d="M0 35C20 19 29 33 47 28Q67 20 80 17V43H0Z" fill={isNight ? "#484dac" : "#7099f2"} />
			<path d="M0 23C27 24 35 37 51 33C64 30 73 30 80 33V43H0Z" fill={isNight ? "#222d70" : "#5282eb"} />
			<path d="M0 37C28 35 47 38 80 26V43H0Z" fill={isNight ? "#172555" : "#3168ce"} opacity=".84" />
		</g>
	);

	return (
		<svg
			viewBox="0 0 80 43"
			preserveAspectRatio="xMidYMid slice"
			aria-hidden="true"
			className="block aspect-[80/43] max-h-[98px] w-full rounded-lg"
		>
			<defs>
				{showDay ? (
					<linearGradient id={`${idPrefix}-d`} x1="0" x2="0" y1="0" y2="1">
						<stop stopColor="#a3d7ff" />
						<stop offset=".72" stopColor="#fff2e2" />
					</linearGradient>
				) : null}
				{showNight ? (
					<linearGradient id={`${idPrefix}-n`} x1="0" x2=".32" y2="1">
						<stop stopColor="#101c4e" />
						<stop offset="1" stopColor="#8484ed" />
					</linearGradient>
				) : null}
				{theme === "system" ? (
					<clipPath id={`${idPrefix}-half`}>
						<path d="M40 0H80V43H40Z" />
					</clipPath>
				) : null}
			</defs>
			{renderScene(theme === "dark")}
			{theme === "system" ? (
				<g clipPath={`url(#${idPrefix}-half)`}>{renderScene(true)}</g>
			) : null}
		</svg>
	);
}

export function ThemePicker() {
	const { t } = useTranslation();
	const preference = useThemeStore((s) => s.preference);
	return (
		<div className="@container/theme" role="group" aria-label={t("settings.theme")}>
			<div className="grid grid-cols-1 gap-2 @min-[350px]/theme:grid-cols-3 @min-[500px]/theme:gap-4">
				{([...THEME_IDS, "system"] as const).map((id) => {
					const active = preference === id;
					const Icon = icons[id];
					const label = t(`settings.themeOptions.${id}`);
					return (
						<Button
							key={id}
							variant="ghost"
							aria-label={label}
							aria-pressed={active}
							onClick={() => { if (!active) void useThemeStore.getState().save(id); }}
							className="group justify-start gap-2 rounded-xl border-0 p-0 text-inno-text enabled:hover:bg-transparent @min-[350px]/theme:flex-col"
						>
							<span className={`relative w-20 shrink-0 rounded-xl p-1 transition-shadow @min-[350px]/theme:w-full ${active
								? "ring-2 ring-inset ring-inno-accent"
								: "ring-1 ring-inset ring-inno-border group-hover:ring-inno-border-strong"}`}>
								<LandscapePreview theme={id} />
							</span>
							<span className={`flex w-full items-center gap-1.5 px-1 py-1 text-xs ${active ? "text-inno-accent" : "text-inno-text-muted"}`}>
								<Icon size={14} aria-hidden="true" />
								<span className="whitespace-normal text-left">{label}</span>
								{active && <Check size={15} strokeWidth={2.5} className="ml-auto shrink-0" aria-hidden="true" />}
							</span>
						</Button>
					);
				})}
			</div>
		</div>
	);
}
