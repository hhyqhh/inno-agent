import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { AlertCircle, Network, Pencil, Save, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { hasNotebookUnsavedChanges, useNotebookStore } from "../../stores/notebook-store.js";
import type { WikiPageFrontmatter } from "../../types/wiki.js";
import { parseFrontmatter } from "../../utils/frontmatter.js";
import { MarkdownArtifact } from "../MarkdownArtifact.js";
import { Button, promptConfirm, Spinner, WorkingLogo } from "../ui/index.js";
import { LazyMarkdownEditor } from "../LazyMarkdownEditor.js";
import { getTypeBadgeStyle, getTypeColor } from "./wiki-type-meta.js";

function FrontmatterHeader({
	frontmatter,
	onTagClick,
}: {
	frontmatter: WikiPageFrontmatter;
	onTagClick?: (tag: string) => void;
}) {
	const { t } = useTranslation();
	const statusColors: Record<string, string> = {
		draft: "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)]",
		reviewed: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
		outdated: "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]",
	};
	const confidenceColors: Record<string, string> = {
		low: "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]",
		medium: "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)]",
		high: "bg-[var(--inno-success-bg)] text-[var(--inno-success)]",
	};

	const badgeStyle = getTypeBadgeStyle(frontmatter.type);
	const dotColor = getTypeColor(frontmatter.type);

	return (
		<header className="pb-5 border-b border-[var(--inno-border)]">
			<div className="mb-2.5 flex flex-wrap items-center gap-2 text-xs">
				<span
					className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium"
					style={badgeStyle}
				>
					<span
						aria-hidden="true"
						className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
						style={{ backgroundColor: dotColor }}
					/>
					{t(`notebook.types.${frontmatter.type}`, { defaultValue: frontmatter.type })}
				</span>
				<span className={`rounded-md px-2 py-0.5 ${statusColors[frontmatter.status] ?? "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]"}`}>
					{t(`notebook.status.${frontmatter.status}`, { defaultValue: frontmatter.status })}
				</span>
				<span className={`rounded-md px-2 py-0.5 ${confidenceColors[frontmatter.confidence] ?? "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]"}`}>
					{t(`notebook.confidence.${frontmatter.confidence}`, { defaultValue: frontmatter.confidence })}
				</span>
				{frontmatter.contested ? (
					<span className="rounded-md bg-[var(--inno-danger-bg)] px-2 py-0.5 text-[var(--inno-danger)]">
						{t("notebook.contested")}
					</span>
				) : null}
				{frontmatter.updated ? (
					<span className="tabular-nums text-[var(--inno-text-subtle)]">{frontmatter.updated}</span>
				) : null}
			</div>
			<h2 className="text-xl font-semibold tracking-tight text-[var(--inno-text)]">
				{frontmatter.title}
			</h2>
			{frontmatter.tags.length > 0 ? (
				<div className="mt-3 flex flex-wrap gap-1.5">
					{frontmatter.tags.map((tag) => (
						<button
							key={tag}
							type="button"
							className="cursor-pointer rounded-full bg-[var(--inno-accent-soft)] px-2.5 py-0.5 text-xs text-[var(--inno-accent)] transition-opacity hover:opacity-80"
							onClick={() => onTagClick?.(tag)}
						>
							#{tag}
						</button>
					))}
				</div>
			) : null}
		</header>
	);
}

export function PageView({
	sidebarCollapsed = false,
	headerActionsHost = null,
}: {
	sidebarCollapsed?: boolean;
	headerActionsHost?: HTMLDivElement | null;
} = {}) {
	const { t } = useTranslation();
	const state = useNotebookStore(
		useShallow((s) => ({
			currentPage: s.currentPage,
			isEditing: s.isEditing,
			isLoading: s.isLoadingPage,
			isSaving: s.isSavingPage,
			pageError: s.pageError,
			editBuffer: s.editBuffer,
			hasUnsavedChanges: hasNotebookUnsavedChanges(s),
			nodes: s.nodes,
			edges: s.edges,
		})),
	);

	const parsed = useMemo(
		() => (state.currentPage ? parseFrontmatter(state.isEditing ? state.editBuffer : state.currentPage.content) : null),
		[state.currentPage, state.isEditing, state.editBuffer],
	);

	// Derive graph-connected neighbor pages for quick navigation at bottom of reading view.
	const relatedPages = useMemo(() => {
		const path = state.currentPage?.path;
		if (!path || state.nodes.length === 0 || state.edges.length === 0) return [];
		const nodeById = new Map(state.nodes.map((node) => [node.id, node]));
		const neighborIds = new Set<string>();
		for (const edge of state.edges) {
			if (edge.type === "tag") continue;
			if (edge.source === path && edge.target !== path) neighborIds.add(edge.target);
			else if (edge.target === path && edge.source !== path) neighborIds.add(edge.source);
		}
		return [...neighborIds]
			.map((id) => nodeById.get(id))
			.filter((node): node is NonNullable<typeof node> => Boolean(node && node.type !== "tag"))
			.slice(0, 8);
	}, [state.currentPage?.path, state.nodes, state.edges]);

	// Cmd/Ctrl + S shortcut while editing
	useEffect(() => {
		if (!state.isEditing) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
				event.preventDefault();
				void useNotebookStore.getState().savePage();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [state.isEditing]);

	async function handleCancelEdit() {
		const notebook = useNotebookStore.getState();
		if (notebook.hasUnsavedChanges()) {
			const ok = await promptConfirm({
				message: t("notebook.page.unsavedConfirm", "当前笔记有未保存的修改，确定放弃吗？"),
				confirmLabel: t("common.confirm", "确定"),
				danger: true,
			});
			if (!ok) return;
		}
		notebook.cancelEditing();
	}

	if (state.isLoading) {
		return (
			<div className="flex h-full items-center justify-center text-[var(--inno-text-muted)]">
				<WorkingLogo className="w-[42px] h-8" />
			</div>
		);
	}

	if (!state.currentPage || !parsed) {
		if (state.pageError) {
			return (
				<div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
					<AlertCircle size={20} className="text-[var(--inno-danger)]" />
					<div className="text-sm font-medium text-[var(--inno-text)]">
						{t("notebook.page.loadError", "加载笔记失败")}
					</div>
					<div className="max-w-md text-xs text-[var(--inno-text-subtle)]">{state.pageError}</div>
				</div>
			);
		}
		return (
			<div className="flex h-full items-center justify-center p-6 text-sm text-[var(--inno-text-muted)]">
				{t(sidebarCollapsed ? "notebook.page.emptyCollapsed" : "notebook.page.empty")}
			</div>
		);
	}

	if (state.isEditing) {
		const editActions = (
			<>
				<span className={`shrink-0 text-xs ${state.hasUnsavedChanges ? "text-[var(--inno-warning)]" : "text-[var(--inno-text-subtle)]"}`}>
					{state.hasUnsavedChanges
						? t("notebook.page.unsaved", "未保存")
						: t("notebook.page.saved", "已同步")}
				</span>
				<Button variant="secondary" size="xs" shape="pill" disabled={state.isSaving} onClick={() => void handleCancelEdit()}>
					<X size={13} />
					<span>{t("common.cancel")}</span>
				</Button>
				<Button variant="primary" size="xs" shape="pill" disabled={state.isSaving} onClick={() => void useNotebookStore.getState().savePage()}>
					{state.isSaving ? <Spinner size={12} /> : <Save size={13} />}
					<span>{t("common.save")}</span>
				</Button>
			</>
		);

		return (
			<div className="flex h-full min-h-0 flex-col">
				{headerActionsHost ? createPortal(editActions, headerActionsHost) : (
					<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-6 py-2.5">
						<span className="truncate text-sm font-medium text-[var(--inno-text)]">
							{parsed.frontmatter?.title || state.currentPage.path}
						</span>
						<div className="flex shrink-0 items-center gap-2">{editActions}</div>
					</div>
				)}
				{state.pageError ? (
					<div className="flex shrink-0 items-center gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-danger-bg)] px-6 py-2 text-xs text-[var(--inno-danger)]">
						<AlertCircle size={14} className="shrink-0" />
						<span className="truncate">{state.pageError}</span>
					</div>
				) : null}
				<div className="min-h-0 flex-1 overflow-hidden">
					<LazyMarkdownEditor
						value={state.editBuffer}
						onChange={(value) => useNotebookStore.getState().updateEditBuffer(value)}
					/>
				</div>
			</div>
		);
	}

	const viewActions = (
		<>
			<Button
				variant="secondary"
				size="xs"
				shape="pill"
				onClick={() => {
					const notebook = useNotebookStore.getState();
					notebook.selectNode(state.currentPage!.path);
					notebook.setView("graph");
				}}
			>
				<Network size={13} />
				<span>{t("notebook.page.backToGraph")}</span>
			</Button>
			<Button variant="primary" size="xs" shape="pill" onClick={() => useNotebookStore.getState().startEditing()}>
				<Pencil size={13} />
				<span>{t("common.edit")}</span>
			</Button>
		</>
	);

	return (
		<div className="inno-centered-scroll h-full overflow-y-auto">
			{headerActionsHost ? createPortal(viewActions, headerActionsHost) : null}
			<div className="mx-auto w-full max-w-[780px] px-6 pt-5 pb-14">
				{!headerActionsHost ? (
					<div className="mb-4 flex items-center justify-end gap-2">{viewActions}</div>
				) : null}

				{parsed.frontmatter ? (
					<FrontmatterHeader
						frontmatter={parsed.frontmatter}
						onTagClick={(tag) => useNotebookStore.getState().setSearchQuery(tag)}
					/>
				) : null}

				<div className="mt-5">
					<MarkdownArtifact content={parsed.body} />
				</div>

				{relatedPages.length > 0 ? (
					<section className="mt-10 border-t border-[var(--inno-border)] pt-5">
						<div className="mb-3 text-xs font-medium text-[var(--inno-text-subtle)]">
							{t("notebook.page.relatedPages", "图谱关联笔记")} · {relatedPages.length}
						</div>
						<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
							{relatedPages.map((node) => (
								<button
									key={node.id}
									type="button"
									onClick={() => void useNotebookStore.getState().selectPage(node.id)}
									className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-raised)] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--inno-surface-muted)]"
								>
									<div className="min-w-0">
										<div className="truncate text-sm font-medium text-[var(--inno-text)]">
											{node.title || node.id}
										</div>
										<div className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
											{t(`notebook.types.${node.type}`, { defaultValue: node.type })}
										</div>
									</div>
									<span
										aria-hidden="true"
										className="h-2 w-2 shrink-0 rounded-full"
										style={{ backgroundColor: getTypeColor(node.type) }}
									/>
								</button>
							))}
						</div>
					</section>
				) : null}
			</div>
		</div>
	);
}
