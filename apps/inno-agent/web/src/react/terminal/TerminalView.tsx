import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import type { ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { useTerminalStore } from "../../stores/terminal-store.js";
import { useThemeStore, type ThemeId } from "../../stores/theme-store.js";
import { isLiveLayoutResizing, subscribeLiveLayoutResizeEnd } from "../hooks.js";

interface TerminalViewProps {
	tabId: string;
	innoSessionId: string;
	workspaceId?: string;
	className?: string;
}

// Per-theme A1 fusion xterm palettes: soft cool-gray surface in light mode
// (Cursor/Warp-inspired) and low-glare neutral dark surface in dark mode.
const TERMINAL_THEMES: Record<ThemeId, ITheme> = {
	light: {
		background: "#f8fafc",
		foreground: "#1e293b",
		cursor: "#0b57d0",
		cursorAccent: "#f8fafc",
		selectionBackground: "rgba(11, 87, 208, 0.16)",
		black: "#1e293b",
		red: "#cf222e",
		green: "#1a7f37",
		yellow: "#9a6700",
		blue: "#0969da",
		magenta: "#8250df",
		cyan: "#0e7490",
		white: "#64748b",
		brightBlack: "#64748b",
		brightRed: "#dc2626",
		brightGreen: "#16a34a",
		brightYellow: "#b45309",
		brightBlue: "#2563eb",
		brightMagenta: "#9333ea",
		brightCyan: "#0891b2",
		brightWhite: "#0f172a",
	},
	dark: {
		background: "#171717",
		foreground: "#e5e7eb",
		cursor: "#aecbfa",
		cursorAccent: "#171717",
		selectionBackground: "rgba(174, 203, 250, 0.24)",
		black: "#262626",
		red: "#f39a92",
		green: "#8bd3a0",
		yellow: "#f5c26b",
		blue: "#93c5fd",
		magenta: "#c4b5fd",
		cyan: "#67e8f9",
		white: "#cbd5e1",
		brightBlack: "#737373",
		brightRed: "#fca5a5",
		brightGreen: "#a7f3d0",
		brightYellow: "#fde68a",
		brightBlue: "#bfdbfe",
		brightMagenta: "#ddd6fe",
		brightCyan: "#a5f3fc",
		brightWhite: "#f8fafc",
	},
};

/** Resolve live CSS theme tokens for xterm surface/foreground/cursor so terminal stays synced with themes.css. */
export function resolveTerminalTheme(themeId: ThemeId): ITheme {
	const base = TERMINAL_THEMES[themeId];
	if (typeof window === "undefined" || typeof document === "undefined") return base;
	const styles = getComputedStyle(document.documentElement);
	// Prefer `--inno-terminal-bg` so xterm's canvas matches `.inno-terminal-canvas-wrap`
	// and never paints a mismatched rectangle inside the padded terminal container.
	const cssBg = styles.getPropertyValue("--inno-terminal-bg").trim()
		|| styles.getPropertyValue("--inno-workspace-bg").trim()
		|| styles.getPropertyValue("--inno-background").trim();
	const cssFg = styles.getPropertyValue("--inno-text").trim();
	const cssAccent = styles.getPropertyValue("--inno-accent").trim();
	return {
		...base,
		background: cssBg || base.background,
		foreground: cssFg || base.foreground,
		cursor: cssAccent || base.cursor,
		cursorAccent: cssBg || base.cursorAccent,
	};
}

/**
 * Mounts an xterm.js instance for a specific terminal tab and wires it to
 * terminalStore. Replays the tab's retained output buffer on mount so switching
 * workspace tabs or docking/undocking never blanks previous terminal output.
 */
export function TerminalView({ tabId, innoSessionId, workspaceId, className }: TerminalViewProps) {
	const hostRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;

		const term = new Terminal({
			fontFamily: '"JetBrains Mono", "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, ui-monospace, monospace',
			fontSize: 13,
			lineHeight: 1.45,
			letterSpacing: 0,
			cursorStyle: "bar",
			cursorWidth: 2,
			cursorBlink: true,
			convertEol: true,
			theme: resolveTerminalTheme(useThemeStore.getState().current),
			scrollback: 5000,
		});
		const fit = new FitAddon();
		const links = new WebLinksAddon();
		term.loadAddon(fit);
		term.loadAddon(links);
		term.open(host);
		try { fit.fit(); } catch { /* container may not have layout yet */ }

		// Replay buffered output before subscribing to live chunks.
		const terminal = useTerminalStore.getState();
		const buffered = terminal.getBuffer(tabId);
		if (buffered) {
			term.write(buffered);
		}

		// Input → server
		const inputSub = term.onData((data) => {
			useTerminalStore.getState().input(data, tabId);
		});

		// Server → xterm
		const offOutput = terminal.onTabOutput((event) => {
			if (event.tabId === tabId) term.write(event.data);
		});

		const offClear = terminal.onTabClear((event) => {
			if (event.tabId === tabId) term.clear();
		});

		// Connect (idempotent if this tab is already wired to the same session).
		void terminal.connectTab(tabId, innoSessionId, workspaceId, term.cols, term.rows);

		// The socket drops sends during the handshake. Reconcile the current
		// grid on ready, including after a reconnect or a drawer/dock switch.
		let sent: { id: string; cols: number; rows: number } | undefined;
		const syncGrid = () => {
			const state = useTerminalStore.getState();
			const tab = state.tabs.find((item) => item.id === tabId);
			if (!tab?.terminalId || tab.innoSessionId !== innoSessionId || (tab.status !== "connected" && tab.status !== "running")) {
				sent = undefined;
				return;
			}
			const { cols, rows } = term;
			if (sent?.id === tab.terminalId && sent.cols === cols && sent.rows === rows) return;
			state.resize(cols, rows, tabId);
			sent = { id: tab.terminalId, cols, rows };
		};
		const offConnection = useTerminalStore.subscribe((state, previous) => {
			if (state.tabs !== previous.tabs) syncGrid();
		});

		// Resize tracking. A splitter drag resizes the host every frame; refitting
		// xterm (DOM measure + canvas redraw + WS resize) at that rate drops
		// frames, so refresh periodically mid-drag.
		let resizeTimer = 0;
		const refit = () => {
			if (resizeTimer !== 0) window.clearTimeout(resizeTimer);
			resizeTimer = 0;
			try {
				fit.fit();
				syncGrid();
			} catch {
				// ignore transient layout errors
			}
		};
		const offResizeEnd = subscribeLiveLayoutResizeEnd(() => {
			if (resizeTimer !== 0) refit();
		});
		const ro = new ResizeObserver(([entry]) => {
			if (entry && (!entry.contentRect.width || !entry.contentRect.height)) {
				// Hidden hosts would otherwise shrink the PTY to a 2x1 grid.
				window.clearTimeout(resizeTimer);
				resizeTimer = 0;
				return;
			}
			if (
				isLiveLayoutResizing()
				|| document.body.classList.contains("terminal-resizing")
				|| host.closest("[data-window-expanding], [data-animate-width]")
			) {
				if (resizeTimer === 0) resizeTimer = window.setTimeout(refit, 150);
				return;
			}
			refit();
		});
		ro.observe(host);

		// React to theme switches live.
		const offTheme = useThemeStore.subscribe((state, prev) => {
			if (state.current !== prev.current) {
				term.options.theme = resolveTerminalTheme(state.current);
			}
		});

		return () => {
			if (resizeTimer !== 0) clearTimeout(resizeTimer);
			ro.disconnect();
			offResizeEnd();
			offConnection();
			offOutput();
			offClear();
			offTheme();
			inputSub.dispose();
			term.dispose();
		};
		// Intentionally re-mount xterm only when tabId/innoSessionId/workspaceId change.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [tabId, innoSessionId, workspaceId]);

	return (
		<div className={`inno-terminal-canvas-wrap relative flex-1 min-h-0 pt-2 px-3.5 pb-3 bg-[var(--inno-terminal-bg)] overflow-hidden ${className ?? ""}`}>
			<div
				ref={hostRef}
				className="inno-terminal-host w-full h-full overflow-hidden [&_.xterm]:h-full [&_.xterm]:p-0 [&_.xterm-viewport]:bg-transparent! [&_.xterm-viewport]:[scrollbar-width:thin] [&_.xterm-viewport]:[scrollbar-color:var(--inno-scrollbar-thumb)_transparent] [&_.xterm-viewport::-webkit-scrollbar]:w-1.5 [&_.xterm-viewport::-webkit-scrollbar]:h-1.5 [&_.xterm-viewport::-webkit-scrollbar-track]:bg-transparent [&_.xterm-viewport::-webkit-scrollbar-thumb]:bg-[var(--inno-scrollbar-thumb)] [&_.xterm-viewport::-webkit-scrollbar-thumb]:rounded-full [&_.xterm-viewport::-webkit-scrollbar-thumb:hover]:bg-[var(--inno-scrollbar-thumb-hover)]"
			/>
		</div>
	);
}
