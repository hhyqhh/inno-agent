import { useTranslation } from "react-i18next";
import { Check, Shuffle, X } from "lucide-react";
import { Button, Dialog, IconButton } from "../ui/index.js";
import { getLearnerTheme, getLearnerThemeName, LEARNER_THEMES } from "./learner-themes.js";

export function ThemePickerDialog({
	currentThemeId,
	isAutoMode = true,
	activeThemeIds = [],
	onSelect,
	onClose,
}: {
	currentThemeId: string;
	isAutoMode?: boolean;
	activeThemeIds?: readonly string[];
	onSelect: (themeId: string) => void;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const activeLabels = activeThemeIds
		.slice(0, 4)
		.map((id) => getLearnerThemeName(getLearnerTheme(id), i18n.language))
		.join(" · ");

	return (
		<Dialog
			label={t("profile.themePicker.title")}
			onClose={onClose}
			className="m-auto flex max-h-[min(86vh,680px)] w-[min(560px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-border)] px-6 py-4">
				<div>
					<h3 className="text-base font-semibold text-[var(--inno-text)]">
						{t("profile.themePicker.title")}
					</h3>
					<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
						{t("profile.themePicker.subtitle")}
					</p>
				</div>
				<IconButton
					aria-label={t("common.close")}
					title={t("common.close")}
					size="xs"
					shape="pill"
					onClick={onClose}
				>
					<X size={16} />
				</IconButton>
			</div>

			<div className="inno-stable-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
				<Button
					variant="ghost"
					size="sm"
					aria-pressed={isAutoMode}
					onClick={() => {
						onSelect("");
						onClose();
					}}
					className={`h-auto w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-3 text-left ${
						isAutoMode
							? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
							: "border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/60 text-[var(--inno-text)]"
					}`}
				>
					<div className="flex min-w-0 items-center gap-3">
						<span
							className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
								isAutoMode
									? "bg-[var(--inno-accent)]/15 text-[var(--inno-accent)]"
									: "bg-[var(--inno-background)] text-[var(--inno-text-muted)]"
							}`}
						>
							<Shuffle size={16} aria-hidden="true" />
						</span>
						<div className="min-w-0">
							<div className="text-sm font-medium">{t("profile.themePicker.autoTitle")}</div>
							<div className="mt-0.5 truncate text-xs font-normal text-[var(--inno-text-muted)]">
								{activeLabels
									? t("profile.themePicker.autoPoolHint", { subjects: activeLabels })
									: t("profile.themePicker.autoDesc")}
							</div>
						</div>
					</div>
					{isAutoMode ? <Check size={16} className="shrink-0" aria-hidden="true" /> : null}
				</Button>

				<div className="space-y-2">
					<div className="text-xs font-medium text-[var(--inno-text-subtle)]">
						{t("profile.themePicker.fixedThemesLabel")}
					</div>
					<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
						{LEARNER_THEMES.map((theme) => {
							const active = !isAutoMode && theme.id === currentThemeId;
							const label = getLearnerThemeName(theme, i18n.language);
							return (
								<Button
									key={theme.id}
									variant="ghost"
									size="sm"
									aria-pressed={active}
									onClick={() => {
										onSelect(theme.id);
										onClose();
									}}
									className={`h-auto flex-col gap-1.5 rounded-xl border p-2.5 text-center ${
										active
											? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] text-[var(--inno-accent)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
											: "border-transparent bg-[var(--inno-surface-muted)]/70 text-[var(--inno-text-muted)]"
									}`}
								>
									<img
										src={theme.bannerSrc}
										alt=""
										aria-hidden="true"
										loading="lazy"
										className="h-[72px] w-full object-contain"
									/>
									<span className="truncate text-inno-caption font-medium">{label}</span>
								</Button>
							);
						})}
					</div>
				</div>
			</div>
		</Dialog>
	);
}
