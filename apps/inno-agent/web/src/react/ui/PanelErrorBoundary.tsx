import { Component, type ErrorInfo, type ReactNode } from "react";
import { createWebLogger } from "../../utils/logger.js";
import { Button } from "./Button.js";

const logger = createWebLogger("panel-error-boundary");

export interface PanelErrorBoundaryProps {
	children: ReactNode;
	/** Reset error state automatically when navigating to a different panel/tab/view. */
	resetKey?: string | number;
	fallbackTitle?: string;
	retryLabel?: string;
	className?: string;
}

interface PanelErrorBoundaryState {
	hasError: boolean;
	prevResetKey?: string | number;
}

/**
 * Lightweight local ErrorBoundary for isolating heavy workbench subtrees
 * (xterm terminal, Cytoscape/Markdown notebook, feature panels) so a single
 * panel failure cannot crash the entire application shell.
 */
export class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, PanelErrorBoundaryState> {
	override state: PanelErrorBoundaryState = { hasError: false, prevResetKey: this.props.resetKey };

	static getDerivedStateFromError(): Partial<PanelErrorBoundaryState> {
		return { hasError: true };
	}

	static getDerivedStateFromProps(
		props: PanelErrorBoundaryProps,
		state: PanelErrorBoundaryState,
	): Partial<PanelErrorBoundaryState> | null {
		if (props.resetKey !== state.prevResetKey) {
			return { hasError: false, prevResetKey: props.resetKey };
		}
		return null;
	}

	override componentDidCatch(error: Error, info: ErrorInfo): void {
		logger.error("PanelErrorBoundary caught render error", { error: error.message, stack: info.componentStack });
	}

	private readonly handleRetry = () => {
		this.setState({ hasError: false });
	};

	override render(): ReactNode {
		if (!this.state.hasError) return this.props.children;
		return (
			<div
				role="alert"
				className={`flex h-full min-h-[120px] flex-col items-center justify-center gap-2.5 p-4 text-center text-xs text-[var(--inno-text-muted)] ${this.props.className ?? ""}`}
			>
				<div>{this.props.fallbackTitle ?? "该区域渲染出错，请重试。"}</div>
				<Button variant="secondary" size="xs" shape="pill" onClick={this.handleRetry}>
					{this.props.retryLabel ?? "重试"}
				</Button>
			</div>
		);
	}
}
