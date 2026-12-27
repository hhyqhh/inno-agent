import { Check, MessageSquarePlus, Plus, Shuffle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SkillDisplayCopies, SkillLibraryItem } from "../../types/skills.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { Button, Spinner } from "../ui/index.js";
import { SkillBadge } from "./SkillGlyph.js";
import { InstallProgressBar, SKILL_USE_BUTTON_CLASS, useInstallTransition } from "./SkillRow.js";

export interface FeaturedSkillEntry {
	item: SkillLibraryItem;
	category: string;
	categoryLabel: string;
}

export const FEATURED_COUNT = 3;

function shuffleArray<T>(items: T[]): T[] {
	const copy = [...items];
	for (let i = copy.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[copy[i], copy[j]] = [copy[j], copy[i]];
	}
	return copy;
}

/**
 * Picks 3 featured skill names, preferring items from distinct categories
 * and avoiding the previous batch when shuffling.
 */
export function pickFeaturedNames(library: SkillLibraryItem[], exclude: Set<string>, randomize: boolean): string[] {
	if (library.length < 6) return [];
	const candidates = library.filter((item) => !exclude.has(item.name));
	const primaryPool = randomize ? shuffleArray(candidates) : candidates;
	const fallbackPool = randomize ? shuffleArray(library) : library;

	const picked: SkillLibraryItem[] = [];
	const usedNames = new Set<string>();
	const usedCategories = new Set<string>();

	const takePass = (pool: SkillLibraryItem[], requireDistinctCategory: boolean) => {
		for (const item of pool) {
			if (picked.length >= FEATURED_COUNT) return;
			if (usedNames.has(item.name)) continue;
			const cat = item.category?.trim() ?? "";
			if (requireDistinctCategory && usedCategories.has(cat)) continue;
			picked.push(item);
			usedNames.add(item.name);
			usedCategories.add(cat);
		}
	};

	takePass(primaryPool, true);
	takePass(primaryPool, false);
	takePass(fallbackPool, true);
	takePass(fallbackPool, false);

	return picked.map((item) => item.name);
}

function SpotlightLeadCard({
	entry,
	displayCopies,
	isImporting,
	onOpen,
	onImport,
	onUse,
}: {
	entry: FeaturedSkillEntry;
	displayCopies: SkillDisplayCopies;
	isImporting: boolean;
	onOpen: () => void;
	onImport: () => void;
	onUse?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const { item, category, categoryLabel } = entry;
	const displayCopy = displayCopies[item.name];
	const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(item.name, i18n.language, displayCopy) || t("skills.noDescription");
	const { phase, progress, barFading, reduced, wasUpdate } = useInstallTransition(item.installed, isImporting);
	const isJustInstalled = phase === "success";
	const showSteadyInstalled = item.installed && !isJustInstalled;

	return (
		<div
			role="button"
			tabIndex={0}
			onClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onOpen();
				}
			}}
			className={`group relative flex h-full min-w-0 cursor-pointer flex-col justify-between overflow-hidden p-5 text-left transition-colors duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] focus-visible:outline-none ${
				isJustInstalled
					? "bg-[color-mix(in_srgb,var(--inno-success)_4%,var(--inno-surface))]"
					: "bg-[var(--inno-surface)] hover:bg-[var(--inno-surface-raised)]"
			}`}
		>
			<div>
				<div className="flex items-start justify-between gap-3">
					<SkillBadge name={item.name} category={category} size="lg" />
					<div className="flex items-center gap-1.5">
						{showSteadyInstalled ? (
							<span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--inno-success)]">
								<Check size={11} strokeWidth={2.4} />
								<span>{t("skills.installed", "已安装")}</span>
							</span>
						) : null}
						<span className="rounded-full bg-[var(--inno-chip-bg)] px-2.5 py-0.5 text-xs text-[var(--inno-text-subtle)]">
							{categoryLabel}
						</span>
					</div>
				</div>

				<div className="mt-4">
					<div className="truncate text-base font-semibold text-[var(--inno-text)]" title={item.name}>
						{friendlyName}
					</div>
					<p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-[var(--inno-text-muted)]">
						{friendlyDescription}
					</p>
				</div>
			</div>

			<div className="mt-5 flex min-h-8 items-center justify-between gap-3 pt-1">
				<span className="text-xs text-[var(--inno-text-subtle)] transition-colors duration-[var(--inno-dur-ui)] group-hover:text-[var(--inno-text-muted)]">
					{t("skills.viewDetailHint", "查看详情")}
				</span>

				<div className="shrink-0" onClick={(e) => e.stopPropagation()}>
					{isJustInstalled ? (
						<span className="inline-flex h-8 items-center gap-1 rounded-full bg-[var(--inno-success-bg)] px-3 text-xs font-medium text-[var(--inno-success)]">
							<Check size={13} strokeWidth={2.2} />
							<span>{wasUpdate ? t("skills.justUpdated", "已更新") : t("skills.justInstalled", "安装成功")}</span>
						</span>
					) : item.installed ? (
						isImporting ? (
							<Button size="sm" variant="secondary" shape="pill" disabled>
								<Spinner size={13} />
								<span>{t("skills.updating", "更新中…")}</span>
							</Button>
						) : onUse ? (
							<Button size="sm" variant="secondary" shape="pill" className={SKILL_USE_BUTTON_CLASS} onClick={onUse}>
								<MessageSquarePlus size={14} />
								<span>{t("skills.useSkill", "使用")}</span>
							</Button>
						) : null
					) : (
						<Button
							size="sm"
							variant="primary"
							shape="pill"
							disabled={isImporting}
							aria-label={isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}
							onClick={onImport}
						>
							{isImporting ? <Spinner size={13} /> : <Plus size={14} />}
							<span>{isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}</span>
						</Button>
					)}
				</div>
			</div>

			<InstallProgressBar phase={phase} progress={progress} barFading={barFading} reduced={reduced} />
		</div>
	);
}

function SpotlightSecondaryRow({
	entry,
	displayCopies,
	isImporting,
	onOpen,
	onImport,
	onUse,
}: {
	entry: FeaturedSkillEntry;
	displayCopies: SkillDisplayCopies;
	isImporting: boolean;
	onOpen: () => void;
	onImport: () => void;
	onUse?: () => void;
}) {
	const { t, i18n } = useTranslation();
	const { item, category, categoryLabel } = entry;
	const displayCopy = displayCopies[item.name];
	const friendlyName = getFriendlySkillName(item.name, i18n.language, displayCopy);
	const friendlyDescription = getFriendlySkillDescription(item.name, i18n.language, displayCopy) || t("skills.noDescription");
	const { phase, progress, barFading, reduced, wasUpdate } = useInstallTransition(item.installed, isImporting);
	const isJustInstalled = phase === "success";
	const showSteadyInstalled = item.installed && !isJustInstalled;

	return (
		<div
			role="button"
			tabIndex={0}
			onClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					onOpen();
				}
			}}
			className={`group relative flex flex-1 min-w-0 cursor-pointer items-center gap-3.5 overflow-hidden px-4 py-3.5 text-left transition-colors duration-[var(--inno-dur-ui)] ease-[var(--inno-ease-out)] focus-visible:outline-none ${
				isJustInstalled
					? "bg-[color-mix(in_srgb,var(--inno-success)_4%,var(--inno-surface))]"
					: "bg-[var(--inno-surface)] hover:bg-[var(--inno-surface-raised)]"
			}`}
		>
			<SkillBadge name={item.name} category={category} size="md" />

			<div className="min-w-0 flex-1">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="truncate text-sm font-semibold text-[var(--inno-text)]" title={item.name}>
						{friendlyName}
					</span>
					{showSteadyInstalled ? (
						<span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-xs font-medium text-[var(--inno-success)]">
							<Check size={11} strokeWidth={2.4} />
							<span>{t("skills.installed", "已安装")}</span>
						</span>
					) : (
						<span className="hidden shrink-0 rounded-full bg-[var(--inno-chip-bg)] px-2 py-0.5 text-xs text-[var(--inno-text-subtle)] sm:inline">
							{categoryLabel}
						</span>
					)}
				</div>

				<p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{friendlyDescription}
				</p>
			</div>

			{/* Fixed-width action slot prevents button label transitions from reflowing card text. */}
			<div className="flex min-w-[88px] shrink-0 items-center justify-end self-center" onClick={(e) => e.stopPropagation()}>
				{isJustInstalled ? (
					<span className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full bg-[var(--inno-success-bg)] px-2.5 text-xs font-medium text-[var(--inno-success)]">
						<Check size={13} strokeWidth={2.2} />
						<span>{wasUpdate ? t("skills.justUpdated", "已更新") : t("skills.justInstalled", "安装成功")}</span>
					</span>
				) : item.installed ? (
					isImporting ? (
						<Button size="xs" variant="secondary" shape="pill" className="whitespace-nowrap" disabled>
							<Spinner size={12} />
							<span>{t("skills.updating", "更新中…")}</span>
						</Button>
					) : onUse ? (
						<Button size="xs" variant="secondary" shape="pill" className={`whitespace-nowrap ${SKILL_USE_BUTTON_CLASS}`} onClick={onUse}>
							<MessageSquarePlus size={13} />
							<span>{t("skills.useSkill", "使用")}</span>
						</Button>
					) : null
				) : (
					<Button
						size="xs"
						variant="secondary"
						shape="pill"
						className="whitespace-nowrap"
						disabled={isImporting}
						aria-label={isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}
						onClick={onImport}
					>
						{isImporting ? <Spinner size={12} /> : <Plus size={13} />}
						<span>{isImporting ? t("skills.importing", "导入中…") : t("skills.import", "导入")}</span>
					</Button>
				)}
			</div>

			<InstallProgressBar phase={phase} progress={progress} barFading={barFading} reduced={reduced} />
		</div>
	);
}

/**
 * Editorial asymmetric bento showcase: 1 lead spotlight card + 2 stacked picks
 * from distinct categories, with one-click random shuffle.
 */
export function FeaturedSkillsShowcase({
	entries,
	displayCopies,
	importing,
	installedNames,
	canShuffle,
	onShuffle,
	onOpen,
	onImport,
	onUse,
}: {
	entries: FeaturedSkillEntry[];
	displayCopies: SkillDisplayCopies;
	importing: Set<string>;
	installedNames: Set<string>;
	canShuffle: boolean;
	onShuffle: () => void;
	onOpen: (name: string) => void;
	onImport: (name: string) => void;
	onUse: (name: string) => void;
}) {
	const { t } = useTranslation();
	if (entries.length < 3) return null;

	const [lead, second, third] = entries;

	return (
		<section className="mb-7" aria-label={t("skills.featuredTitle", "精选推荐")}>
			<div className="mb-2.5 flex items-center justify-between gap-2 px-0.5">
				<div className="flex items-baseline gap-2">
					<span className="text-xs font-medium text-[var(--inno-text)]">
						{t("skills.featuredTitle", "精选推荐")}
					</span>
					<span className="hidden text-xs text-[var(--inno-text-subtle)] sm:inline">
						{t("skills.featuredSubtitle", "高频实用，一键导入即可上手")}
					</span>
				</div>

				{canShuffle ? (
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						className="text-xs font-normal text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
						onClick={onShuffle}
					>
						<Shuffle size={12} />
						<span>{t("skills.shuffleFeatured", "换一批")}</span>
					</Button>
				) : null}
			</div>

			<div className="grid min-w-0 grid-cols-1 overflow-hidden rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
				<div className="min-w-0 border-b border-[var(--inno-border)] md:border-b-0 md:border-r">
					<SpotlightLeadCard
						entry={lead}
						displayCopies={displayCopies}
						isImporting={importing.has(lead.item.name)}
						onOpen={() => onOpen(lead.item.name)}
						onImport={() => onImport(lead.item.name)}
						onUse={installedNames.has(lead.item.name) ? () => onUse(lead.item.name) : undefined}
					/>
				</div>

				<div className="flex min-w-0 flex-col divide-y divide-[var(--inno-border)]">
					{[second, third].map((entry) => (
						<SpotlightSecondaryRow
							key={entry.item.name}
							entry={entry}
							displayCopies={displayCopies}
							isImporting={importing.has(entry.item.name)}
							onOpen={() => onOpen(entry.item.name)}
							onImport={() => onImport(entry.item.name)}
							onUse={installedNames.has(entry.item.name) ? () => onUse(entry.item.name) : undefined}
						/>
					))}
				</div>
			</div>
		</section>
	);
}
