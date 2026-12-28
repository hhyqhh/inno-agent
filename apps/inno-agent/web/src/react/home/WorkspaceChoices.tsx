import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Info, Link2, Lock, Plus, Search, X } from "lucide-react";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import { Button, Checkbox, cn, IconButton, Input, SegmentedControl, Spinner, Tooltip } from "../ui/index.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";

export function ChoiceSearch({ value, onChange, label, className }: {
	value: string;
	onChange: (query: string) => void;
	label: string;
	className?: string;
}) {
	const { t } = useTranslation();
	const input = useRef<HTMLInputElement>(null);
	return (
		<div className={cn("inno-ws-search-wrap relative flex items-center", className)}>
			<Search size={15} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
			<Input ref={input} hasLeadingAdornment hasTrailingAdornment={!!value} placeholder={label} aria-label={label}
				value={value} onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
			{value && <IconButton size="compact" className="inno-ws-search-clear absolute end-1.5" aria-label={t("home.clearSearch")}
				onClick={() => { onChange(""); input.current?.focus(); }}><X size={14} /></IconButton>}
		</div>
	);
}

export function SkillChoice({ name, label, description, category, status, recommendation, checked, busy, importing, onDetails, onImport, onToggle }: {
	name: string;
	label: string;
	description: string;
	category?: string;
	status: "ready" | "library" | "disabled" | "private";
	recommendation?: "recommended" | "alternative";
	checked: boolean;
	busy: boolean;
	importing: boolean;
	onDetails: () => void;
	onImport?: () => void;
	onToggle?: () => void;
}) {
	const { t } = useTranslation();
	const details = `${t("workspace.skillDetail")} ${label}`;
	const disabled = status === "disabled";
	const selectable = !!onToggle && status !== "library" && status !== "private";
	const badge = status === "private" ? t("home.privateSkill") : disabled ? t("home.disabledSkill")
		: recommendation === "recommended" ? t("home.recommended")
			: recommendation === "alternative" ? t("home.alternativeSkill") : null;
	const isRowItem = Boolean(onToggle);
	const body = <>
		{status === "private" ? <span className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--inno-text-muted)]" aria-hidden="true"><Lock size={18} /></span> : <SkillBadge name={name} category={category} size="sm" />}
		<span className="inno-ws-choice-copy flex flex-col min-w-0 flex-1 gap-[3px] text-inno-text">
			<span className={cn("flex min-w-0 items-center gap-2", isRowItem && "max-[641px]:flex-wrap max-[641px]:gap-1")}>
				<Tooltip label={label} onlyWhenTruncated><span className="truncate text-sm font-medium">{label}</span></Tooltip>
				{badge && <span className={cn(
					"inno-ws-badge shrink-0 inline-flex items-center min-h-[20px] [html[data-ui-scale=compact]_&]:min-h-[18px] px-1.5 rounded bg-inno-surface-muted text-inno-text-subtle text-inno-micro leading-[1.2] whitespace-nowrap",
					recommendation === "recommended" && !disabled && "inno-ws-badge--accent bg-inno-accent-soft text-inno-accent font-medium",
				)}>{badge}</span>}
			</span>
			{description && <span className={cn(
				"inno-ws-choice-desc text-xs text-inno-text-subtle font-normal overflow-hidden [overflow-wrap:anywhere] leading-normal",
				isRowItem ? "line-clamp-1 max-[641px]:line-clamp-2" : "line-clamp-2",
			)}>{description}</span>}
		</span>
	</>;
	if (!onToggle) {
		return (
			<Button variant="secondary" aria-label={details} onClick={onDetails}>
				<span className="inno-ws-skill-summary flex min-w-0 w-full gap-3 items-center text-start whitespace-normal leading-[1.4] py-3 min-h-[80px] [.inno-ws-selection-list_&]:min-h-[56px]">{body}<ChevronRight className="shrink-0" size={15} /></span>
			</Button>
		);
	}
	const isChecked = selectable && checked;
	return (
		<div
			className={cn(
				"inno-ws-skill-item flex items-center gap-2 max-[641px]:gap-1.5 min-w-0 px-3 max-[641px]:px-2 border rounded-xl transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-inno-out",
				isChecked
					? "bg-[color-mix(in_srgb,var(--inno-accent)_6%,var(--inno-background))] border-[color-mix(in_srgb,var(--inno-accent)_35%,var(--inno-border))]"
					: "border-inno-border bg-inno-surface hover:bg-inno-surface-raised hover:border-inno-border-strong",
			)}
			data-checked={isChecked}
		>
			{selectable ? (
				<label className={cn(
					"inno-ws-skill-choice flex flex-1 min-w-0 w-full min-h-[64px] gap-3 max-[641px]:gap-1.5 items-center text-start whitespace-normal leading-[1.4] py-2.5",
					disabled || busy ? "cursor-default" : "cursor-pointer",
				)}>
					<Checkbox checked={checked} disabled={disabled || busy}
						aria-label={recommendation === "alternative" ? `${name} ${t("home.alternativeSkill")}` : name}
						onChange={onToggle} />
					{body}
				</label>
			) : <div className="inno-ws-skill-choice flex flex-1 min-w-0 w-full min-h-[64px] gap-3 max-[641px]:gap-1.5 items-center text-start whitespace-normal leading-[1.4] py-2.5">{body}</div>}
			{status === "library" && <Button size="xs" shape="pill" disabled={busy} onClick={onImport}
				aria-label={t("home.importSkill", { name })}>
				{importing ? <Spinner size={13} /> : <><Plus size={13} />{t("home.importAction")}</>}
			</Button>}
			<IconButton size="xs" aria-label={details} title={t("workspace.skillDetail")} onClick={onDetails}>
				<Info size={16} />
			</IconButton>
		</div>
	);
}

export function WorkspaceLinks({ workspaces, selected, onToggle }: {
	workspaces: WorkspaceMeta[];
	selected: string[];
	onToggle: (id: string) => void;
}) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<"all" | "linked">("all");
	const term = query.trim().toLowerCase();
	const linked = new Set(selected);
	const visible = workspaces.filter((item) => (filter === "all" || linked.has(item.id))
		&& `${item.name} ${item.purpose ?? ""}`.toLowerCase().includes(term));
	return (
		<div className="inno-ws-catalog grid min-w-0 grid-cols-[minmax(0,1fr)]">
			<div className="inno-ws-catalog-top sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)] gap-2 pt-5 pb-4 bg-inno-bg max-[641px]:py-3 max-[641px]:static [@media(max-height:580px)]:static">
				<div className="inno-ws-pane-header flex items-center justify-between gap-3 flex-wrap">
					<h3 className="text-lg font-semibold">{t("workspace.navLinks")}</h3>
					{workspaces.length > 0 && <SegmentedControl<"all" | "linked"> ariaLabel={t("workspace.navLinks")}
						value={filter} onValueChange={setFilter} items={[
							{ value: "all", label: t("home.skillFilterAll") },
							{ value: "linked", label: t("home.linkedCount", { count: linked.size }) },
						]} />}
				</div>
				<p className="text-xs text-[var(--inno-text-subtle)]">{t("home.linksHint")}</p>
				{workspaces.length > 0 && <ChoiceSearch label={t("workspace.searchPlaceholder")} value={query} onChange={setQuery} />}
			</div>
			{visible.length ? (
				<div className="inno-ws-card-grid grid grid-cols-2 max-[641px]:grid-cols-[minmax(0,1fr)] content-start gap-2.5">
					{visible.map((item) => {
						const isLinked = linked.has(item.id);
						return (
							<label
								key={item.id}
								className={cn(
									"inno-ws-link-card flex flex-col cursor-pointer gap-2 px-4 py-3.5 min-h-[100px] max-[641px]:min-h-0 min-w-0 border rounded-xl transition-[background-color,border-color] duration-[var(--inno-dur-ui)] ease-inno-out",
									isLinked
										? "bg-[color-mix(in_srgb,var(--inno-accent)_6%,var(--inno-background))] border-[color-mix(in_srgb,var(--inno-accent)_35%,var(--inno-border))]"
										: "border-inno-border bg-inno-surface hover:bg-inno-surface-raised hover:border-inno-border-strong",
								)}
							>
								<span className="flex min-w-0 items-center gap-2">
									<WorkspaceFolderIcon size={24} />
									<Tooltip label={item.name} onlyWhenTruncated>
										<span className="truncate text-sm font-semibold">{item.name}</span>
									</Tooltip>
									<Checkbox className="ml-auto" aria-label={item.name} checked={isLinked} onChange={() => onToggle(item.id)} />
								</span>
								<span className="inno-ws-link-purpose text-xs text-inno-text-subtle font-normal overflow-hidden [overflow-wrap:anywhere] leading-normal line-clamp-2">
									{item.purpose?.trim() || (item.sessionIds?.length ? t("home.sessionCount", { count: item.sessionIds.length }) : t("home.noPurpose"))}
								</span>
							</label>
						);
					})}
				</div>
			) : (
				<div className="inno-ws-empty flex flex-col col-span-full gap-3 items-center justify-center py-8 px-3 text-inno-text-subtle text-inno-caption" role="status">
					<Link2 size={24} />
					{!workspaces.length ? t("workspace.linksEmpty") : term ? t("workspace.noResults") : t("home.noLinked")}
					{workspaces.length > 0 && <Button size="xs" shape="pill" onClick={() => { setFilter("all"); setQuery(""); }}>{t("home.showWorkspaces")}</Button>}
				</div>
			)}
		</div>
	);
}
