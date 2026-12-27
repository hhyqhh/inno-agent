import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Info, Link2, Lock, Plus, Search, X } from "lucide-react";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { SkillBadge } from "../skills/SkillGlyph.js";
import { Button, Checkbox, IconButton, Input, SegmentedControl, Spinner, Tooltip } from "../ui/index.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";

export function ChoiceSearch({ value, onChange, label }: {
	value: string;
	onChange: (query: string) => void;
	label: string;
}) {
	const { t } = useTranslation();
	const input = useRef<HTMLInputElement>(null);
	return (
		<div className="inno-ws-search-wrap">
			<Search size={15} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
			<Input ref={input} hasLeadingAdornment hasTrailingAdornment={!!value} placeholder={label} aria-label={label}
				value={value} onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
			{value && <IconButton size="compact" className="inno-ws-search-clear" aria-label={t("home.clearSearch")}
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
	const body = <>
		{status === "private" ? <Lock size={18} className="shrink-0" /> : <SkillBadge name={name} category={category} size="sm" />}
		<span className="inno-ws-choice-copy">
			<span className="flex min-w-0 items-center gap-2">
				<Tooltip label={label} onlyWhenTruncated><span className="truncate text-sm font-medium">{label}</span></Tooltip>
				{badge && <span className={`inno-ws-badge shrink-0${recommendation === "recommended" && !disabled ? " inno-ws-badge--accent" : ""}`}>{badge}</span>}
			</span>
			{description && <span className="inno-ws-choice-desc text-xs">{description}</span>}
		</span>
	</>;
	if (!onToggle) {
		return (
			<Button variant="secondary" aria-label={details} onClick={onDetails}>
				<span className="inno-ws-skill-summary">{body}<ChevronRight className="shrink-0" size={15} /></span>
			</Button>
		);
	}
	return (
		<div className="inno-ws-skill-item" data-checked={selectable && checked}>
			{selectable ? (
				<label className="inno-ws-skill-choice">
					<Checkbox checked={checked} disabled={disabled || busy}
						aria-label={recommendation === "alternative" ? `${name} ${t("home.alternativeSkill")}` : name}
						onChange={onToggle} />
					{body}
				</label>
			) : <div className="inno-ws-skill-choice">{body}</div>}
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
		<div className="inno-ws-catalog">
			<div className="inno-ws-catalog-top">
				<div className="inno-ws-pane-header">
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
				<div className="inno-ws-card-grid">
					{visible.map((item) => (
						<label key={item.id} className="inno-ws-link-card">
							<span className="flex min-w-0 items-center gap-2">
								<WorkspaceFolderIcon size={24} />
								<Tooltip label={item.name} onlyWhenTruncated>
									<span className="truncate text-sm font-semibold">{item.name}</span>
								</Tooltip>
								<Checkbox className="ml-auto" aria-label={item.name} checked={linked.has(item.id)} onChange={() => onToggle(item.id)} />
							</span>
							<span className="inno-ws-link-purpose text-xs">
								{item.purpose?.trim() || (item.sessionIds?.length ? t("home.sessionCount", { count: item.sessionIds.length }) : t("home.noPurpose"))}
							</span>
						</label>
					))}
				</div>
			) : (
				<div className="inno-ws-empty" role="status">
					<Link2 size={24} />
					{!workspaces.length ? t("workspace.linksEmpty") : term ? t("workspace.noResults") : t("home.noLinked")}
					{workspaces.length > 0 && <Button size="xs" shape="pill" onClick={() => { setFilter("all"); setQuery(""); }}>{t("home.showWorkspaces")}</Button>}
				</div>
			)}
		</div>
	);
}
