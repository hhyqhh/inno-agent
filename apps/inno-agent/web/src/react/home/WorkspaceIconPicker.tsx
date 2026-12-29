import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceIconId } from "../../api/workspaces.js";
import { cn } from "../ui/index.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";
import {
	CLASSIC_WORKSPACE_ICON_ORDER,
	NEW_WORKSPACE_ICON_ORDER,
	WORKSPACE_ICON_PRESETS,
} from "./workspace-icons.js";

export interface WorkspaceIconPickerProps {
	value?: WorkspaceIconId;
	autoAssigned?: boolean;
	disabled?: boolean;
	onChange: (icon: WorkspaceIconId) => void;
}

const COLLAPSED_COUNT = 4;

/** Always keep the active icon visible inside the 4-item collapsed preview row. */
function buildCollapsedIcons(value?: WorkspaceIconId): readonly WorkspaceIconId[] {
	const head = NEW_WORKSPACE_ICON_ORDER.slice(0, COLLAPSED_COUNT);
	if (!value || head.includes(value as (typeof head)[number])) return head;
	return [...NEW_WORKSPACE_ICON_ORDER.slice(0, COLLAPSED_COUNT - 1), value];
}

/** Folder-icon selector showing 4 icons by default with an expandable full library (new + classic icons). */
export function WorkspaceIconPicker({
	value,
	autoAssigned = false,
	disabled = false,
	onChange,
}: WorkspaceIconPickerProps) {
	const { t } = useTranslation();
	const [expanded, setExpanded] = useState(false);

	const renderTile = (id: WorkspaceIconId) => {
		const preset = WORKSPACE_ICON_PRESETS[id];
		const active = value === id;
		const label = t(preset.labelKey, preset.zhLabel);
		return (
			<button
				key={id}
				type="button"
				role="radio"
				aria-checked={active}
				aria-label={label}
				disabled={disabled}
				onClick={() => onChange(id)}
				className={cn(
					"relative flex h-[68px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border px-2 py-1.5 transition-colors focus-visible:outline-none focus-visible:shadow-inno-ring disabled:cursor-not-allowed disabled:opacity-60",
					active
						? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
						: "border-transparent bg-transparent text-inno-text-muted hover:bg-inno-surface-muted hover:text-inno-text",
				)}
			>
				<span className="flex h-[34px] items-center justify-center">
					<WorkspaceFolderIcon variant="layered" size={32} icon={id} />
				</span>
				<span className={cn("text-xs leading-none", active && "font-medium")}>{label}</span>
				{active ? (
					<span
						aria-hidden="true"
						className="absolute top-1.5 right-1.5 grid h-4 w-4 place-items-center rounded-full bg-inno-accent text-inno-bg"
					>
						<Check size={10} strokeWidth={2.75} />
					</span>
				) : null}
			</button>
		);
	};

	return (
		<div className="inno-ws-field flex flex-col gap-1.5">
			<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
				<span className="text-sm font-medium text-[var(--inno-text)]">{t("workspace.iconTitle")}</span>
				<div className="flex items-center gap-2">
					{autoAssigned ? (
						<span className="text-xs text-[var(--inno-text-subtle)]">
							{value ? t("workspace.iconAutoAssigned") : t("workspace.iconKeepingOriginal")}
						</span>
					) : null}
					<button
						type="button"
						aria-expanded={expanded}
						disabled={disabled}
						onClick={() => setExpanded((current) => !current)}
						className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border-0 bg-transparent px-2 py-0.5 text-xs font-medium text-inno-text-muted transition-colors hover:bg-inno-surface-muted hover:text-inno-text disabled:cursor-not-allowed disabled:opacity-60"
					>
						<span>{expanded ? t("workspace.iconLess") : t("workspace.iconMore")}</span>
						<ChevronDown
							size={13}
							aria-hidden="true"
							className={cn("transition-transform duration-[var(--inno-dur-ui)] ease-inno-out", expanded && "rotate-180")}
						/>
					</button>
				</div>
			</div>

			<div role="radiogroup" aria-label={t("workspace.iconTitle")} className="flex flex-col gap-2">
				<div className="grid grid-cols-4 gap-2 max-[480px]:grid-cols-2">
					{(expanded ? NEW_WORKSPACE_ICON_ORDER : buildCollapsedIcons(value)).map(renderTile)}
				</div>
				{expanded ? (
					<div className="flex flex-col gap-1.5 border-t border-inno-border pt-2">
						<span className="px-1 text-xs text-[var(--inno-text-subtle)]">{t("workspace.iconClassicGroup")}</span>
						<div className="grid grid-cols-4 gap-2 max-[480px]:grid-cols-2">
							{CLASSIC_WORKSPACE_ICON_ORDER.map(renderTile)}
						</div>
					</div>
				) : null}
			</div>
		</div>
	);
}
