// The showcase runs the product's real UI against a mock backend, so the
// fetch shim must be installed before any store/component issues a request.
import { installMockFetch } from "./mock/runtime.js";
installMockFetch();

// Full product stylesheet (tailwind + katex + themes + chat styles).
import "@inno-web/app.css";
import "./i18n.js";
import "./showcase.css";

// Always render the showcase in the light theme without overwriting the
// visitor's persisted `inno.theme` preference in localStorage.
document.documentElement.setAttribute("data-theme", "light");
document.documentElement.classList.remove("dark");

import { Component, StrictMode, type ErrorInfo, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ReduceMotionProvider } from "@inno-web/react/ReduceMotionProvider.js";
import { TooltipProvider } from "@inno-web/react/ui/Tooltip.js";
import { App } from "./App.js";

interface ShowcaseErrorBoundaryState {
	error: Error | null;
}

class ShowcaseErrorBoundary extends Component<{ children: ReactNode }, ShowcaseErrorBoundaryState> {
	state: ShowcaseErrorBoundaryState = { error: null };

	static getDerivedStateFromError(error: Error): ShowcaseErrorBoundaryState {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo): void {
		console.error("[showcase] uncaught render error:", error, info.componentStack);
	}

	render() {
		if (!this.state.error) return this.props.children;
		return (
			<main className="flex h-full items-center justify-center bg-[var(--inno-chat-bg)] p-6 text-[var(--inno-text)]">
				<div className="w-full max-w-lg rounded-lg border border-[var(--inno-danger-border)] bg-[var(--inno-surface)] p-5 shadow-sm">
					<h1 className="text-base font-semibold">页面内容加载失败</h1>
					<p className="mt-2 text-sm text-[var(--inno-text-muted)]">
						回放演示发生渲染异常，请刷新页面重试。
					</p>
					<pre className="mt-3 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--inno-surface-muted)] p-2 text-xs text-[var(--inno-danger)]">
						{this.state.error.message}
					</pre>
					<button
						type="button"
						className="inno-primary-button mt-4 rounded-md bg-inno-primary px-3 py-1.5 text-sm font-medium text-inno-primary-fg shadow-inno-soft transition-colors hover:bg-inno-primary-hover"
						onClick={() => window.location.reload()}
					>
						刷新页面
					</button>
				</div>
			</main>
		);
	}
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Missing #root element");

createRoot(rootEl).render(
	<StrictMode>
		<ShowcaseErrorBoundary>
			<ReduceMotionProvider>
				<TooltipProvider delayDuration={450} skipDelayDuration={250}>
					<App />
				</TooltipProvider>
			</ReduceMotionProvider>
		</ShowcaseErrorBoundary>
	</StrictMode>,
);
