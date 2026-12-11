import { describe, expect, it, vi } from "vitest";
import { desktopMenuTemplate } from "./desktop-menu.js";
import en from "../apps/inno-agent/web/src/i18n/locales/en.json";
import zh from "../apps/inno-agent/web/src/i18n/locales/zh-CN.json";

describe("desktop application menus", () => {
	it.each([["en", en.desktop.menu], ["zh-CN", zh.desktop.menu]])("uses %s labels and routes actions", (_locale, copy) => {
		const send = vi.fn();
		const menus = desktopMenuTemplate(copy, send, "win32");
		expect(menus.map((item) => item.label)).toEqual([copy.file, copy.edit, copy.view, copy.window]);
		menus[0].submenu[0].click();
		menus[2].submenu[2].click();
		menus[3].submenu[1].click();
		expect(send.mock.calls).toEqual([["newChat"], ["terminal"], ["maximize"]]);
		expect(menus[1].submenu.filter((item) => item.role).map((item) => item.role)).toEqual(["undo", "redo", "cut", "copy", "paste", "selectAll"]);
	});

	it("includes the localized application menu on macOS", () => {
		const menus = desktopMenuTemplate(zh.desktop.menu, vi.fn(), "darwin");
		expect(menus[0].label).toBe("Inno Agent");
		expect(menus[0].submenu.at(-1).label).toBe(zh.desktop.menu.quit);
		expect(menus.slice(1).map((item) => item.label)).toEqual(["文件", "编辑", "视图", "窗口"]);
	});
});
