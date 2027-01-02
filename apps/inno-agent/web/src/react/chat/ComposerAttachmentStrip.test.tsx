// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localPendingUpload, workspacePendingUpload, type PendingUpload } from "./composer-utils.js";
import { createComposerRuntime, notifyRuntime, type ComposerRuntime } from "./composer/composer-runtime.js";
import { ChatComposerSection } from "./ChatComposerSection.js";
import { clearNotices, NoticeHost } from "../ui/index.js";
import { useMcpStore } from "../../stores/mcp-store.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { ComposerAttachmentsHost } from "./ComposerAttachmentsHost.js";
import "../../i18n/index.js";

function UploadHarness({ uploads, onRemove }: { uploads: PendingUpload[]; onRemove: () => void }) {
	return <ComposerAttachmentsHost uploads={uploads} inlineImages={[]} pasteBlocks={[]} workspaceFiles={[]} locked={false}
		onOpenWorkspaceFile={vi.fn()} actions={{
			remove: onRemove, clearAll: vi.fn(), retryUpload: vi.fn(), moveToFront: vi.fn(),
			saveText: vi.fn(), insertText: vi.fn(), insertBubble: vi.fn(),
		}} />;
}

const originalSettings = useSettingsStore.getState().settings;
afterEach(() => {
	cleanup();
	clearNotices();
	useSettingsStore.setState({ settings: originalSettings });
	vi.restoreAllMocks();
});

function workspaceUpload(id: number, path: string): PendingUpload {
	return {
		id,
		fileName: path.split("/").pop() ?? path,
		path,
		source: "workspace",
		status: "ready",
		pct: 100,
	};
}

function chipFor(name: string): HTMLElement {
	const chip = screen.getByText(name).closest(".inno-attachment-card");
	expect(chip).not.toBeNull();
	return chip as HTMLElement;
}

describe("ComposerAttachmentStrip", () => {
	it("does not transfer a removed drag opacity to the next chip", () => {
		const transfer = {
			setData: vi.fn(),
			setDragImage: vi.fn(),
			effectAllowed: "",
		};
		const first = workspaceUpload(1, "first.pdf");
		const second = workspaceUpload(2, "second.pdf");
		const props = {
			onRemove: vi.fn(),
			uploads: [first, second],
		};
		const { rerender } = render(<UploadHarness {...props} />);

		const firstChip = chipFor("first");
		fireEvent.dragStart(firstChip, { dataTransfer: transfer });
		expect(firstChip.className).toContain("is-dragging");
		expect(transfer.setData).toHaveBeenCalledWith("text/plain", "ws:first.pdf");
		expect(transfer.setData).toHaveBeenCalledWith("application/x-inno-file", JSON.stringify({ name: "first.pdf", path: "first.pdf", source: "workspace" }));

		// Dropping onto a smart bubble can unmount the source before its native
		// dragend event fires. The remaining chip must stay fully visible.
		rerender(<UploadHarness {...props} uploads={[second]} />);
		expect(chipFor("second").className).not.toContain("is-dragging");
	});

	it("clears drag opacity when the window finishes the drag", () => {
		const transfer = {
			setData: vi.fn(),
			setDragImage: vi.fn(),
			effectAllowed: "",
		};
		const file = workspaceUpload(3, "file.pdf");
		render(<UploadHarness uploads={[file]} onRemove={vi.fn()} />);

		const chip = chipFor("file");
		fireEvent.dragStart(chip, { dataTransfer: transfer });
		fireEvent(window, new Event("dragend"));
		expect(chip.className).not.toContain("is-dragging");
	});

	it("downloads active document local uploads (.html/.svg) instead of opening a same-origin blob tab", () => {
		const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
		const createUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:http://localhost/test-id");
		const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

		try {
			const htmlFile = new File(["<script>alert(1)</script>"], "xss-page.html", { type: "text/html" });
			const svgFile = new File(["<svg onload='alert(1)'/>"], "xss-icon.svg", { type: "image/svg+xml" });
			const pngFile = new File([new Uint8Array([1, 2, 3])], "safe-photo.png", { type: "image/png" });
			const uploads: PendingUpload[] = [
				{ id: 10, fileName: "xss-page.html", path: "xss-page.html", source: "local", status: "ready", pct: 100, file: htmlFile },
				{ id: 11, fileName: "xss-icon.svg", path: "xss-icon.svg", source: "local", status: "ready", pct: 100, file: svgFile },
				{ id: 12, fileName: "safe-photo.png", path: "safe-photo.png", source: "local", status: "ready", pct: 100, file: pngFile },
			];
			render(<UploadHarness uploads={uploads} onRemove={vi.fn()} />);

			fireEvent.click(chipFor("xss-page").querySelector("button")!);
			fireEvent.click(chipFor("xss-icon").querySelector("button")!);
			expect(openSpy).not.toHaveBeenCalled();
			expect(clickSpy).toHaveBeenCalledTimes(2);

			fireEvent.click(chipFor("safe-photo").querySelector("button")!);
			expect(openSpy).toHaveBeenCalledTimes(1);
			expect(openSpy).toHaveBeenCalledWith("blob:http://localhost/test-id", "_blank", "noopener");
		} finally {
			openSpy.mockRestore();
			createUrlSpy.mockRestore();
			revokeSpy.mockRestore();
			clickSpy.mockRestore();
		}
	});
});

function composer(runtime: ComposerRuntime, allowRightClick = true) {
	runtime.slashCommands = [];
	const settings: InnoSettings = {
		defaultProvider: "", defaultModel: "", providers: {},
		smartInput: {
			enabled: true, allowDrag: true, allowRightClick, allowAgentCommands: true, allowMcpKeywords: true,
			rules: [{ id: "pdf", keyword: "文档", isPreset: true, enabled: true, extensions: [".pdf"], allExtensions: false, excludeExtensions: [] }],
		},
		promptAssist: { predictEnabled: false, optimizeEnabled: false },
	};
	useSettingsStore.setState({ settings });
	const preview = vi.fn();
	const view = render(
		<ChatComposerSection
			runtime={runtime} isWelcome placeholder="输入消息…" currentSessionId={null} openingSessionId={null}
			contextUsageRevision={0} workspacesList={[]} wsMode="existing" wsExistingId="ws" uploadWorkspaceId="ws"
			activeWorkspaceId="ws" hasConversationStatus={false} chatIsSending={false} chatIsLoadingHistory={false}
			chatMessageCount={0} canReconnect={false} hasPendingQuestion={false} layoutShiftKey={0}
			buildSessionInput={() => ({ workspaceId: "ws" })} onWsError={vi.fn()} onUploadingChange={vi.fn()}
			onPinBottomForSend={vi.fn()} onSyncComposerClearance={vi.fn()} onOpenFilePreview={preview} onOpenSkillPanel={vi.fn()}
		/>,
	);
	return { view, preview, input: view.container.querySelector<HTMLTextAreaElement>("#chat-input")! };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("composer attachment interactions", () => {
	it("commits the first drop in one layout step, skips motion when reduced and never scales the editor", () => {
		const runtime = createComposerRuntime();
		const { view, input } = composer(runtime);
		const strip = view.container.querySelector<HTMLElement>(".inno-composer-attachments")!;
		const card = view.container.querySelector<HTMLElement>(".inno-composer-card")!;
		const surface = view.container.querySelector<HTMLElement>(".inno-composer-surface")!;
		const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }));
		const original = Element.prototype.animate;
		const motion = document.documentElement.dataset.reduceMotion;
		try {
			document.documentElement.dataset.reduceMotion = "off";
			Object.defineProperty(Element.prototype, "animate", { value: animate, configurable: true });
			vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => {
				const h = strip.style.gridTemplateRows === "1fr" ? 162 : 100;
				return new DOMRect(0, 300 - h, 620, h);
			});
			const drop = () => fireEvent.drop(input, { dataTransfer: { types: ["Files"], files: [new File(["x"], "a.pdf")] } });
			drop();
			expect(runtime.uploads).toHaveLength(1);
			expect(strip.style.gridTemplateRows).toBe("1fr");
			expect(animate.mock.contexts).toContain(surface);
			expect(animate.mock.contexts).not.toContain(input);
			expect(animate.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ gridTemplateRows: expect.anything() }));
			document.documentElement.dataset.reduceMotion = "on";
			animate.mockClear();
			fireEvent.click(button(/移除上传/));
			expect(strip.style.gridTemplateRows).toBe("0fr");
			drop();
			expect(strip.style.gridTemplateRows).toBe("1fr");
			expect(animate).not.toHaveBeenCalled();
		} finally {
			if (motion === undefined) delete document.documentElement.dataset.reduceMotion;
			else document.documentElement.dataset.reduceMotion = motion;
			if (original) Object.defineProperty(Element.prototype, "animate", { value: original, configurable: true });
			else Reflect.deleteProperty(Element.prototype, "animate");
		}
	});

	it("creates text from the plus menu and closes the manager when its last row is removed", () => {
		vi.spyOn(useSkillsStore.getState(), "load").mockResolvedValue(undefined);
		vi.spyOn(useMcpStore.getState(), "load").mockResolvedValue(undefined);
		const runtime = createComposerRuntime();
		composer(runtime);
		fireEvent.click(button("上传文件到工作区"));
		expect(screen.queryByText("管理全部附件")).toBeNull();
		fireEvent.click(screen.getByRole("option", { name: "添加长文本" }));
		fireEvent.change(screen.getByRole("textbox", { name: "添加长文本" }), { target: { value: "材料" } });
		fireEvent.click(button("保存"));
		expect(runtime.pasteBlocks).toEqual([{ id: 0, text: "材料" }]);
		fireEvent.click(button("上传文件到工作区"));
		fireEvent.click(screen.getByRole("option", { name: /管理全部附件.*1/ }));
		fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /移除粘贴内容/ }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(runtime.pasteBlocks).toEqual([]);
	});

	it("opens overflow, reorders within a group, clears and restores without duplicating re-added workspace paths", () => {
		const runtime = createComposerRuntime();
		runtime.uploads = ["a.pdf", "b.md", "c.doc", "d.txt", "e.csv"].map(workspacePendingUpload);
		const { preview } = composer(runtime);
		render(<NoticeHost />);
		fireEvent.click(button("a.pdf"));
		expect(preview).toHaveBeenCalledWith("a.pdf");
		fireEvent.click(button("+1 全部"));
		const list = within(screen.getByRole("dialog", { name: "待发送的附件" }));
		const row = list.getByRole("button", { name: "a.pdf" }).parentElement!;
		const frame = row.closest(".border")!;
		expect(frame).toBe(row.parentElement);
		expect(frame.classList.contains("inno-stable-scroll")).toBe(false);
		expect(frame.closest(".overflow-y-auto")?.classList.contains("inno-stable-scroll")).toBe(true);
		expect(row.classList.contains("hover:bg-inno-surface-muted")).toBe(true);
		fireEvent.click(list.getByRole("button", { name: "移至同类最前 · e.csv" }));
		expect(runtime.uploads[0].path).toBe("e.csv");
		fireEvent.click(list.getByRole("button", { name: "移除全部" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(runtime.uploads).toHaveLength(0);
		act(() => {
			runtime.uploads = [workspacePendingUpload("b.md")];
			notifyRuntime(runtime);
		});
		fireEvent.click(button("撤销"));
		expect(runtime.uploads.map((item) => item.path)).toEqual(["e.csv", "a.pdf", "c.doc", "d.txt", "b.md"]);
	});

	it("prioritizes failed uploads, blocks in-flight actions and only re-arms the failed file", () => {
		const runtime = createComposerRuntime();
		const ready = workspacePendingUpload("a.pdf");
		const failed = localPendingUpload(new File(["x"], "bad.txt"));
		failed.status = "failed";
		const progress = localPendingUpload(new File(["x"], "busy.txt"));
		progress.status = "uploading";
		progress.pct = 61;
		runtime.uploads = [ready, progress, failed];
		const { view } = composer(runtime);
		expect(view.container.querySelector(".inno-attachment-card")).toBe(chipFor("bad"));
		expect(chipFor("busy").draggable).toBe(false);
		expect(button("busy.txt").hasAttribute("disabled")).toBe(true);
		expect(screen.getByText("61%")).toBeTruthy();
		fireEvent.click(button(/重试上传.*bad/));
		expect(runtime.uploads[2]).toMatchObject({ id: failed.id, status: "ready", pct: 0 });
		expect(runtime.uploads[1]).toBe(progress);
		expect(chipFor("bad").draggable).toBe(true);
	});

	it("edits a text attachment, rejects blanks and reverses insertion at the original selection", () => {
		const runtime = createComposerRuntime();
		runtime.draftRef.current = "头选区尾";
		runtime.pasteBlocks = [{ id: 3, text: "初稿" }];
		const { input } = composer(runtime);
		render(<NoticeHost />);
		fireEvent.click(button("初稿"));
		const editor = screen.getByRole("textbox", { name: "编辑长文本" });
		fireEvent.change(editor, { target: { value: "  " } });
		expect(button("保存").hasAttribute("disabled")).toBe(true);
		expect(button("插入正文").hasAttribute("disabled")).toBe(true);
		fireEvent.change(editor, { target: { value: "内容\n第二行" } });
		expect(screen.getByText("6 字 · 2 行")).toBeTruthy();
		fireEvent.click(button("保存"));
		expect(runtime.pasteBlocks).toEqual([{ id: 3, text: "内容\n第二行" }]);
		input.setSelectionRange(1, 3);
		fireEvent.click(button("内容"));
		fireEvent.click(button("插入正文"));
		expect(input.value).toBe("头内容\n第二行尾");
		expect(runtime.draftRef.current).toBe(input.value);
		expect(runtime.pasteBlocks).toHaveLength(0);
		fireEvent.click(button("撤销"));
		expect(input.value).toBe("头选区尾");
		expect(runtime.pasteBlocks[0].id).toBe(3);
		fireEvent.click(button("内容"));
		fireEvent.click(button("移除"));
		expect(runtime.pasteBlocks).toHaveLength(0);
	});

	it("previews and restores the correct same-name inline image", () => {
		const runtime = createComposerRuntime();
		const images = [1, 2].map((id) => ({ id, name: "image.png", data: "AAAA", mimeType: "image/png", previewUrl: `blob:img-${id}` }));
		runtime.inlineImages = images;
		composer(runtime);
		render(<NoticeHost />);
		fireEvent.click(screen.getAllByRole("button", { name: "image.png" })[1]);
		const dialog = within(screen.getByRole("dialog", { name: "查看大图" }));
		expect(dialog.getByRole("img").getAttribute("src")).toBe("blob:img-2");
		fireEvent.click(dialog.getByRole("button", { name: "移除" }));
		expect(runtime.inlineImages).toEqual([images[0]]);
		fireEvent.click(button("撤销"));
		expect(runtime.inlineImages).toEqual(images);
	});

	it.each(["reset", "switch"] as const)("ignores an old undo after a draft %s", (operation) => {
		const runtime = createComposerRuntime();
		runtime.uploads = [workspacePendingUpload("a.pdf")];
		const { view } = composer(runtime);
		render(<NoticeHost />);
		fireEvent.click(button(/移除上传/));
		if (operation === "reset") {
			act(() => {
				runtime.draftResetEpoch++;
				notifyRuntime(runtime);
			});
		} else {
			view.unmount();
			composer(createComposerRuntime("session:other"));
		}
		fireEvent.click(button("撤销"));
		expect(runtime.uploads).toEqual([]);
		expect(screen.queryByText("a")).toBeNull();
	});

	it("keeps normal context actions when right-click bubbles are disabled", () => {
		const runtime = createComposerRuntime();
		runtime.uploads = [workspacePendingUpload("a.pdf")];
		composer(runtime, false);
		fireEvent.contextMenu(button("a.pdf"));
		expect(screen.queryByRole("menuitem", { name: "插入为气泡" })).toBeNull();
		expect(screen.getByRole("menuitem", { name: "复制文件名" })).toBeTruthy();
	});

	it("inserts a matching file as a bubble and never folds bound tokens or IME composition", () => {
		const runtime = createComposerRuntime();
		runtime.uploads = [workspacePendingUpload("a.pdf")];
		const { input } = composer(runtime);
		fireEvent.input(input, { target: { value: "长".repeat(2001) } });
		expect(button("收为长文本")).toBeTruthy();
		fireEvent.compositionStart(input);
		expect(screen.queryByText("收为长文本")).toBeNull();
		fireEvent.compositionEnd(input);
		expect(button("收为长文本")).toBeTruthy();
		fireEvent.contextMenu(button("a.pdf"));
		fireEvent.click(screen.getByRole("menuitem", { name: "插入为气泡" }));
		expect(button("文档: a.pdf")).toBeTruthy();
		expect(runtime.uploads).toHaveLength(0);
		expect(screen.queryByText("收为长文本")).toBeNull();
	});

	it.each([true, false])("folds a long draft and only undoes it while the input is empty (%s)", (empty) => {
		const runtime = createComposerRuntime();
		const text = "一行\n".repeat(20);
		const { input } = composer(runtime);
		render(<NoticeHost />);
		fireEvent.input(input, { target: { value: text } });
		fireEvent.click(button("收为长文本"));
		expect(input.value).toBe("");
		expect(runtime.pasteBlocks[0].text).toBe(text);
		if (!empty) fireEvent.input(input, { target: { value: "新内容" } });
		fireEvent.click(button("撤销"));
		expect(input.value).toBe(empty ? text : "新内容");
		expect(runtime.pasteBlocks).toHaveLength(empty ? 0 : 1);
	});
});
