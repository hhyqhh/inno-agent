import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { PLUGIN_ICONS } from "./PluginGlyph.js";

describe("plugin icon SVG files", () => {
	it("maps every built-in plugin to an existing valid SVG with no stray files", async () => {
		const dir = new URL("../../../public/plugin-icons/", import.meta.url);
		const diskFiles = (await readdir(dir)).filter((file) => file.endsWith(".svg")).sort();
		const referenced = Object.entries(PLUGIN_ICONS).map(([id, src]) => {
			expect(src, id).toBe(`/plugin-icons/${id}.svg`);
			return `${id}.svg`;
		}).sort();

		expect(diskFiles).toEqual(referenced);
		for (const file of referenced) {
			const svg = await readFile(new URL(file, dir), "utf8");
			expect(svg.startsWith("<svg "), file).toBe(true);
			expect(svg, file).toContain('viewBox="-1 -1 52 52"');
			expect(svg, file).not.toMatch(/currentColor|<title|="True"|="False"/);
			expect(svg.length, file).toBeLessThan(4096);
			expect(svg, file).toMatch(/(fill|stop-color)="#[0-9A-Fa-f]{3,8}"|fill="url\(/);
		}
	});
});
