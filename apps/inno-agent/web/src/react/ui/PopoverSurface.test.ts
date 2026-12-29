// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAC_TITLEBAR_COLLISION_TOP, withMacTopCollisionPadding } from "./PopoverSurface.js";

describe("withMacTopCollisionPadding", () => {
	const originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");

	afterEach(() => {
		vi.unstubAllGlobals();
		if (originalPlatform) Object.defineProperty(window.navigator, "platform", originalPlatform);
	});

	it("leaves padding unchanged outside macOS Electron", () => {
		vi.stubGlobal("innoDesktop", undefined);
		expect(withMacTopCollisionPadding(8)).toBe(8);
		expect(withMacTopCollisionPadding({ top: 24, right: 8, bottom: 8, left: 8 })).toEqual({
			top: 24,
			right: 8,
			bottom: 8,
			left: 8,
		});
	});

	it("lifts top collision padding to clear macOS traffic lights while preserving other edges", () => {
		Object.defineProperty(window.navigator, "platform", { configurable: true, value: "MacIntel" });
		vi.stubGlobal("innoDesktop", {});

		expect(withMacTopCollisionPadding(8)).toEqual({
			top: MAC_TITLEBAR_COLLISION_TOP,
			right: 8,
			bottom: 8,
			left: 8,
		});
		expect(withMacTopCollisionPadding({ top: 24, right: 8, bottom: 8, left: 8 })).toEqual({
			top: MAC_TITLEBAR_COLLISION_TOP,
			right: 8,
			bottom: 8,
			left: 8,
		});
		expect(withMacTopCollisionPadding({ top: 64, right: 8 })).toEqual({
			top: 64,
			right: 8,
		});
	});
});
