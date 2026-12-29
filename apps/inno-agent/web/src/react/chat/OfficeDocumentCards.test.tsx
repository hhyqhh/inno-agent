import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { OfficeDocumentCards } from "./OfficeDocumentCards.js";

vi.mock("react-i18next", () => {
	const t = (key: string, fallback?: string, vars?: Record<string, unknown>) => {
		const template = fallback ?? key;
		if (!vars) return template;
		return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => String(vars[name] ?? match));
	};
	return { useTranslation: () => ({ t }) };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute("data-theme"); });

describe.each(["light", "dark"])("final Office cards in %s theme", (theme) => {
	it("shows each document type and opens only after a click", async () => {
		document.documentElement.setAttribute("data-theme", theme);
		vi.stubGlobal("innoDesktop", undefined);
		const onOpen = vi.fn();
		const files = [
			{ path: "docs/report.docx", workspaceId: "owner", kind: "doc" as const, type: "Word" },
			{ path: "slides.pptx", workspaceId: "owner", kind: "ppt" as const, type: "PowerPoint" },
			{ path: "budget.xlsx", workspaceId: "owner", kind: "xls" as const, type: "Excel" },
		];
		const { container } = render(<OfficeDocumentCards files={files} onOpen={onOpen} />);
		for (const file of files) expect(screen.getByText(file.type)).toBeTruthy();
		expect(
			Array.from(container.querySelectorAll<HTMLImageElement>("img.inno-file-type-icon")).map((img) => img.getAttribute("src")),
		).toEqual(["/tab-icons/doc.svg", "/tab-icons/slide.svg", "/tab-icons/sheet.svg"]);
		expect(onOpen).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "report.docx" }));
		expect(onOpen).toHaveBeenCalledExactlyOnceWith(files[0]);
		fireEvent.keyDown(screen.getAllByRole("button", { name: "打开方式" })[1]!, { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "在文件预览中打开（默认）" }));
		expect(onOpen).toHaveBeenLastCalledWith(files[1]);
		fireEvent.click(screen.getAllByRole("button", { name: "打开" })[2]!);
		expect(onOpen).toHaveBeenLastCalledWith(files[2]);
	});

	it("renders general generated file types and collapses beyond 3 files by default", () => {
		document.documentElement.setAttribute("data-theme", theme);
		vi.stubGlobal("innoDesktop", undefined);
		const onOpen = vi.fn();
		const files = [
			{ path: "simple.svg", workspaceId: "owner", kind: "image" as const, type: "SVG" },
			{ path: "docs/notes.md", workspaceId: "owner", kind: "doc" as const, type: "Markdown" },
			{ path: "app.py", workspaceId: "owner", kind: "file" as const, type: "Python" },
			{ path: "index.html", workspaceId: "owner", kind: "file" as const, type: "HTML" },
			{ path: "report.pdf", workspaceId: "owner", kind: "pdf" as const, type: "PDF" },
		];
		const { container } = render(<OfficeDocumentCards files={files} onOpen={onOpen} />);
		expect(
			Array.from(container.querySelectorAll<HTMLImageElement>("img.inno-file-type-icon")).map((img) => img.getAttribute("src")),
		).toEqual(["/tab-icons/image.svg", "/tab-icons/md.svg", "/tab-icons/code.svg"]);
		expect(screen.queryByRole("button", { name: "index.html" })).toBeNull();
		expect(screen.queryByRole("button", { name: "report.pdf" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "展开其余 2 个文件" }));
		expect(screen.getByRole("button", { name: "index.html" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "report.pdf" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "收起多余文件" }));
		expect(screen.queryByRole("button", { name: "index.html" })).toBeNull();
	});
});
