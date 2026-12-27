import {
	useUITransition,
	Input,
	SearchableSelect,
	type SearchableSelectAction,
	type SearchableSelectSection,
} from "./ui/index.js";
import { useMemo, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import { Ban, Check, ChevronDown, Folder, FolderInput, LoaderCircle, Settings2, Plus, X } from "lucide-react";
import type { WorkspaceMeta } from "../api/workspaces.js";

export type WorkspaceChoice =
	| { kind: "workspace"; workspaceId: string }
	| { kind: "temp" }
	| { kind: "new"; name: string };

export type WorkspaceSelectionKind = "workspace" | "temp" | "new";

interface WorkspaceSwitcherProps {
	/** All registered workspaces. Channel-native workspaces are always hidden. */
	workspaces: WorkspaceMeta[];
	/** The workspace currently represented by the surrounding session or draft. */
	selectedWorkspaceId: string | null;
	/** Draft-only selection when there is no bound workspace yet. */
	selectedKind: WorkspaceSelectionKind;
	newWorkspaceName?: string;
	busy?: boolean;
	disabled?: boolean;
	/** Active-conversation mode: only choose an existing workspace; no create/import actions. */
	conversationMode?: boolean;
	className?: string;
	onChange: (choice: WorkspaceChoice) => void;
	onCreate?: () => void;
	onEdit?: (workspace: WorkspaceMeta) => void;
	/** Import a workspace from a .zip archive picked via the menu action. */
	onImport?: (file: File) => void;
}

/**
 * Workspace selection built on the shared searchable-select pattern. Workspace
 * filtering, selected rows, popover placement and keyboard behavior are shared;
 * this component owns only workspace-specific actions and create/import flow.
 */
export function WorkspaceSwitcher({
	workspaces,
	selectedWorkspaceId,
	selectedKind,
	newWorkspaceName = "",
	busy = false,
	disabled = false,
	conversationMode = false,
	className = "",
	onChange,
	onCreate,
	onEdit,
	onImport,
}: WorkspaceSwitcherProps) {
	const uiTransition = useUITransition();
	const { t } = useTranslation();
	const createInputRef = useRef<HTMLInputElement | null>(null);
	const importInputRef = useRef<HTMLInputElement | null>(null);
	const [open, setOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const [draftName, setDraftName] = useState(newWorkspaceName);

	const selectedWorkspace = useMemo(
		() => (selectedWorkspaceId ? workspaces.find((workspace) => workspace.id === selectedWorkspaceId) : undefined),
		[selectedWorkspaceId, workspaces],
	);
	const tempWorkspace = useMemo(() => workspaces.find((workspace) => workspace.isTemp), [workspaces]);
	const resolvedKind: WorkspaceSelectionKind = selectedWorkspace?.isTemp
		? "temp"
		: selectedWorkspaceId
			? "workspace"
			: selectedKind;
	const selectedValue = selectedWorkspace?.id ?? (resolvedKind === "temp" ? tempWorkspace?.id ?? null : null);
	const triggerLabel = resolvedKind === "temp"
		? t("workspace.tempWorkspaceLabel")
		: resolvedKind === "new"
			? newWorkspaceName.trim() || t("workspace.newWorkspace")
			: selectedWorkspace?.name ?? t("workspace.selectWorkspace");
	const searchableWorkspaces = useMemo(
		() => workspaces.filter((workspace) => !workspace.id.startsWith("channel-") && (conversationMode || !workspace.isTemp)),
		[conversationMode, workspaces],
	);
	const sections = useMemo<SearchableSelectSection[]>(() => {
		const projectOptions = searchableWorkspaces.map((workspace) => ({
			value: workspace.id,
			label: workspace.name,
			searchText: workspace.relPath,
			icon: workspace.isTemp ? <Ban size={14} /> : <Folder size={14} />,
			className: "inno-workspace-option",
		}));
		return [{ id: "workspaces", options: projectOptions }];
	}, [searchableWorkspaces]);

	const close = () => {
		setOpen(false);
		setCreating(false);
	};

	const choose = (choice: WorkspaceChoice) => {
		if (conversationMode) {
			const choiceWorkspaceId = choice.kind === "workspace"
				? choice.workspaceId
				: choice.kind === "temp"
					? tempWorkspace?.id
					: undefined;
			if (choiceWorkspaceId && selectedWorkspace?.id === choiceWorkspaceId) {
				close();
				return;
			}
		}
		onChange(choice);
		close();
	};

	const submitNewWorkspace = () => {
		const name = draftName.trim();
		if (!name) return;
		choose({ kind: "new", name });
		setDraftName("");
	};

	const pickImportArchive = () => {
		// Close before opening the native file dialog, then click within the same
		// user gesture so browsers preserve the file-picker activation.
		close();
		importInputRef.current?.click();
	};

	const handleImportFile = (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file && onImport) onImport(file);
	};

	const actions: SearchableSelectAction[] = conversationMode ? [] : [
		...(tempWorkspace
			? [{
				id: "temporary-workspace",
				label: t("workspace.tempWorkspace"),
				icon: <Ban size={15} />,
				selected: resolvedKind === "temp",
				onSelect: () => choose({ kind: "temp" }),
			}]
			: []),
		{
			id: "create-workspace",
			label: t("workspace.newWorkspace"),
			icon: <Plus size={15} />,
			onSelect: () => {
				if (onCreate) { close(); onCreate(); return; }
				setDraftName(newWorkspaceName);
				setCreating(true);
			},
			closeOnSelect: Boolean(onCreate),
		},
		...(onEdit && selectedWorkspace && !selectedWorkspace.isTemp ? [{
			id: "edit-workspace",
			label: t("home.editWorkspace"),
			icon: <Settings2 size={15} />,
			onSelect: () => { close(); onEdit(selectedWorkspace); },
		}] : []),
		...(onImport
			? [{
				id: "import-workspace",
				label: t("workspace.importWorkspace"),
				icon: <FolderInput size={15} />,
				onSelect: pickImportArchive,
			}]
			: []),
	];

	const createContent = creating ? (
		<div className="inno-workspace-create-form flex min-h-0 flex-col gap-2 overflow-y-auto px-0.5 pt-[3px] pb-px">
			<div className="inno-workspace-menu-heading px-1.5 text-inno-caption font-medium text-inno-text">{t("workspace.newWorkspace")}</div>
			<div className="inno-workspace-create-row flex items-center gap-1.5">
				<Input
					size="sm"
					ref={createInputRef}
					value={draftName}
					placeholder={t("workspace.newWorkspacePlaceholder")}
					className="inno-workspace-search-input h-8 min-w-0 flex-1 px-[9px] text-xs focus:border-inno-border-strong focus:shadow-none"
					onChange={(event) => setDraftName(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Enter") {
							event.preventDefault();
							submitNewWorkspace();
						}
						if (event.key === "Escape") {
							setCreating(false);
							setDraftName("");
						}
					}}
				/>
				<button
					type="button"
					className="inno-workspace-create-submit inline-flex h-8 w-8 flex-none cursor-pointer items-center justify-center rounded-lg border-0 bg-inno-primary p-0 text-inno-primary-fg disabled:cursor-not-allowed disabled:bg-inno-surface-muted disabled:text-inno-text-subtle"
					disabled={!draftName.trim()}
					onClick={submitNewWorkspace}
				>
					<Check size={14} />
				</button>
			</div>
			<button
				type="button"
				className="inno-workspace-menu-back inline-flex w-fit cursor-pointer items-center gap-[5px] rounded-md border-0 bg-transparent px-1.5 py-0.5 text-inno-micro text-inno-text-subtle hover:bg-inno-surface-muted hover:text-inno-text"
				onClick={() => {
					setCreating(false);
					setDraftName("");
				}}
			>
				<X size={13} />
				<span>{t("common.cancel")}</span>
			</button>
		</div>
	) : undefined;

	return (
		<div className={`inno-workspace-switcher relative min-w-0 ${className}`}>
			<SearchableSelect
				trigger={(
					<button
						type="button"
						className="inno-workspace-switcher-trigger inno-composer-subrow-control inline-flex max-w-[min(100%,320px)] cursor-pointer items-center gap-1.5 rounded-[15px] border border-inno-border bg-inno-surface px-[13px] py-[5px] text-left text-xs font-medium text-inno-text-muted shadow-[0_1px_2px_color-mix(in_srgb,var(--inno-text)_8%,transparent)] transition-[background-color,border-color,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:border-inno-border-strong aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text disabled:cursor-wait disabled:opacity-[0.62] [.inno-conversation-header_&]:rounded-lg [.inno-conversation-header_&]:border-transparent [.inno-conversation-header_&]:bg-transparent [.inno-conversation-header_&]:shadow-none [.inno-conversation-header_&]:enabled:hover:border-transparent [.inno-conversation-header_&]:enabled:hover:bg-inno-surface-muted [.inno-conversation-header_&]:enabled:hover:text-inno-text [.inno-conversation-header_&]:aria-[expanded=true]:border-transparent [.inno-conversation-header_&]:aria-[expanded=true]:bg-inno-surface-muted [.inno-conversation-header_&]:aria-[expanded=true]:text-inno-text"
						aria-label={triggerLabel}
						disabled={disabled || busy}
					>
						<span className="inno-workspace-switcher-folder inline-flex flex-none items-center justify-center text-inno-text-subtle [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true"><Folder size={15} /></span>
						<span className="inno-workspace-switcher-label block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{triggerLabel}</span>
						{busy ? <LoaderCircle size={13} className="inno-workspace-switcher-spinner flex-none animate-[spin_0.8s_linear_infinite] motion-reduce:animate-none" aria-hidden="true" /> : (
							<motion.span
								className="inno-workspace-switcher-chevron inline-flex shrink-0"
								animate={{ rotate: open ? 180 : 0 }}
								transition={uiTransition}
							>
								<ChevronDown size={13} aria-hidden="true" />
							</motion.span>
						)}
					</button>
				)}
				open={open}
				onOpenChange={(nextOpen) => {
					setOpen(nextOpen);
					if (!nextOpen) setCreating(false);
				}}
				sections={sections}
				value={selectedValue}
				onValueChange={(workspaceId) => {
					if (!conversationMode && tempWorkspace?.id === workspaceId) choose({ kind: "temp" });
					else choose({ kind: "workspace", workspaceId });
				}}
				searchPlaceholder={t("workspace.searchPlaceholder")}
				searchClassName="inno-workspace-switcher-search h-9 -mx-[7px] -mt-[7px] mb-0 rounded-none border-0 border-b border-inno-border bg-transparent px-[11px] focus-within:border-transparent focus-within:border-b-inno-border-strong focus-within:shadow-none"
				clearSearchLabel={t("common.clearSearch", "清除搜索")}
				emptyMessage={t("workspace.noResults")}
				ariaLabel={t("workspace.title")}
				actions={actions}
				customContent={createContent}
				initialFocusRef={creating ? createInputRef : undefined}
				contentClassName="inno-workspace-switcher-menu w-[min(288px,calc(100vw-16px))] min-w-[min(260px,calc(100vw-16px))]"
				maxListHeight={180}
				side="top"
				sideOffset={8}
			/>
			{onImport ? (
				<input
					ref={importInputRef}
					type="file"
					accept=".zip,application/zip,application/x-zip-compressed"
					hidden
					onChange={handleImportFile}
				/>
			) : null}
		</div>
	);
}
