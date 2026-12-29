import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Check, Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { WorkspaceFolderIcon } from "../home/WorkspaceFolderIcon.js";
import { Button, Dialog, IconButton, Input, Spinner } from "../ui/index.js";

export interface LearnerLaunchTarget {
	kind: "review" | "repair";
	title: string;
	subtitle?: string;
	prompt: string;
	domainHint?: string;
}

export function LaunchWorkspaceDialog({
	target,
	onClose,
	onConfirm,
}: {
	target: LearnerLaunchTarget;
	onClose: () => void;
	onConfirm: (workspaceId: string | null) => Promise<void>;
}) {
	const { t } = useTranslation();
	const { workspaces, hasLoaded, isLoading } = useWorkspacesStore(
		useShallow((s) => ({
			workspaces: s.workspaces,
			hasLoaded: s.hasLoaded,
			isLoading: s.isLoading,
		})),
	);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);

	useEffect(() => {
		if (!hasLoaded) {
			void useWorkspacesStore.getState().load();
		}
	}, [hasLoaded]);

	const namedWorkspaces = useMemo(
		() => workspaces.filter((ws) => !ws.isTemp),
		[workspaces],
	);

	const defaultSelection = useMemo<string | null>(() => {
		const hint = (target.domainHint ?? target.title).trim().toLowerCase();
		if (hint) {
			const matched = namedWorkspaces.find((ws) => {
				const text = `${ws.name} ${ws.purpose ?? ""}`.toLowerCase();
				return text.includes(hint) || hint.includes(ws.name.toLowerCase());
			});
			if (matched) return matched.id;
		}
		if (activeWorkspaceId && namedWorkspaces.some((ws) => ws.id === activeWorkspaceId)) {
			return activeWorkspaceId;
		}
		return null;
	}, [activeWorkspaceId, namedWorkspaces, target.domainHint, target.title]);

	const [selectedId, setSelectedId] = useState<string | null>(defaultSelection);
	const [query, setQuery] = useState("");
	const [submitting, setSubmitting] = useState(false);

	useEffect(() => {
		setSelectedId(defaultSelection);
	}, [defaultSelection]);

	const filteredWorkspaces = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return namedWorkspaces;
		return namedWorkspaces.filter((ws) =>
			ws.name.toLowerCase().includes(q)
			|| (ws.purpose ?? "").toLowerCase().includes(q)
			|| ws.relPath.toLowerCase().includes(q),
		);
	}, [namedWorkspaces, query]);

	async function handleLaunch() {
		if (submitting) return;
		setSubmitting(true);
		try {
			await onConfirm(selectedId);
			onClose();
		} finally {
			setSubmitting(false);
		}
	}

	const heading = target.kind === "repair"
		? t("profile.launchDialog.repairTitle")
		: t("profile.launchDialog.reviewTitle");

	return (
		<Dialog
			label={heading}
			onClose={onClose}
			className="m-auto flex max-h-[min(86vh,100%)] w-[min(460px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex shrink-0 items-start justify-between gap-3 px-6 pb-3 pt-5">
				<div className="min-w-0">
					<h3 className="text-base font-semibold text-[var(--inno-text)]">{heading}</h3>
					<p className="mt-1 truncate text-xs text-[var(--inno-text-subtle)]">
						{target.title}
						{target.subtitle ? ` · ${target.subtitle}` : ""}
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

			<div className="flex min-h-0 flex-1 flex-col gap-3 px-6 pb-4">
				{namedWorkspaces.length >= 5 ? (
					<div className="relative">
						<Search
							size={14}
							className="pointer-events-none absolute left-2.5 top-1/2 z-[1] -translate-y-1/2 text-[var(--inno-text-subtle)]"
							aria-hidden="true"
						/>
						<Input
							size="sm"
							hasLeadingAdornment
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							placeholder={t("profile.launchDialog.searchPlaceholder")}
						/>
					</div>
				) : null}

				<div
					role="radiogroup"
					aria-label={t("profile.launchDialog.workspaceGroupLabel")}
					className="inno-stable-scroll max-h-[280px] space-y-1.5 overflow-y-auto pr-0.5"
				>
					<Button
						variant="ghost"
						size="md"
						role="radio"
						aria-checked={selectedId === null}
						onClick={() => setSelectedId(null)}
						className={`h-auto w-full justify-start gap-3 rounded-xl border px-3 py-2.5 text-left ${
							selectedId === null
								? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]/70 text-[var(--inno-text)] enabled:hover:bg-[var(--inno-accent-soft)]/80"
								: "border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text)]"
						}`}
					>
						<WorkspaceFolderIcon variant="layered" isTemp size={26} />
						<span className="min-w-0 flex-1">
							<span className="block truncate text-sm font-medium text-[var(--inno-text)]">
								{t("profile.launchDialog.tempWorkspace")}
							</span>
							<span className="mt-0.5 block truncate text-xs font-normal text-[var(--inno-text-subtle)]">
								{t("profile.launchDialog.tempWorkspaceDesc")}
							</span>
						</span>
						{selectedId === null ? (
							<Check size={16} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
						) : null}
					</Button>

					{isLoading && !hasLoaded ? (
						<div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--inno-text-subtle)]">
							<Spinner size={14} />
							<span>{t("profile.launchDialog.loadingWorkspaces")}</span>
						</div>
					) : filteredWorkspaces.length === 0 && query.trim() ? (
						<p className="py-6 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("profile.launchDialog.emptySearch")}
						</p>
					) : (
						filteredWorkspaces.map((ws) => {
							const active = selectedId === ws.id;
							return (
								<Button
									key={ws.id}
									variant="ghost"
									size="md"
									role="radio"
									aria-checked={active}
									onClick={() => setSelectedId(ws.id)}
									className={`h-auto w-full justify-start gap-3 rounded-xl border px-3 py-2.5 text-left ${
										active
											? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]/70 text-[var(--inno-text)] enabled:hover:bg-[var(--inno-accent-soft)]/80"
											: "border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text)]"
									}`}
								>
									<WorkspaceFolderIcon
										variant="layered"
										size={26}
										icon={ws.icon}
										toneKey={ws.id}
										label={ws.name}
										skills={ws.skillNames}
									/>
									<span className="min-w-0 flex-1">
										<span className="block truncate text-sm font-medium text-[var(--inno-text)]">
											{ws.name}
										</span>
										<span className="mt-0.5 block truncate text-xs font-normal text-[var(--inno-text-subtle)]">
											{ws.purpose?.trim() || ws.relPath}
										</span>
									</span>
									{active ? (
										<Check size={16} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
									) : null}
								</Button>
							);
						})
					)}
				</div>
			</div>

			<div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--inno-border)] px-6 py-4">
				<Button variant="secondary" size="sm" shape="pill" onClick={onClose} disabled={submitting}>
					{t("common.cancel")}
				</Button>
				<Button
					variant="primary"
					size="sm"
					shape="pill"
					disabled={submitting}
					onClick={() => void handleLaunch()}
				>
					{submitting ? <Spinner size={13} /> : null}
					<span>{t("profile.launchDialog.confirmLaunch")}</span>
					{!submitting ? <ArrowUpRight size={14} aria-hidden="true" /> : null}
				</Button>
			</div>
		</Dialog>
	);
}
