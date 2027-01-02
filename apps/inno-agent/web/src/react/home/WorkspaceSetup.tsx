import { useId } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { Check, ChevronRight, Layers, Link2, Plus, Sparkles } from "lucide-react";
import { Button, cn, Dialog, SegmentedControl, Tabs, useUITransition } from "../ui/index.js";
import type { WorkspaceIconId, WorkspaceMeta } from "../../api/workspaces.js";
import { LinkedWorkspacesSummary } from "./WorkspaceChoices.js";
import { WorkspaceFolderIcon } from "./WorkspaceFolderIcon.js";

export const workspaceSteps = ["general", "skills", "links"] as const;
export type WorkspaceStep = typeof workspaceSteps[number];
export type LocationMode = "managed" | "external";

/** Share the same folder silhouette across the prompt, stepper and location preview. */
export function WorkspaceIllustration({ kind = "hero", selected = false }: {
	kind?: "hero" | "mini" | LocationMode;
	selected?: boolean;
}) {
	const id = useId();
	const transition = useUITransition("modal");
	const hero = kind === "hero";
	const local = kind === "external";
	const Badge = local ? (selected ? Check : Plus) : Sparkles;
	return (
		<svg
			className={cn(
				"inno-ws-art flex-none overflow-visible",
				`is-${kind}`,
				kind === "hero"
					? "w-[min(31%,184px)]"
					: kind === "mini"
						? "w-[38px]"
						: "w-[56px] max-[641px]:w-10",
				local ? "text-[var(--inno-art-gold)]" : "text-[var(--inno-brand-1)]",
			)}
			viewBox={hero ? "0 0 220 132" : "39 5 150 125"}
			fill="none"
			aria-hidden="true"
		>
			<defs>
				<linearGradient id={id} x1="0" y1="0" x2=".5" y2="1">
					<stop stopColor="color-mix(in srgb, currentColor 48%, var(--color-white))" />
					<stop offset="1" stopColor="currentColor" />
				</linearGradient>
			</defs>
			{hero && <>
				<path d="M7 93C29 121 83 94 49 84C23 77 33 121 111 111Q184 104 202 49" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 5" opacity=".55" />
				<ellipse cx="116" cy="117" rx="52" ry="4" fill="currentColor" opacity=".13" />
				<motion.g initial={{ scale: .65, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={transition}>
					<path d="M172 12Q174 26 187 28Q174 30 172 45Q170 30 157 28Q170 26 172 12M191 7Q192 14 198 15Q192 16 191 23Q190 16 184 15Q190 14 191 7" fill="var(--inno-art-gold)" />
					<path d="M39 39Q40 49 49 50Q40 51 39 61Q38 51 29 50Q38 49 39 39" fill="currentColor" />
				</motion.g>
			</>}
			<g transform={hero ? "rotate(-8 110 70)" : "translate(-4 0)"}>
				<path d="M53 43Q53 34 62 34H90Q95 34 100 40L105 45H158Q167 45 167 54V99Q167 110 156 110H64Q53 110 53 99Z" fill="color-mix(in srgb, currentColor 78%, var(--inno-text))" />
				<motion.g key={kind} initial={{ y: 15 }} animate={{ y: 0 }} transition={transition}>
					<rect x="80" y="37" width="76" height="58" rx="6" fill="var(--inno-accent-soft)" transform="rotate(17 118 67)" />
					<g transform="rotate(-7 106 56)">
						<rect x="72" y="24" width="73" height="68" rx="7" fill="var(--color-white)" stroke="var(--inno-border)" />
						<path d="M82 36H106M82 42H126" stroke="currentColor" opacity=".32" strokeWidth="3" strokeLinecap="round" />
					</g>
				</motion.g>
				<motion.g animate={{ skewX: local || hero ? -9 : 0 }} transition={transition} style={{ originY: 1 }}>
					<path d="M53 99V64Q53 55 62 55H108L116 50Q119 48 124 48H158Q167 48 167 57V99Q167 110 156 110H64Q53 110 53 99Z" fill={`url(#${id})`} />
					{(hero || kind === "mini") && <path d="M97 77V81M123 77V81M105 83Q110 90 115 83" stroke="var(--color-white)" strokeWidth="4" strokeLinecap="round" />}
				</motion.g>
			</g>
			{!hero && kind !== "mini" && <g>
				<circle cx="150" cy="98" r="23" fill="var(--inno-surface)" />
				<Badge x="135" y="83" size={30} strokeWidth={2.5} />
			</g>}
		</svg>
	);
}

export function WorkspaceStepNav({ id, section, editing, disabled, name, icon, toneKey, skillsList, ready, skills, links, onChange }: {
	id: string;
	section: WorkspaceStep;
	editing: boolean;
	disabled: boolean;
	name: string;
	icon?: WorkspaceIconId;
	toneKey?: string;
	skillsList?: readonly string[];
	ready: boolean;
	skills: string;
	links: number;
	onChange: (section: WorkspaceStep) => void;
}) {
	const { t } = useTranslation();
	const transition = useUITransition("ui");
	const activeIndex = Math.max(0, workspaceSteps.indexOf(section));
	const labels = [t("workspace.navGeneral"), t("workspace.navSkills"), t("workspace.navLinks")];
	const hints = [name.trim() || t("workspace.namePending"), skills, links ? t("home.linkCount", { count: links }) : t("home.optional")];
	const complete = [ready, section === "links", links > 0];
	return (
		<motion.div className="inno-ws-steps-wrap relative isolate flex-1 min-w-0 [&>.inno-ui-tabs--steps]:relative [&>.inno-ui-tabs--steps]:z-[1]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ ...transition, ease: [0.23, 1, 0.32, 1] }}>
			{/* Keep the sliding highlight behind all tab triggers so cross-step
			    glides never paint over intermediate labels inside a later tab. */}
			<span
				aria-hidden="true"
				className="inno-ws-highlight absolute inset-y-0 left-0 z-0 rounded-xl bg-inno-accent-soft shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--inno-accent)_16%,transparent)] pointer-events-none transition-transform duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none"
				style={{
					width: `calc(100% / ${workspaceSteps.length})`,
					transform: `translateX(${activeIndex * 100}%)`,
				}}
			/>
			<Tabs<WorkspaceStep>
				id={id}
				ariaLabel={editing ? t("home.editWorkspace") : t("workspace.newWorkspace")}
				variant="steps"
				value={section}
				onValueChange={onChange}
				items={workspaceSteps.map((step, index) => {
					const active = step === section;
					return {
						value: step,
						disabled,
						ariaLabel: labels[index],
						label: <>
							{!editing && <span className={cn(
								"inno-ws-number grid place-items-center flex-none w-6 h-6 rounded-full text-inno-caption font-semibold transition-[background] duration-[var(--inno-dur-ui)] ease-inno-out",
								active ? "bg-inno-accent text-inno-bg" : "bg-inno-surface-muted",
							)} aria-hidden="true">
								{!active && complete[index] ? <Check size={14} /> : index + 1}
							</span>}
							<span className="inno-ws-caption grid grid-cols-[minmax(0,1fr)] gap-1 text-start font-semibold min-w-0 [overflow-wrap:anywhere] max-[641px]:text-center max-[641px]:text-xs">
								<span>{labels[index]}</span>
								<span className="inno-ws-hint max-w-[96px] overflow-hidden whitespace-nowrap text-ellipsis text-inno-micro font-normal max-[641px]:hidden">{hints[index]}</span>
							</span>
							<span className="inno-ws-step-art flex-none transition-transform duration-[var(--inno-dur-ui)] ease-inno-out motion-reduce:transition-none max-[641px]:hidden">
								{step === "general" ? <WorkspaceFolderIcon variant="layered" size={28} icon={icon} toneKey={toneKey} label={name} skills={skillsList} /> : step === "skills"
									? <Layers size={28} color="var(--inno-brand-2)" /> : <Link2 size={28} color="var(--inno-art-mint)" />}
							</span>
						</>,
					};
				})}
			/>
		</motion.div>
	);
}

export function WorkspaceLocation({ mode, name, path, copyFromExternal = false, canPick, disabled, onModeChange, onChoose }: {
	mode: LocationMode;
	name: string;
	path?: string;
	copyFromExternal?: boolean;
	canPick: boolean;
	disabled: boolean;
	onModeChange: (mode: LocationMode) => void;
	onChoose: () => void;
}) {
	const { t } = useTranslation();
	const transition = useUITransition("modal");
	const local = mode === "external";
	const showCopy = local && Boolean(path) && copyFromExternal;
	return (
		<div className="inno-ws-field flex flex-col gap-1.5">
			<div className="inno-ws-field-header flex items-center justify-between gap-2 flex-wrap">
				<span className="text-sm font-medium">{t("workspace.locationTitle")}</span>
				{canPick ? <SegmentedControl<LocationMode>
					ariaLabel={t("workspace.locationTitle")} value={mode} onValueChange={onModeChange} disabled={disabled}
					items={[
						{ value: "managed", label: t("workspace.locationModeManaged") },
						{ value: "external", label: t("workspace.locationModeExternal") },
					]}
				/> : <span className="text-xs text-[var(--inno-text-subtle)]">{t("workspace.locationModeManaged")}</span>}
			</div>
			<div
				className="inno-ws-location [--folder-color:var(--inno-brand-1)] data-[mode=external]:[--folder-color:var(--inno-art-gold)] flex items-center gap-3 min-h-[84px] border border-inno-border rounded-xl px-4 py-3 [background:linear-gradient(108deg,color-mix(in_srgb,var(--folder-color)_10%,var(--inno-background)),var(--inno-surface-raised)_75%)] [&>.inno-ui-button]:flex-none max-[641px]:grid max-[641px]:grid-cols-[auto_minmax(0,1fr)] max-[641px]:p-3 max-[641px]:[&>.inno-ui-button]:col-span-full"
				data-mode={showCopy ? "managed" : mode}
			>
				<WorkspaceIllustration kind={showCopy ? "managed" : mode} selected={!!path} />
				<motion.div key={`${mode}-${showCopy ? "copy" : "bind"}`} initial={{ opacity: 0, x: local ? 12 : -12 }} animate={{ opacity: 1, x: 0 }}
					transition={transition} className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5 text-sm font-medium [overflow-wrap:anywhere]">
						{local ? (
							<>
								<span>{path || t("workspace.locationUnselected")}</span>
								{showCopy && (
									<span className="inline-flex min-h-[20px] shrink-0 items-center rounded bg-inno-accent-soft px-1.5 text-inno-micro font-medium text-inno-accent">
										{t("workspace.locationModeCopy")}
									</span>
								)}
							</>
						) : <>
							<span className="shrink-0 text-[var(--inno-text-muted)]">Inno Agent</span>
							<ChevronRight className="shrink-0" size={14} />
							<span>{name.trim() || t("workspace.newWorkspace")}</span>
						</>}
					</div>
					<p className="mt-1 text-xs text-[var(--inno-text-subtle)]">
						{showCopy ? t("workspace.locationCopyHint") : local ? t("workspace.locationExternalHint") : t("workspace.locationManagedHint")}
					</p>
				</motion.div>
				{local && <Button variant="secondary" shape="pill" disabled={disabled} onClick={onChoose}>
					{path ? t("workspace.changeLocation") : t("workspace.chooseFolder")}
				</Button>}
			</div>
		</div>
	);
}

export type PendingLocationChange =
	| { kind: "external"; path: string; grantToken: string }
	| { kind: "managed" };

/** Secondary confirmation when choosing a local folder during workspace creation. */
export function WorkspaceFolderPickDialog({ path, busy = false, onCancel, onConfirmCopy, onConfirmBind }: {
	path: string;
	busy?: boolean;
	onCancel: () => void;
	onConfirmCopy: () => void;
	onConfirmBind: () => void;
}) {
	const { t } = useTranslation();
	return (
		<Dialog
			role="alertdialog"
			label={t("workspace.locationPickTitle")}
			className="inno-confirm-dialog w-[min(480px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-inno-border bg-inno-surface text-inno-text shadow-inno-panel"
			onClose={() => { if (!busy) onCancel(); }}
		>
			<div className="flex flex-col gap-3 p-5">
				<h3 className="text-base font-semibold text-inno-text">{t("workspace.locationPickTitle")}</h3>
				<p className="text-sm text-inno-text-muted">{t("workspace.locationPickDescription")}</p>
				<div className="break-all rounded-lg border border-inno-border bg-inno-surface-muted px-3 py-2 text-xs text-inno-text">
					{path}
				</div>
				<div className="mt-2 flex flex-wrap justify-end gap-2">
					<Button variant="ghost" size="sm" shape="pill" disabled={busy} onClick={onCancel}>
						{t("common.cancel")}
					</Button>
					<Button variant="secondary" size="sm" shape="pill" disabled={busy} onClick={onConfirmCopy}>
						{t("workspace.locationCreateCopy")}
					</Button>
					<Button variant="primary" size="sm" shape="pill" disabled={busy} onClick={onConfirmBind}>
						{t("workspace.locationBindDirectly")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}

/** Secondary confirmation when updating an existing workspace directory. */
export function WorkspaceLocationConfirmDialog({ change, isCurrentlyExternal, hasFiles, busy, onCancel, onConfirm }: {
	change: PendingLocationChange;
	isCurrentlyExternal: boolean;
	hasFiles: boolean;
	busy: boolean;
	onCancel: () => void;
	onConfirm: (options: { migrateFiles?: boolean; copyFromExternal?: boolean }) => void;
}) {
	const { t } = useTranslation();
	const showManagedFilesWarning = change.kind === "external" && !isCurrentlyExternal && hasFiles;
	return (
		<Dialog
			role="alertdialog"
			label={t("workspace.locationChangeTitle")}
			className="inno-confirm-dialog w-[min(520px,calc(100vw-32px))] overflow-hidden rounded-2xl border border-inno-border bg-inno-surface text-inno-text shadow-inno-panel"
			onClose={() => { if (!busy) onCancel(); }}
		>
			<div className="flex flex-col gap-3 p-5">
				<h3 className="text-base font-semibold text-inno-text">{t("workspace.locationChangeTitle")}</h3>
				<p className="text-sm text-inno-text-muted">
					{change.kind === "managed"
						? t("workspace.locationChangeToManaged")
						: showManagedFilesWarning
							? t("workspace.locationChangeManagedToExternalWithFilesAndCopy")
							: t("workspace.locationChangeExternalToExternalWithCopy")}
				</p>
				{change.kind === "external" && (
					<div className="break-all rounded-lg border border-inno-border bg-inno-surface-muted px-3 py-2 text-xs text-inno-text">
						{change.path}
					</div>
				)}
				<div className="mt-2 flex flex-wrap justify-end gap-2">
					<Button variant="ghost" size="sm" shape="pill" disabled={busy} onClick={onCancel}>
						{t("common.cancel")}
					</Button>
					{change.kind === "external" ? (
						<>
							<Button variant="secondary" size="sm" shape="pill" disabled={busy} onClick={() => onConfirm({ copyFromExternal: true })}>
								{t("workspace.locationCreateCopy")}
							</Button>
							{showManagedFilesWarning && (
								<Button variant="secondary" size="sm" shape="pill" disabled={busy} onClick={() => onConfirm({ migrateFiles: true })}>
									{t("workspace.locationCopyAndSwitch")}
								</Button>
							)}
							<Button variant="primary" size="sm" shape="pill" disabled={busy} onClick={() => onConfirm({ migrateFiles: false })}>
								{t("workspace.locationBindDirectly")}
							</Button>
						</>
					) : (
						<Button variant="primary" size="sm" shape="pill" disabled={busy} onClick={() => onConfirm({ migrateFiles: false })}>
							{t("workspace.locationConfirmSwitch")}
						</Button>
					)}
				</div>
			</div>
		</Dialog>
	);
}

export function WorkspaceEditFooter({ showLinksSummary, workspaces, selectedLinks, busy, canSave, onToggleLink, onClearLinks, onClose }: {
	showLinksSummary: boolean;
	workspaces: WorkspaceMeta[];
	selectedLinks: string[];
	busy: boolean;
	canSave: boolean;
	onToggleLink: (id: string) => void;
	onClearLinks: () => void;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	return (
		<>
			{showLinksSummary && (
				<LinkedWorkspacesSummary
					workspaces={workspaces}
					selected={selectedLinks}
					disabled={busy}
					onToggle={onToggleLink}
					onClear={onClearLinks}
				/>
			)}
			<div className="inno-ws-dialog-footer-right flex items-center justify-end flex-wrap gap-2 ms-auto">
				<Button variant="ghost" shape="pill" disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
				<Button type="submit" variant="primary" shape="pill" disabled={!canSave || busy}>{t("common.save")}</Button>
			</div>
		</>
	);
}
