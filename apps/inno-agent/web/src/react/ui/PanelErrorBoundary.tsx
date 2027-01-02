import {
	Component,
	createContext,
	createElement,
	lazy,
	useContext,
	type ComponentProps,
	type ComponentType,
	type ErrorInfo,
	type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { isDynamicImportError, recoverFromDynamicImportError } from "../../utils/dynamic-import-recovery.js";
import { createWebLogger } from "../../utils/logger.js";
import { Button } from "./Button.js";

const logger = createWebLogger("panel-error-boundary");

let nextRetryToken = 0;
const PanelRetryContext = createContext(0);

/**
 * Drop-in replacement for `React.lazy` that recreates its lazy wrapper after a
 * rejected load whenever the enclosing `PanelErrorBoundary` retries, resets via
 * `resetKey`, or remounts. Plain `React.lazy` permanently caches a rejected
 * promise for its entire lifetime, making ErrorBoundary retries no-ops.
 */
export function retryableLazy<T extends ComponentType<any>>(
	loader: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> {
	let failedToken: number | null = null;
	let activeToken = 0;
	let LazyComponent = createTrackedLazy();

	function createTrackedLazy() {
		return lazy(() =>
			loader().catch((err) => {
				failedToken = activeToken;
				throw err;
			}),
		);
	}

	return function RetryableLazyComponent(props: ComponentProps<T>) {
		const retryToken = useContext(PanelRetryContext);
		if (failedToken !== null && retryToken !== failedToken) {
			failedToken = null;
			LazyComponent = createTrackedLazy();
		}
		activeToken = retryToken;
		return createElement(LazyComponent, props);
	};
}

export interface PanelErrorBoundaryProps {
	children: ReactNode;
	/** Reset error state automatically when navigating to a different panel/tab/view. */
	resetKey?: string | number;
	fallbackTitle?: string;
	retryLabel?: string;
	className?: string;
	onRetry?: () => void;
}

interface PanelErrorBoundaryState {
	hasError: boolean;
	error: Error | null;
	prevResetKey?: string | number;
	retryToken: number;
}

function PanelErrorFallback({
	fallbackTitle,
	retryLabel,
	className,
	onRetry,
}: {
	fallbackTitle?: string;
	retryLabel?: string;
	className?: string;
	onRetry: () => void;
}) {
	const { t } = useTranslation();
	return (
		<div
			role="alert"
			className={`flex h-full min-h-[120px] flex-col items-center justify-center gap-2.5 p-4 text-center text-xs text-[var(--inno-text-muted)] ${className ?? ""}`}
		>
			<div>{fallbackTitle ?? t("common.panelRenderError", "该区域渲染出错，请重试。")}</div>
			<Button variant="secondary" size="xs" shape="pill" onClick={onRetry}>
				{retryLabel ?? t("common.retry", "重试")}
			</Button>
		</div>
	);
}

/**
 * Lightweight local ErrorBoundary for isolating heavy workbench subtrees
 * (xterm terminal, Cytoscape/Markdown notebook, feature panels) so a single
 * panel failure cannot crash the entire application shell.
 */
export class PanelErrorBoundary extends Component<PanelErrorBoundaryProps, PanelErrorBoundaryState> {
	override state: PanelErrorBoundaryState = {
		hasError: false,
		error: null,
		prevResetKey: this.props.resetKey,
		retryToken: ++nextRetryToken,
	};

	static getDerivedStateFromError(error: Error): Partial<PanelErrorBoundaryState> {
		return { hasError: true, error };
	}

	static getDerivedStateFromProps(
		props: PanelErrorBoundaryProps,
		state: PanelErrorBoundaryState,
	): Partial<PanelErrorBoundaryState> | null {
		if (props.resetKey !== state.prevResetKey) {
			return {
				hasError: false,
				error: null,
				prevResetKey: props.resetKey,
				...(state.hasError ? { retryToken: ++nextRetryToken } : {}),
			};
		}
		return null;
	}

	override componentDidCatch(error: Error, info: ErrorInfo): void {
		if (recoverFromDynamicImportError(error)) return;
		logger.error("PanelErrorBoundary caught render error", { error: error.message, stack: info.componentStack });
	}

	private readonly handleRetry = () => {
		if (isDynamicImportError(this.state.error)) {
			window.location.reload();
			return;
		}
		this.setState({ hasError: false, error: null, retryToken: ++nextRetryToken });
		this.props.onRetry?.();
	};

	override render(): ReactNode {
		if (!this.state.hasError) {
			return (
				<PanelRetryContext.Provider value={this.state.retryToken}>
					{this.props.children}
				</PanelRetryContext.Provider>
			);
		}
		return (
			<PanelErrorFallback
				fallbackTitle={this.props.fallbackTitle}
				retryLabel={this.props.retryLabel}
				className={this.props.className}
				onRetry={this.handleRetry}
			/>
		);
	}
}
