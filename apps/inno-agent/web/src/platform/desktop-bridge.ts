import type { DesktopBridge } from "../types/desktop-bridge.js";

export type { DesktopBridge };

/**
 * Single entry point for accessing the Electron preload bridge (`window.innoDesktop`).
 * React components and stores should use these helpers rather than reading
 * `window.innoDesktop` directly.
 */
export function getDesktopBridge(): DesktopBridge | undefined {
	return typeof window !== "undefined" ? window.innoDesktop : undefined;
}

export function isDesktopApp(): boolean {
	return Boolean(getDesktopBridge());
}

export function isMacDesktop(): boolean {
	return typeof window !== "undefined" && Boolean(window.innoDesktop) && /Mac/i.test(window.navigator.platform);
}
