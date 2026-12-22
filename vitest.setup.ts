import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.INNO_DATA_DIR = join(tmpdir(), `inno-agent-vitest-${process.pid}`);

// jsdom does not implement ResizeObserver or Element.prototype.scrollIntoView,
// which cmdk relies on for list height measurement and keyboard navigation.
if (typeof window !== "undefined") {
	if (typeof globalThis.ResizeObserver === "undefined") {
		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
	if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = () => {};
	}
}
