import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { extensionOf, kindFromName } from "./chat/smart-input/kinds.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { isCodeFile } from "./workspace/start-page-utils.js";

afterEach(() => {
	cleanup();
});

describe("FileTypeIcon", () => {
	it.each([
		["approval-card-demo.txt", "note", "/tab-icons/note.svg"],
		["runtime.log", "note", "/tab-icons/note.svg"],
		["notes.md", "md", "/tab-icons/md.svg"],
		["guide.mdx", "md", "/tab-icons/md.svg"],
		["report.docx", "doc", "/tab-icons/doc.svg"],
		["paper.pdf", "pdf", "/tab-icons/pdf.svg"],
		["budget.xlsx", "sheet", "/tab-icons/sheet.svg"],
		["table.tsv", "sheet", "/tab-icons/sheet.svg"],
		["deck.pptx", "slide", "/tab-icons/slide.svg"],
		["figure.png", "image", "/tab-icons/image.svg"],
		["diagram.svg", "image", "/tab-icons/image.svg"],
		["script.py", "code", "/tab-icons/code.svg"],
		["archive.zip", "file", "/tab-icons/file.svg"],
		["LICENSE", "file", "/tab-icons/file.svg"],
	])("renders the gradient badge SVG for %s as %s", (name, expectedKind, expectedSrc) => {
		const { container } = render(
			<FileTypeIcon
				variant="badge"
				kind={kindFromName(name)}
				ext={extensionOf(name)}
				isCode={isCodeFile(name)}
				size={32}
			/>,
		);
		const img = container.querySelector<HTMLImageElement>("img.inno-file-type-icon");
		expect(img).not.toBeNull();
		expect(img?.getAttribute("src")).toBe(expectedSrc);
		expect(img?.getAttribute("data-file-icon-kind")).toBe(expectedKind);
		expect(img?.getAttribute("width")).toBe("32");
		expect(img?.getAttribute("height")).toBe("32");
	});

	it("falls back to attachment kind when no extension is provided in badge variant", () => {
		const { container } = render(<FileTypeIcon variant="badge" kind="ppt" size={28} />);
		const img = container.querySelector<HTMLImageElement>("img.inno-file-type-icon");
		expect(img?.getAttribute("src")).toBe("/tab-icons/slide.svg");
		expect(img?.getAttribute("width")).toBe("28");
	});

	it("keeps crisp Lucide SVG outlines for the default lucide variant", () => {
		const { container } = render(<FileTypeIcon kind="doc" size={14} />);
		expect(container.querySelector("svg.inno-file-type-icon")).not.toBeNull();
		expect(container.querySelector("img.inno-file-type-icon")).toBeNull();
	});
});
