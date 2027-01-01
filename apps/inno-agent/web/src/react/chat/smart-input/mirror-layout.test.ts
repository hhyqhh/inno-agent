// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { MirrorLayoutController } from "./mirror-layout.js";

describe("MirrorLayoutController", () => {
	it("keeps mirror and hit-layer geometry aligned with the textarea", () => {
		const textarea = document.createElement("textarea");
		const mirror = document.createElement("div");
		const hitLayer = document.createElement("div");
		Object.defineProperty(textarea, "clientWidth", { configurable: true, value: 180 });
		Object.defineProperty(textarea, "offsetWidth", { configurable: true, value: 200 });
		document.body.append(textarea, mirror, hitLayer);

		const layout = new MirrorLayoutController({
			textarea,
			mirror,
			hitLayer,
			isDetached: () => false,
			getSlots: () => [],
		});

		try {
			layout.renderMirror("hello", [], []);
			layout.syncLayerLayout([], [], () => undefined, () => undefined);
			expect(mirror.textContent).toBe("hello\n");
			expect(mirror.style.right).toBe("20px");
			expect(hitLayer.style.right).toBe("20px");

			textarea.scrollTop = 24;
			layout.syncLayerLayout([], [], () => undefined, () => undefined);
			expect(mirror.style.transform).toBe("translateY(-24px)");
			expect(hitLayer.style.transform).toBe("translateY(-24px)");
		} finally {
			textarea.remove();
			mirror.remove();
			hitLayer.remove();
		}
	});
});
