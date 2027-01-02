// @vitest-environment jsdom
import { unzipSync, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { writeWorkspaceDragVars } from "../workspace-panel-helpers.js";
import { createScrollFit } from "./ooxml-fit.js";
import { normalizeDocxForOoxmlPreview } from "./ooxml-preview-utils.js";

function makeDocx(documentXml: string): ArrayBuffer {
	const bytes = zipSync({ "word/document.xml": new TextEncoder().encode(documentXml) });
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function readDocumentXml(buf: ArrayBuffer): string {
	const files = unzipSync(new Uint8Array(buf));
	return new TextDecoder("utf-8").decode(files["word/document.xml"]);
}

describe("normalizeDocxForOoxmlPreview", () => {
	it("strips a redundant trailing page break immediately before an empty next-page section break", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Cover</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Abstract</w:t></w:r></w:p>
  </w:body>
</w:document>`;
		const normalized = normalizeDocxForOoxmlPreview(makeDocx(xml));
		const outXml = readDocumentXml(normalized);
		expect(outXml).not.toContain('w:type="page"');
		expect(outXml).toContain("sectPr");
		expect(outXml).toContain("Cover");
		expect(outXml).toContain("Abstract");
	});

	it("preserves page breaks before continuous section breaks or normal paragraphs", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:t>Page 1</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>
    <w:p><w:r><w:t>Page 2</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>
    <w:p><w:r><w:t>Page 3</w:t></w:r></w:p>
  </w:body>
</w:document>`;
		const input = makeDocx(xml);
		const normalized = normalizeDocxForOoxmlPreview(input);
		expect(normalized).toBe(input);
	});

	it("disables grid snapping for auto line spacing > 1x when a lines docGrid is present", () => {
		const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:spacing w:line="300" w:lineRule="auto"/></w:pPr>
      <w:r><w:t>1.25x line</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:spacing w:line="240" w:lineRule="auto"/></w:pPr>
      <w:r><w:t>1.0x line</w:t></w:r>
    </w:p>
    <w:sectPr><w:docGrid w:type="lines" w:linePitch="312"/></w:sectPr>
  </w:body>
</w:document>`;
		const outXml = readDocumentXml(normalizeDocxForOoxmlPreview(makeDocx(xml)));
		expect(outXml.match(/snapToGrid/g)?.length).toBe(1);
		expect(outXml).toContain('val="0"');
	});
});

describe("resize & drag reflow guards", () => {
	afterEach(() => {
		delete document.body.dataset.windowResizing;
		document.body.className = "";
		vi.unstubAllGlobals();
	});

	it("defers createScrollFit viewer.setScale calls while window resize is active and flushes once on release", () => {
		let notify!: () => void;
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(cb: () => void) {
					notify = cb;
				}
				observe() {}
				disconnect() {}
			},
		);
		const host = document.createElement("div");
		let width = 832;
		Object.defineProperty(host, "clientWidth", { get: () => width });
		let scale = 1;
		const setScale = vi.fn((next: number) => {
			scale = next;
		});
		const viewer = {
			getScale: () => scale,
			setScale,
			fitWidth: () => {
				scale = 1;
			},
		};
		const fit = createScrollFit(host);
		fit.attach(viewer);
		setScale.mockClear();

		document.body.dataset.windowResizing = "";
		width = 432;
		for (let i = 0; i < 10; i++) notify();
		expect(setScale).not.toHaveBeenCalled();

		delete document.body.dataset.windowResizing;
		flushSharedResizeCallbacks();
		expect(setScale).toHaveBeenCalledOnce();
		fit.disconnect();
	});

	it("reads all layout rects before writing CSS vars in deferred writeWorkspaceDragVars", () => {
		const ops: string[] = [];
		const layout = document.createElement("div");
		const chrome = document.createElement("div");
		const actions = document.createElement("div");
		actions.className = "inno-conversation-header-actions";
		const track = document.createElement("div");
		track.className = "inno-window-chrome-preview-tabs";
		layout.append(chrome, actions, track);

		const recordRead = (rect: Partial<DOMRect>) => () => {
			ops.push("read");
			return { left: 0, right: 200, top: 0, bottom: 40, width: 200, height: 40, x: 0, y: 0, toJSON: () => ({}), ...rect } as DOMRect;
		};
		layout.getBoundingClientRect = recordRead({ left: 10 });
		actions.getBoundingClientRect = recordRead({ left: 120, width: 80 });
		track.getBoundingClientRect = recordRead({ right: 500 });
		const origSetProperty = chrome.style.setProperty.bind(chrome.style);
		chrome.style.setProperty = ((name: string, value: string) => {
			ops.push(`write:${name}`);
			origSetProperty(name, value);
		}) as typeof chrome.style.setProperty;

		writeWorkspaceDragVars({
			layout,
			chrome,
			panel: null,
			chatPane: null,
			preview: null,
			handle: null,
			tooltipText: null,
			bounds: { top: 0, right: 0, bottom: 0, widthOffset: 0, layoutLeft: 10, hasPptx: false, hasHeavyContent: false },
			nextDragWidth: 400,
			liveWidth: 400,
			deferred: true,
			label: "400px",
		});

		const lastRead = ops.lastIndexOf("read");
		const firstWrite = ops.findIndex((op) => op.startsWith("write:"));
		expect(lastRead).toBeGreaterThanOrEqual(0);
		expect(firstWrite).toBeGreaterThan(lastRead);
	});
});
