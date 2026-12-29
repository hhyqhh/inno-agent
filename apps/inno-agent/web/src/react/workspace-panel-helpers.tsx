import { Component, type ErrorInfo, type ReactNode } from "react";
import type { TFunction } from "i18next";
import { isDesktopApp } from "../platform/desktop-bridge.js";
import {
	getMaximumWorkspaceWidth,
	getSidebarLayoutWidth,
	hasWorkbenchSidebar,
	WORKSPACE_MIN_WIDTH,
	WORKSPACE_QUARTER_MIN_WIDTH,
} from "../stores/app-layout.js";
import { useAppStore, type WorkspaceMode } from "../stores/app-store.js";
import { isDynamicImportError, recoverFromDynamicImportError } from "../utils/dynamic-import-recovery.js";
import { createWebLogger } from "../utils/logger.js";
import { Button } from "./ui/index.js";

const workspacePanelLogger = createWebLogger("workspace-panel");

export interface WorkspaceResizeStart {
	pointerId: number;
	clientX: number;
	width: number;
}

export function clampResizeWidth(width: number, mode: WorkspaceMode, maxWidth: number): number {
	const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	return Math.max(minWidth, Math.min(Math.max(minWidth, maxWidth), Math.round(width)));
}

export function getBrowserFullscreenWidth(panel: HTMLElement | null): number {
	// Narrow session drawers overlay both panes and consume none of their width.
	const layoutWidth = panel?.parentElement?.getBoundingClientRect().width || window.innerWidth;
	const appState = useAppStore.getState();
	const sidebarWidth = hasWorkbenchSidebar(window.innerWidth, false)
		? getSidebarLayoutWidth(appState.sidebarCollapsed, true, appState.sidebarWidth) : 0;
	return layoutWidth - sidebarWidth;
}

export function getMaximumSplitWidth(mode: WorkspaceMode, viewportWidth = window.innerWidth): number {
	const appState = useAppStore.getState();
	return getMaximumWorkspaceWidth(
		viewportWidth,
		appState.sidebarCollapsed,
		mode,
		hasWorkbenchSidebar(viewportWidth, isDesktopApp()),
		appState.sidebarWidth,
	);
}

export function waitForWindowLayoutToSettle(): Promise<void> {
	if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return Promise.resolve();
	return new Promise((resolve) => {
		window.requestAnimationFrame(() => {
			window.requestAnimationFrame(() => resolve());
		});
	});
}

export class WorkspaceContentErrorBoundary extends Component<
	{
		resetKey: string;
		onRetry(): void;
		t: TFunction;
		inline?: boolean;
		children: ReactNode;
	},
	{ error: Error | null }
> {
	state: { error: Error | null } = { error: null };

	static getDerivedStateFromError(error: Error) {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		if (recoverFromDynamicImportError(error)) return;
		workspacePanelLogger.error("failed to render lazy content", error, info);
	}

	componentDidUpdate(prevProps: { resetKey: string }) {
		if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
			this.setState({ error: null });
		}
	}

	render() {
		if (this.state.error) {
			const { t, inline } = this.props;
			if (inline) {
				return (
					<div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-[var(--inno-danger)]">
						<span className="truncate">{t("workspacePanel.loadFailed", "面板加载失败")}</span>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => {
								if (isDynamicImportError(this.state.error)) {
									window.location.reload();
									return;
								}
								this.setState({ error: null });
								this.props.onRetry();
							}}
						>
							{t("workspacePanel.retryPanel", "重试面板")}
						</Button>
					</div>
				);
			}
			return (
				<div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
					<div className="text-sm font-medium text-[var(--inno-text)]">{t("workspacePanel.loadFailed", "面板加载失败")}</div>
					<div className="max-w-sm text-xs text-[var(--inno-text-muted)]">
						{t("workspacePanel.loadFailedHint", "请切换标签页，或关闭后重新打开面板重试。")}
					</div>
					{this.state.error.message ? (
						<div className="max-w-sm break-words text-xs text-[var(--inno-danger)]">
							{this.state.error.message}
						</div>
					) : null}
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						onClick={() => {
							// A failed dynamic import is cached by the browser for the
							// current document. Re-mounting React.lazy with the same
							// specifier only returns the same rejected module promise;
							// reload the document so Vite can provide a fresh chunk graph.
							if (isDynamicImportError(this.state.error)) {
								window.location.reload();
								return;
							}
							this.setState({ error: null });
							this.props.onRetry();
						}}
					>
						{t("workspacePanel.retryPanel", "重试面板")}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						className="underline underline-offset-2"
						onClick={() => window.location.reload()}
					>
						{t("workspacePanel.refreshPage", "刷新页面")}
					</Button>
				</div>
			);
		}
		return this.props.children;
	}
}
