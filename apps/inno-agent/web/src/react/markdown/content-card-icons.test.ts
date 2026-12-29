import { access } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
	CONTENT_CARD_ICON_ORDER,
	CONTENT_CARD_ICONS,
	formatContentCardTitle,
	resolveContentCardIcon,
} from "./content-card-icons.js";

describe("content-card-icons", () => {
	it("bundles all 9 gradient SVG icons under public/content-card-icons/", async () => {
		expect(CONTENT_CARD_ICON_ORDER).toHaveLength(9);
		const dir = new URL("../../../public/content-card-icons/", import.meta.url);
		for (const kind of CONTENT_CARD_ICON_ORDER) {
			expect(CONTENT_CARD_ICONS[kind]).toBe(`/content-card-icons/${kind}.svg`);
			await expect(access(new URL(`${kind}.svg`, dir))).resolves.toBeUndefined();
		}
	});

	it("resolves known language aliases and returns null for unmapped languages", () => {
		expect(resolveContentCardIcon("python")).toBe("/content-card-icons/py.svg");
		expect(resolveContentCardIcon("TSX")).toBe("/content-card-icons/js.svg");
		expect(resolveContentCardIcon("sh")).toBe("/content-card-icons/bash.svg");
		expect(resolveContentCardIcon("markdown")).toBe("/content-card-icons/md.svg");
		expect(resolveContentCardIcon("tsv")).toBe("/content-card-icons/csv.svg");
		expect(resolveContentCardIcon("plaintext")).toBe("/content-card-icons/txt.svg");
		expect(resolveContentCardIcon("svg")).toBe("/content-card-icons/svg.svg");
		expect(resolveContentCardIcon("jsonc")).toBe("/content-card-icons/json.svg");
		expect(resolveContentCardIcon("htm")).toBe("/content-card-icons/html.svg");
		expect(resolveContentCardIcon("sql")).toBeNull();
		expect(resolveContentCardIcon("")).toBeNull();
	});

	it("formats friendly display titles for code and plain-text cards", () => {
		expect(formatContentCardTitle("python")).toBe("Python");
		expect(formatContentCardTitle("typescript")).toBe("TypeScript");
		expect(formatContentCardTitle("bash")).toBe("Shell");
		expect(formatContentCardTitle("json")).toBe("JSON");
		expect(formatContentCardTitle("txt", "纯文本")).toBe("纯文本");
		expect(formatContentCardTitle("", "纯文本")).toBe("纯文本");
		expect(formatContentCardTitle("rust")).toBe("rust");
	});
});
