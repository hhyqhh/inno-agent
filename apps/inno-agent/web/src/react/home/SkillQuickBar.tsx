import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LayoutGrid, Search, Sparkles, WandSparkles, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { getFriendlySkillDescription, getFriendlySkillName, getShortSkillName } from "../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { getWorkspaceVisibleSkillNames } from "../../utils/workspace-skills.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import { Button, IconButton, Input, MenuOption, Popover, PopoverContent, PopoverTrigger, Tooltip } from "../ui/index.js";
import { getSkillStarterPrompt, sortQuickSkills } from "./skill-prompts.js";

export interface SkillQuickBarProps {
	workspace?: WorkspaceMeta;
	disabled?: boolean;
	onPickSkill: (skillName: string, starterPrompt: string) => void;
	onOpenSkillsPage: () => void;
}

/**
 * Welcome quick-skill strip showing up to 4 real enabled workspace skills
 * plus a searchable "更多" popover for all enabled skills.
 */
export function SkillQuickBar({
	workspace,
	disabled = false,
	onPickSkill,
	onOpenSkillsPage,
}: SkillQuickBarProps) {
	const { t, i18n } = useTranslation();
	const [moreOpen, setMoreOpen] = useState(false);
	const [query, setQuery] = useState("");
	const skillsState = useSkillsStore(
		useShallow((s) => ({
			skills: s.skills,
			displayCopies: s.displayCopies,
			hasLoaded: s.hasLoaded,
		})),
	);

	useEffect(() => {
		if (!skillsState.hasLoaded) {
			void useSkillsStore.getState().load();
		}
	}, [skillsState.hasLoaded]);

	const allWorkspaces = useWorkspacesStore((s) => s.workspaces);
	const visibleSkillNames = useMemo(
		() => getWorkspaceVisibleSkillNames(workspace, allWorkspaces),
		[allWorkspaces, workspace],
	);

	const enabledSkills = useMemo(() => {
		const filtered = skillsState.skills.filter(
			(skill) => skill.enabled && (!visibleSkillNames || visibleSkillNames.has(skill.name)),
		);
		const preferred = [
			...(workspace?.skillNames ?? []),
			...(workspace?.privateSkillNames ?? []),
		];
		return sortQuickSkills(filtered, preferred);
	}, [skillsState.skills, visibleSkillNames, workspace?.privateSkillNames, workspace?.skillNames]);

	const quickFour = useMemo(() => enabledSkills.slice(0, 4), [enabledSkills]);
	const normalizedQuery = query.trim().toLowerCase();
	const popoverSkills = useMemo(() => {
		if (!normalizedQuery) return enabledSkills;
		return enabledSkills.filter((skill) => {
			const label = getFriendlySkillName(skill.name, i18n.language, skillsState.displayCopies[skill.name]);
			const desc = getFriendlySkillDescription(skill.name, i18n.language, skillsState.displayCopies[skill.name]) || skill.description || "";
			return `${skill.name} ${label} ${desc}`.toLowerCase().includes(normalizedQuery);
		});
	}, [enabledSkills, i18n.language, normalizedQuery, skillsState.displayCopies]);

	if (skillsState.hasLoaded && enabledSkills.length === 0) return null;

	const pick = (name: string, rawDescription?: string) => {
		setMoreOpen(false);
		const prompt = getSkillStarterPrompt(name, i18n.language, skillsState.displayCopies, rawDescription);
		onPickSkill(name, prompt);
	};

	return (
		<div
			className="inno-skill-bar mt-5 flex w-full flex-none flex-nowrap items-center justify-center gap-2 @max-[680px]/welcome:gap-1.5"
			role="region"
			aria-label={t("home.quickSkills", "常用技能")}
		>
			{!skillsState.hasLoaded ? (
				Array.from({ length: 4 }, (_, index) => (
					<span
						key={index}
						aria-hidden="true"
						className="inno-skeleton inline-block h-[35px] w-[104px] rounded-full"
					/>
				))
			) : (
				<>
					{quickFour.map((skill) => {
						const label = getFriendlySkillName(skill.name, i18n.language, skillsState.displayCopies[skill.name]);
						const shortLabel = getShortSkillName(skill.name, i18n.language, skillsState.displayCopies[skill.name]);
						const description = getFriendlySkillDescription(skill.name, i18n.language, skillsState.displayCopies[skill.name]) || skill.description || "";
						return (
							<Tooltip key={skill.name} label={label} description={description || undefined} tier="info">
								<button
									type="button"
									disabled={disabled}
									aria-label={label}
									onClick={() => pick(skill.name, skill.description)}
									className="inno-skill-pill group/skill inline-flex h-[35px] min-w-0 shrink cursor-pointer items-center justify-center gap-[7px] rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 text-inno-caption font-normal whitespace-nowrap text-[var(--inno-text-muted)] shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_4%,transparent)] transition-[background-color,border-color,box-shadow,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_32%,var(--inno-border))] enabled:hover:bg-[var(--inno-surface)] enabled:hover:text-[var(--inno-text)] enabled:hover:shadow-[0_6px_18px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] disabled:cursor-not-allowed disabled:opacity-50 @max-[680px]/welcome:h-8 @max-[680px]/welcome:px-2.5 @max-[680px]/welcome:text-xs @max-[500px]/welcome:w-8 @max-[500px]/welcome:shrink-0 @max-[500px]/welcome:px-0"
								>
									<span className="inline-flex shrink-0 transition-transform duration-200 ease-inno-out motion-reduce:transition-none group-hover/skill:-translate-y-px group-hover/skill:scale-105 group-hover/skill:-rotate-6">
										<SkillBadge name={skill.name} category={skill.category} size="sm" />
									</span>
									<span className="truncate @max-[500px]/welcome:hidden">{shortLabel}</span>
								</button>
							</Tooltip>
						);
					})}

					<Popover
						open={moreOpen}
						onOpenChange={(next) => {
							setMoreOpen(next);
							if (next) setQuery("");
						}}
					>
						<PopoverTrigger asChild>
							<button
								type="button"
								disabled={disabled}
								aria-label={t("home.moreSkills", "更多技能")}
								className="inno-skill-pill inno-skill-pill--more inline-flex h-[35px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] px-3.5 text-inno-caption font-normal whitespace-nowrap text-[var(--inno-text-muted)] shadow-[0_2px_4px_color-mix(in_srgb,var(--inno-text)_4%,transparent)] transition-[background-color,border-color,box-shadow,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:border-[color-mix(in_srgb,var(--inno-accent)_32%,var(--inno-border))] enabled:hover:text-[var(--inno-text)] aria-[expanded=true]:border-[var(--inno-border-strong)] aria-[expanded=true]:bg-[var(--inno-surface-muted)] aria-[expanded=true]:text-[var(--inno-text)] disabled:cursor-not-allowed disabled:opacity-50 @max-[680px]/welcome:h-8 @max-[680px]/welcome:px-2.5 @max-[680px]/welcome:text-xs @max-[500px]/welcome:w-8 @max-[500px]/welcome:px-0"
							>
								<LayoutGrid size={14} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span className="@max-[500px]/welcome:hidden">{t("common.more", "更多")}</span>
							</button>
						</PopoverTrigger>
						<PopoverContent
							align="center"
							side="bottom"
							sideOffset={8}
							className="flex w-[min(340px,calc(100vw-24px))] max-h-[min(420px,var(--radix-popover-content-available-height,420px))] flex-col overflow-hidden rounded-[14px] p-2"
						>
							<div className="relative mb-1.5 flex-none">
								<Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
								<Input
									size="sm"
									hasLeadingAdornment
									hasTrailingAdornment={Boolean(query)}
									value={query}
									autoFocus
									aria-label={t("home.searchSkills")}
									placeholder={t("home.searchSkills")}
									onChange={(event) => setQuery(event.target.value)}
									className="h-8 rounded-lg text-xs"
								/>
								{query ? (
									<IconButton
										size="compact"
										shape="pill"
										className="absolute inset-y-0 end-1 my-auto"
										aria-label={t("home.clearSearch")}
										onClick={() => setQuery("")}
									>
										<X size={13} />
									</IconButton>
								) : null}
							</div>

							<div className="inno-stable-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto">
								{popoverSkills.length > 0 ? (
									popoverSkills.map((skill) => {
										const label = getFriendlySkillName(skill.name, i18n.language, skillsState.displayCopies[skill.name]);
										const desc = getFriendlySkillDescription(skill.name, i18n.language, skillsState.displayCopies[skill.name]) || skill.description || "";
										return (
											<MenuOption
												key={skill.name}
												onClick={() => pick(skill.name, skill.description)}
												className="flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-1.5 text-start"
											>
												<SkillBadge name={skill.name} category={skill.category} size="sm" />
												<span className="min-w-0 flex-1">
													<span className="block truncate text-inno-caption font-medium text-inno-text">{label}</span>
													{desc ? (
														<span className="block truncate text-xs text-inno-text-subtle">{desc}</span>
													) : null}
												</span>
												<Sparkles size={13} className="shrink-0 text-inno-text-subtle opacity-60" aria-hidden="true" />
											</MenuOption>
										);
									})
								) : (
									<p className="py-6 text-center text-xs text-inno-text-subtle">{t("home.noMatchingSkills")}</p>
								)}
							</div>

							<div className="mt-1.5 flex flex-none items-center justify-between border-t border-inno-border pt-1.5">
								<span className="px-1.5 text-inno-micro text-inno-text-subtle">
									{t("home.skillCount", { count: enabledSkills.length })}
								</span>
								<Button
									variant="ghost"
									size="compact"
									shape="pill"
									onClick={() => {
										setMoreOpen(false);
										onOpenSkillsPage();
									}}
								>
									<WandSparkles size={13} aria-hidden="true" />
									<span>{t("home.browseSkills")}</span>
								</Button>
							</div>
						</PopoverContent>
					</Popover>
				</>
			)}
		</div>
	);
}
