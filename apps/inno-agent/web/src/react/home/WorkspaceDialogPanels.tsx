import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, FolderOpen, Plus, Sparkles, X } from "lucide-react";
import type { WorkspaceMeta, WorkspaceSkillScope } from "../../api/workspaces.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import type { SkillDisplayCopies, SkillInfo } from "../../types/skills.js";
import { resolveEffectiveWorkspaceSkillScope } from "../../utils/workspace-skills.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import {
	AIActionButton,
	Button,
	Checkbox,
	cn,
	getTabTriggerId,
	IconButton,
	Input,
	SegmentedControl,
	Spinner,
	Tabs,
	Textarea,
	Tooltip,
	WorkingLogo,
} from "../ui/index.js";
import { ChoiceSearch, SkillChoice } from "./WorkspaceChoices.js";
import { WorkspaceIconPicker } from "./WorkspaceIconPicker.js";
import { suggestWorkspaceIcon } from "./workspace-icons.js";
import {
	WorkspaceIllustration,
	WorkspaceLocation,
	type LocationMode,
	type PendingLocationChange,
} from "./WorkspaceSetup.js";

export type SkillFilter = "all" | "selected" | "recommended" | "ready" | "library";
export type WorkspaceConfigSkill = Pick<SkillInfo, "name" | "description" | "category"> & {
	status: "ready" | "disabled" | "library";
	importedFrom?: string;
};

function initialForm(workspaces: WorkspaceMeta[], workspace?: WorkspaceMeta, initialName?: string) {
	const autoIcon = suggestWorkspaceIcon(
		workspaces.filter((item) => !item.isTemp && !item.id.startsWith("channel-")).map((item) => item.icon),
	);
	return {
		name: workspace?.name ?? initialName?.trim() ?? "",
		// Keep legacy workspaces without an explicit `icon` unset so edits never overwrite their original icon unless changed.
		icon: workspace ? workspace.icon : autoIcon,
		iconAutoAssigned: !workspace?.icon,
		purpose: workspace?.purpose ?? "",
		skillNames: workspace?.skillNames ?? [],
		skillScope: workspace ? resolveEffectiveWorkspaceSkillScope(workspace) : "all" as WorkspaceSkillScope,
		links: workspace?.linkedWorkspaceIds ?? [],
		pin: !workspace,
		locationMode: (workspace?.externalPath ? "external" : "managed") as LocationMode,
		pickedDirectory: null as { path: string; grantToken: string } | null,
		copyFromExternal: false,
		suggestedSkills: [] as string[],
		alternativeSkillNames: [] as string[],
		skillFilter: "all" as SkillFilter,
		query: "",
	};
}

export type WorkspaceConfigForm = ReturnType<typeof initialForm>;
export type WorkspaceConfigDrafts = {
	active: "manual" | "generated";
	manual: WorkspaceConfigForm;
	generated: WorkspaceConfigForm;
	prompt: string;
};

export function initialDrafts(
	workspaces: WorkspaceMeta[],
	workspace?: WorkspaceMeta,
	initialName?: string,
): WorkspaceConfigDrafts {
	return {
		active: "manual",
		manual: initialForm(workspaces, workspace, initialName),
		generated: initialForm(workspaces),
		prompt: "",
	};
}

export function folderBaseName(dirPath: string): string {
	const cleaned = dirPath.replace(/[\\/]+$/, "");
	const parts = cleaned.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 1] ?? "";
}

const WS_BADGE_CLASS =
	"inno-ws-badge inline-flex items-center min-h-[20px] [html[data-ui-scale=compact]_&]:min-h-[18px] px-1.5 rounded bg-inno-surface-muted text-inno-text-subtle text-inno-micro leading-[1.2] whitespace-nowrap";

export function WorkspaceGeneralSection({
	workspace,
	title,
	generatedReview,
	name,
	purpose,
	icon,
	iconAutoAssigned,
	locationMode,
	pickedDirectoryPath,
	copyFromExternal,
	pin,
	displayedLocationPath,
	canPickFolder,
	canOpenFolder,
	busy,
	nameInputRef,
	onUpdate,
	onClearError,
	onPickFolderForCreate,
	onPickFolderForRebind,
	onSwitchToManaged,
}: {
	workspace?: WorkspaceMeta;
	title: string;
	generatedReview: boolean;
	name: string;
	purpose: string;
	icon?: WorkspaceMeta["icon"];
	iconAutoAssigned: boolean;
	locationMode: LocationMode;
	pickedDirectoryPath?: string;
	copyFromExternal: boolean;
	pin: boolean;
	displayedLocationPath: string;
	canPickFolder: boolean;
	canOpenFolder: boolean;
	busy: boolean;
	nameInputRef: RefObject<HTMLInputElement | null>;
	onUpdate: (changes: Partial<WorkspaceConfigForm>) => void;
	onClearError: () => void;
	onPickFolderForCreate: () => void;
	onPickFolderForRebind: () => void;
	onSwitchToManaged: (change: PendingLocationChange) => void;
}) {
	const { t } = useTranslation();
	return (
		<div className="inno-ws-pane flex flex-col gap-4 min-w-0">
			<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
				<h3 className="text-lg font-semibold">{workspace ? title : t("workspace.navGeneral")}</h3>
				{generatedReview && (
					<span role="status" className="flex items-center gap-1 text-xs text-[var(--inno-accent)]">
						<Sparkles size={14} /><span>{t("home.reviewBannerTitle")}</span> · {t("home.reviewBannerBody")}
					</span>
				)}
			</div>
			<label className="inno-ws-field flex flex-col gap-1.5">
				<span className="text-sm font-medium text-[var(--inno-text)]">
					{t("home.name")}<span className="inno-ws-required text-inno-danger ms-0.5" aria-hidden="true">*</span>
				</span>
				<Input
					ref={nameInputRef}
					className="h-9 rounded-lg px-3 text-sm"
					value={name}
					maxLength={120}
					placeholder={t("home.namePlaceholder")}
					onChange={(event) => onUpdate({ name: event.target.value })}
					required
				/>
			</label>

			<label className="inno-ws-field flex flex-col gap-1.5">
				<span className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
					<span className="text-sm font-medium text-[var(--inno-text)]">{t("home.purpose")}</span>
					<span className="text-xs text-[var(--inno-text-subtle)]">{t("home.optional")}</span>
				</span>
				<Textarea
					className="resize-none rounded-lg px-3 py-2 text-sm"
					rows={2}
					maxLength={2000}
					placeholder={t("home.purposePlaceholder")}
					value={purpose}
					onChange={(event) => onUpdate({ purpose: event.target.value })}
				/>
			</label>

			<WorkspaceIconPicker
				value={icon}
				autoAssigned={iconAutoAssigned}
				disabled={busy}
				onChange={(next) => onUpdate({ icon: next, iconAutoAssigned: false })}
			/>

			{!workspace ? (
				<>
					<WorkspaceLocation
						mode={locationMode}
						name={name}
						path={pickedDirectoryPath}
						copyFromExternal={copyFromExternal}
						canPick={canPickFolder}
						disabled={busy}
						onChoose={onPickFolderForCreate}
						onModeChange={(mode) => { onClearError(); onUpdate({ locationMode: mode }); }}
					/>
					<label className="inno-ws-pin-label inline-flex items-center gap-2 text-inno-text-muted cursor-pointer select-none w-fit text-sm">
						<Checkbox checked={pin} onChange={(event) => onUpdate({ pin: event.target.checked })} />
						<span>{t("home.pin")}</span>
					</label>
				</>
			) : canPickFolder || canOpenFolder ? (
				<div className="inno-ws-field flex flex-col gap-1.5">
					<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
						<span className="text-sm font-medium">{t("workspace.locationTitle")}</span>
						<span className="text-xs text-[var(--inno-text-subtle)]">
							{locationMode === "external" ? t("workspace.locationBadgeExternal") : t("workspace.locationBadgeManaged")}
						</span>
					</div>
					<div className="inno-ws-location-summary flex items-center gap-3 min-h-[76px] rounded-xl border border-inno-border bg-inno-surface px-4 py-3 max-[641px]:flex-wrap max-[641px]:p-3">
						<WorkspaceIllustration kind={locationMode} selected={Boolean(displayedLocationPath)} />
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm font-medium text-[var(--inno-text)]">
								{folderBaseName(displayedLocationPath) || workspace.name}
							</div>
							<Tooltip label={displayedLocationPath} tier="passive" onlyWhenTruncated disabled={!displayedLocationPath}>
								<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
									{displayedLocationPath}
								</div>
							</Tooltip>
						</div>
						<div className="flex shrink-0 items-center gap-1.5 max-[641px]:flex-wrap max-[641px]:max-w-full">
							{canOpenFolder ? (
								<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => void getDesktopBridge()?.openWorkspaceFolder?.(workspace.id)}>
									<FolderOpen size={14} aria-hidden="true" />
									<span>{t("workspace.openFolder")}</span>
								</Button>
							) : null}
							{canPickFolder ? (
								<Button variant="secondary" size="xs" shape="pill" disabled={busy} onClick={onPickFolderForRebind}>
									{t("workspace.changeLocation")}
								</Button>
							) : null}
							{canPickFolder && locationMode === "external" ? (
								<Button variant="ghost" size="xs" shape="pill" disabled={busy} onClick={() => onSwitchToManaged({ kind: "managed" })}>
									{t("workspace.switchToManaged")}
								</Button>
							) : null}
						</div>
					</div>
				</div>
			) : null}
		</div>
	);
}

export function WorkspaceSkillDetailSection({
	detailSkillName,
	detailSkill,
	detailBody,
	isPrivate,
	isSelected,
	skillScope,
	displayCopies,
	language,
	importing,
	busy,
	onBack,
	onImport,
	onToggleSelected,
}: {
	detailSkillName: string;
	detailSkill: WorkspaceConfigSkill | null;
	detailBody: { status: "loading" | "ready" | "error"; content: string };
	isPrivate: boolean;
	isSelected: boolean;
	skillScope: WorkspaceSkillScope;
	displayCopies: SkillDisplayCopies;
	language: string;
	importing?: string;
	busy: boolean;
	onBack: () => void;
	onImport: (skill: WorkspaceConfigSkill) => void;
	onToggleSelected: () => void;
}) {
	const { t } = useTranslation();
	const displayCopy = displayCopies[detailSkillName];
	const friendlyName = getFriendlySkillName(detailSkillName, language, displayCopy);
	const friendlyDesc = getFriendlySkillDescription(detailSkillName, language, displayCopy) || detailSkill?.description || "";
	const isLibraryDetail = detailSkill?.status === "library";
	const isDisabledDetail = detailSkill?.status === "disabled";

	return (
		<div className="inno-ws-skill-detail flex flex-col gap-3.5 min-w-0">
			<div className="inno-ws-skill-detail-nav flex items-center -ms-2">
				<Button variant="ghost" size="xs" onClick={onBack}>
					<ArrowLeft size={14} />{t("workspace.backToSkills")}
				</Button>
			</div>

			<div className="inno-ws-skill-detail-head flex items-center gap-3.5 min-w-0">
				<SkillBadge name={detailSkillName} category={detailSkill?.category} size="lg" />
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<h3 className="text-base font-semibold text-[var(--inno-text)]">{friendlyName}</h3>
						{isPrivate ? <span className={cn(WS_BADGE_CLASS, "inno-ws-badge--accent bg-inno-accent-soft text-inno-accent font-medium text-xs")}>{t("home.privateSkill")}</span> : null}
						{isDisabledDetail ? <span className={cn(WS_BADGE_CLASS, "text-xs")}>{t("home.disabledSkill")}</span> : null}
					</div>
					<div className="mt-0.5 font-mono text-xs text-[var(--inno-text-subtle)]">{detailSkillName}</div>
				</div>
				{!isPrivate ? (
					isLibraryDetail ? (
						<Button
							variant="primary"
							size="xs"
							shape="pill"
							disabled={Boolean(importing) || busy}
							onClick={() => { if (detailSkill) onImport(detailSkill); }}
						>
							{importing === detailSkillName ? <Spinner size={13} /> : <><Plus size={13} />{t("home.importAction")}</>}
						</Button>
					) : skillScope === "selected" ? (
						<Button
							variant={isSelected ? "secondary" : "primary"}
							size="xs"
							shape="pill"
							disabled={isDisabledDetail || busy}
							onClick={onToggleSelected}
						>
							{isSelected ? t("workspace.skillRemoveFromWorkspace") : t("workspace.skillAddToWorkspace")}
						</Button>
					) : (
						<span className={cn(WS_BADGE_CLASS, "text-xs")}>{t("workspace.skillEnabledBadge")}</span>
					)
				) : null}
			</div>

			{friendlyDesc ? (
				<p className="text-sm leading-relaxed text-[var(--inno-text-muted)]">{friendlyDesc}</p>
			) : null}

			<div className="inno-ws-skill-detail-doc border-t border-inno-border pt-3 min-w-0">
				{detailBody.status === "loading" ? (
					<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-sm"><WorkingLogo className="mx-auto" /></div>
				) : detailBody.status === "error" ? (
					<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-xs">{t("workspace.skillDetailLoadError")}</div>
				) : detailBody.content ? (
					<pre className="inno-ws-skill-detail-pre m-0 whitespace-pre-wrap break-words font-[inherit] leading-[1.65] text-inno-text-muted text-xs">{detailBody.content}</pre>
				) : (
					<div className="inno-ws-skill-empty py-6 px-3 text-center text-inno-text-subtle text-xs">{t("workspace.skillDetailEmpty")}</div>
				)}
			</div>
		</div>
	);
}

export function WorkspaceSkillsSection({
	tabsId,
	canRecommendSkills,
	busy,
	skillScope,
	allSkills,
	skills,
	privateSkillNames,
	selectedPublicCount,
	hasRecommendations,
	activeFilter,
	query,
	catalogState,
	showInlineAi,
	inlineAiPrompt,
	inlineAiLoading,
	inlineAiInputRef,
	skillNames,
	suggestedSkills,
	alternativeSkillNames,
	displayCopies,
	language,
	importing,
	onShowInlineAiChange,
	onInlineAiPromptChange,
	onRunInlineAi,
	onStopGeneration,
	onScopeChange,
	onQueryChange,
	onFilterChange,
	onOpenSkillDetail,
	onImportSkill,
	onToggleSkill,
}: {
	tabsId: string;
	canRecommendSkills: boolean;
	busy: boolean;
	skillScope: WorkspaceSkillScope;
	allSkills: boolean;
	skills: WorkspaceConfigSkill[];
	privateSkillNames: string[];
	selectedPublicCount: number;
	hasRecommendations: boolean;
	activeFilter: SkillFilter;
	query: string;
	catalogState: "loading" | "complete" | "partial";
	showInlineAi: boolean;
	inlineAiPrompt: string;
	inlineAiLoading: boolean;
	inlineAiInputRef: RefObject<HTMLInputElement | null>;
	skillNames: string[];
	suggestedSkills: string[];
	alternativeSkillNames: string[];
	displayCopies: SkillDisplayCopies;
	language: string;
	importing?: string;
	onShowInlineAiChange: (show: boolean) => void;
	onInlineAiPromptChange: (value: string) => void;
	onRunInlineAi: () => void;
	onStopGeneration: () => void;
	onScopeChange: (scope: WorkspaceSkillScope) => void;
	onQueryChange: (value: string) => void;
	onFilterChange: (filter: SkillFilter) => void;
	onOpenSkillDetail: (name: string) => void;
	onImportSkill: (skill: WorkspaceConfigSkill) => void;
	onToggleSkill: (name: string) => void;
}) {
	const { t } = useTranslation();
	const privateSkillSet = new Set(privateSkillNames);
	// Recommendations used to send both scopes through the same checkbox list.
	// "All" follows enabled global skills, irrespective of the saved selection or AI filter.
	const catalog = skills.filter((skill) => !privateSkillSet.has(skill.name) && (!allSkills || skill.status === "ready"));
	const term = query.trim().toLowerCase();
	const matches = (key: string, skill?: WorkspaceConfigSkill) => {
		if (!term) return true;
		const copy = displayCopies[key];
		return [key, skill?.category, skill?.description, getFriendlySkillName(key, language, copy),
			getFriendlySkillDescription(key, language, copy)].some((text) => text?.toLowerCase().includes(term));
	};
	const visiblePrivate = privateSkillNames.filter((key) => matches(key));
	const visibleSkills = catalog.filter((skill) => {
		if (!allSkills) {
			if (activeFilter === "selected" && !skillNames.includes(skill.name)) return false;
			if (activeFilter === "recommended" && !suggestedSkills.includes(skill.name) && !alternativeSkillNames.includes(skill.name)) return false;
			if (activeFilter === "ready" && skill.status === "library") return false;
			if (activeFilter === "library" && skill.status !== "library") return false;
		}
		return matches(skill.name, skill);
	}).sort((a, b) => {
		// Keep item order stable when toggling checkboxes so rows never jump mid-click.
		const rank = (item: WorkspaceConfigSkill) => suggestedSkills.includes(item.name) ? 2 : alternativeSkillNames.includes(item.name) ? 1 : 0;
		return (!allSkills && rank(b) - rank(a)) || a.name.localeCompare(b.name);
	});

	const filters: SkillFilter[] = hasRecommendations
		? ["recommended", "all", "selected", "ready", "library"]
		: ["all", "selected", "ready", "library"];
	const skillFilterLabel = (tab: SkillFilter) => {
		if (tab === "recommended") return t("home.skillFilterRecommended");
		if (tab === "selected") return `${t("workspace.skillFilterSelected")} (${selectedPublicCount})`;
		if (tab === "ready") return t("home.skillFilterReady");
		if (tab === "library") return t("home.skillFilterLibrary");
		return t("home.skillFilterAll");
	};

	return (
		<div className="inno-ws-catalog grid min-w-0 grid-cols-[minmax(0,1fr)]">
			<div className="inno-ws-catalog-top sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)] gap-2 pt-5 pb-4 bg-inno-bg max-[641px]:py-3 max-[641px]:static [@media(max-height:580px)]:static">
				<div className="inno-ws-pane-header flex items-center justify-between gap-3 flex-wrap">
					<div className="flex items-center gap-2">
						<h3 className="text-lg font-semibold">{t("workspace.navSkills")}</h3>
						{canRecommendSkills && !showInlineAi && (
							<AIActionButton disabled={busy} onClick={() => onShowInlineAiChange(true)}>
								{t("home.aiRecommendSkills")}
							</AIActionButton>
						)}
					</div>
					<SegmentedControl<WorkspaceSkillScope>
						value={skillScope}
						disabled={busy}
						ariaLabel={t("home.skillScopeLabel")}
						onValueChange={onScopeChange}
						items={[
							{ value: "all", label: t("home.skillScopeAll") },
							{ value: "selected", label: t("home.skillScopeSelected") },
						]}
					/>
				</div>
				<p className="text-xs text-[var(--inno-text-subtle)]" role="status">
					{allSkills ? t("home.scopeAllHint", { count: catalog.length }) : t("home.scopeSelectedHint", { count: selectedPublicCount })}
					{privateSkillNames.length > 0 && t("home.scopePrivateHint", { count: privateSkillNames.length })}
				</p>
				{canRecommendSkills && showInlineAi && (
					<div className="inno-ws-ai-inline flex flex-col gap-2">
						<div className="inno-ws-ai-inline-row flex items-center gap-2 [&>.inno-ui-button]:flex-none">
							<Input
								ref={inlineAiInputRef}
								size="sm"
								aria-label={t("home.description")}
								placeholder={t("home.skillPrompt")}
								value={inlineAiPrompt}
								disabled={inlineAiLoading}
								onChange={(event) => onInlineAiPromptChange(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										onRunInlineAi();
									}
								}}
							/>
							{inlineAiLoading ? (
								<Button variant="secondary" size="xs" shape="pill" onClick={onStopGeneration}>{t("common.cancel")}</Button>
							) : (
								<>
									<AIActionButton disabled={!inlineAiPrompt.trim()} onClick={onRunInlineAi}>
										{t("home.aiRecommendAction")}
									</AIActionButton>
									<IconButton size="xs" aria-label={t("common.cancel")} onClick={() => onShowInlineAiChange(false)}><X size={14} /></IconButton>
								</>
							)}
						</div>
						{inlineAiLoading ? (
							<div className="flex items-center gap-2 text-xs text-[var(--inno-text-subtle)]" role="status">
								<WorkingLogo />
								<span>{t("home.aiRecommending")}</span>
							</div>
						) : null}
					</div>
				)}
				<div className="inno-ws-skill-controls flex items-center gap-2.5 flex-wrap">
					<ChoiceSearch className="flex-[1_1_200px] min-w-0" value={query} label={t("home.searchSkills")} onChange={onQueryChange} />
					{!allSkills && (
						<Tabs<SkillFilter>
							id={`${tabsId}-filter`}
							variant="pill"
							size="compact"
							className="inno-ws-filter-tabs flex items-center gap-1 flex-wrap"
							ariaLabel={t("home.skills")}
							value={activeFilter}
							onValueChange={onFilterChange}
							items={filters.map((value) => ({ value, label: skillFilterLabel(value) }))}
						/>
					)}
				</div>
			</div>
			{catalogState === "partial" && <p className="text-xs text-[var(--inno-warning)]">{t("home.partialSkills")}</p>}
			<div
				className={allSkills
					? "inno-ws-card-grid grid grid-cols-2 max-[641px]:grid-cols-[minmax(0,1fr)] content-start gap-2.5"
					: "inno-ws-selection-list grid grid-cols-[minmax(0,1fr)] gap-1.5"}
				role={allSkills ? undefined : "tabpanel"}
				id={`${tabsId}-filter-panel`}
				aria-labelledby={allSkills ? undefined : getTabTriggerId(`${tabsId}-filter`, activeFilter)}
			>
				{visiblePrivate.map((key) => (
					<SkillChoice
						key={key}
						name={key}
						status="private"
						busy={busy}
						importing={false}
						label={getFriendlySkillName(key, language, displayCopies[key])}
						description={t("workspace.skillEnabledBadge")}
						checked={false}
						onDetails={() => onOpenSkillDetail(key)}
					/>
				))}
				{visibleSkills.map((skill) => {
					const key = skill.name;
					const copy = displayCopies[key];
					const recommendation = suggestedSkills.includes(key) ? "recommended"
						: alternativeSkillNames.includes(key) ? "alternative" : undefined;
					return (
						<SkillChoice
							key={key}
							name={key}
							category={skill.category}
							status={skill.status}
							label={getFriendlySkillName(key, language, copy)}
							description={getFriendlySkillDescription(key, language, copy) || skill.description}
							recommendation={allSkills ? undefined : recommendation}
							checked={skillNames.includes(key)}
							busy={busy}
							importing={importing === key}
							onDetails={() => onOpenSkillDetail(key)}
							onImport={() => onImportSkill(skill)}
							onToggle={allSkills ? undefined : () => onToggleSkill(key)}
						/>
					);
				})}
				{!visibleSkills.length && (
					<div className="inno-ws-empty flex flex-col col-span-full gap-3 items-center justify-center py-8 px-3 text-inno-text-subtle text-inno-caption" role="status">
						{catalogState === "loading" ? <><WorkingLogo />{t("home.loadingSkills")}</>
							: !term && !allSkills && activeFilter === "selected" ? t("home.noneChecked")
							: allSkills && !term ? t("home.noneEnabled") : t("home.noMatchingSkills")}
					</div>
				)}
			</div>
		</div>
	);
}
