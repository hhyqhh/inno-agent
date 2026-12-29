import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Info, Link2, Lock, Plus, Search, X } from "lucide-react";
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
		<div
			className={cn(
				"inno-ws-search-wrap flex h-[34px] items-center gap-2 rounded-full border border-inno-border/75 bg-inno-surface-muted/75 px-3 text-inno-text-subtle transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out hover:border-inno-border-strong focus-within:border-inno-border-strong focus-within:bg-inno-surface focus-within:shadow-[0_1px_4px_color-mix(in_srgb,var(--inno-text)_6%,transparent)]",
				className,
			)}
		>
			<Search size={14} className="shrink-0 text-inno-text-subtle" aria-hidden="true" />
			<Input
				ref={input}
				variant="bare"
				size="sm"
				className="flex-1 text-inno-caption"
				placeholder={label}
				aria-label={label}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
			/>
			{value && (
				<IconButton
					size="compact"
					shape="pill"
					className="inno-ws-search-clear -mr-1 shrink-0"
					aria-label={t("home.clearSearch")}
					onClick={() => { onChange(""); input.current?.focus(); }}
				>
					<X size={13} />
				</IconButton>
			)}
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

export function LinkedWorkspacesSummary({ workspaces, selected, disabled, onToggle, onClear }: {
	workspaces: WorkspaceMeta[];
	selected: string[];
	disabled?: boolean;
	onToggle: (id: string) => void;
	onClear: () => void;
}) {
	const { t } = useTranslation();
	const linkedWorkspaces = workspaces.filter((item) => selected.includes(item.id));
	if (!linkedWorkspaces.length) return null;
	return (
		<div className="flex min-w-0 items-center gap-2.5 text-xs text-inno-text-subtle">
			<div className="flex items-center max-[641px]:hidden">
				{linkedWorkspaces.slice(0, 3).map((item, index) => (
					<Tooltip key={item.id} label={t("home.deselectCard", { label: item.name })}>
						<button
							type="button"
							disabled={disabled}
							aria-label={t("home.deselectCard", { label: item.name })}
							onClick={() => onToggle(item.id)}
							className={cn(
								"grid h-7 w-7 cursor-pointer place-items-center rounded-lg bg-inno-surface shadow-[var(--inno-settings-control-shadow)] ring-2 ring-inno-bg transition-transform duration-[var(--inno-dur-fast)] hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-60",
								index > 0 && "-ml-1.5",
							)}
						>
							<WorkspaceFolderIcon
								variant="layered"
								size={15}
								icon={item.icon}
								toneKey={item.id}
								label={item.name}
								skills={[...(item.skillNames ?? []), ...(item.privateSkillNames ?? [])]}
							/>
						</button>
					</Tooltip>
				))}
			</div>
			<span className="truncate font-medium text-inno-text-muted">{t("home.linkCount", { count: linkedWorkspaces.length })}</span>
			<Button variant="ghost" size="compact" disabled={disabled} onClick={onClear}>
				{t("home.clearSelected")}
			</Button>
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

	const formatMeta = (item: WorkspaceMeta) => {
		const parts: string[] = [];
		if (item.sessionIds?.length) parts.push(t("home.sessionCount", { count: item.sessionIds.length }));
		if (item.privateSkillNames?.length) parts.push(t("home.privateSkillCount", { count: item.privateSkillNames.length }));
		return parts.length ? parts.join(" · ") : t("home.noPurpose");
	};

	return (
		<div className="inno-ws-catalog grid min-w-0 grid-cols-[minmax(0,1fr)]">
			<div className="inno-ws-catalog-top sticky top-0 z-[1] grid grid-cols-[minmax(0,1fr)] gap-3 bg-inno-bg pt-4 pb-3.5 max-[641px]:static max-[641px]:py-3 [@media(max-height:580px)]:static">
				<div className="inno-ws-pane-header flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 flex-1 space-y-0.5">
						<h3 className="text-lg font-semibold tracking-tight text-inno-text">{t("workspace.navLinks")}</h3>
						<p className="text-xs leading-normal text-inno-text-subtle">{t("home.linksHint")}</p>
					</div>
					{workspaces.length > 0 && (
						<SegmentedControl<"all" | "linked">
							ariaLabel={t("workspace.navLinks")}
							size="compact"
							value={filter}
							onValueChange={setFilter}
							items={[
								{ value: "all", label: t("home.skillFilterAll") },
								{ value: "linked", label: t("home.linkedCount", { count: linked.size }) },
							]}
						/>
					)}
				</div>
				{workspaces.length > 0 && (
					<ChoiceSearch label={t("workspace.searchPlaceholder")} value={query} onChange={setQuery} />
				)}
			</div>
			{visible.length ? (
				<div className="inno-ws-card-grid grid grid-cols-2 content-start gap-2.5 pb-1 max-[641px]:grid-cols-[minmax(0,1fr)]">
					{visible.map((item) => {
						const isLinked = linked.has(item.id);
						const skills = [...(item.skillNames ?? []), ...(item.privateSkillNames ?? [])];
						return (
							<label
								key={item.id}
								data-checked={isLinked}
								className={cn(
									"inno-ws-link-card group/link relative flex min-h-[78px] min-w-0 cursor-pointer select-none items-start gap-3 rounded-xl border px-3.5 py-3 max-[641px]:min-h-0",
									"transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out",
									"has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-1 has-[input:focus-visible]:outline-inno-accent",
									isLinked
										? "border-[color-mix(in_srgb,var(--inno-accent)_48%,var(--inno-border))] bg-[color-mix(in_srgb,var(--inno-accent)_5.5%,var(--inno-surface))] shadow-[inset_0_0_0_0.5px_color-mix(in_srgb,var(--inno-accent)_26%,transparent)]"
										: "border-inno-border bg-inno-surface hover:border-inno-border-strong hover:bg-inno-surface-raised hover:shadow-[0_2px_10px_color-mix(in_srgb,var(--inno-text)_5%,transparent)]",
								)}
							>
								<span className="sr-only">
									<Checkbox aria-label={item.name} checked={isLinked} onChange={() => onToggle(item.id)} />
								</span>
								<span className="flex shrink-0 items-center justify-center pt-0.5" aria-hidden="true">
									<WorkspaceFolderIcon
										variant="layered"
										size={28}
										icon={item.icon}
										toneKey={item.id}
										label={item.name}
										skills={skills}
										className="motion-safe:group-hover/link:-translate-y-px"
									/>
								</span>
								<span className="flex min-w-0 flex-1 flex-col gap-1">
									<Tooltip label={item.name} onlyWhenTruncated>
										<span className="truncate text-sm font-semibold leading-snug text-inno-text">{item.name}</span>
									</Tooltip>
									<span className="inno-ws-link-purpose line-clamp-2 overflow-hidden text-xs font-normal leading-[1.45] text-inno-text-subtle [overflow-wrap:anywhere]">
										{item.purpose?.trim() || formatMeta(item)}
									</span>
								</span>
								<span
									aria-hidden="true"
									className={cn(
										"mt-0.5 inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border transition-[background-color,border-color,color] duration-[var(--inno-dur-fast)] ease-inno-out",
										isLinked
											? "border-transparent bg-inno-accent text-inno-bg"
											: "border-inno-border-strong bg-inno-surface text-transparent group-hover/link:border-inno-text-subtle",
									)}
								>
									{isLinked ? <Check size={11} strokeWidth={2.75} /> : null}
								</span>
							</label>
						);
					})}
				</div>
			) : (
				<div className="inno-ws-empty col-span-full flex flex-col items-center justify-center gap-3 px-3 py-10 text-inno-caption text-inno-text-subtle" role="status">
					<span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-inno-surface-muted text-inno-text-subtle" aria-hidden="true">
						<Link2 size={20} />
					</span>
					<span>{!workspaces.length ? t("workspace.linksEmpty") : term ? t("workspace.noResults") : t("home.noLinked")}</span>
					{workspaces.length > 0 && (
						<Button variant="secondary" size="xs" shape="pill" onClick={() => { setFilter("all"); setQuery(""); }}>
							{t("home.showWorkspaces")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
