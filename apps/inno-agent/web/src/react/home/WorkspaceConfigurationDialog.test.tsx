import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearNotices, NoticeHost, TooltipProvider } from "../ui/index.js";
import { WorkspaceConfigurationDialog } from "./WorkspaceConfigurationDialog.js";

const mocks = vi.hoisted(() => ({
	listSkills: vi.fn(), listSkillLibrary: vi.fn(), generateWorkspaceDraft: vi.fn(),
	getWorkspaceLocation: vi.fn(),
	importFromLibrary: vi.fn(), createWorkspace: vi.fn(), updateWorkspace: vi.fn(), updateLocation: vi.fn(),
}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: { name?: string; count?: number; copied?: number }) =>
			params?.name
				? `${key} ${params.name}`
				: params?.count !== undefined
					? `${key} ${params.count}`
					: params?.copied !== undefined
						? `${key} ${params.copied}`
						: key,
	}),
}));
vi.mock("../../api/skills.js", () => ({ listSkills: mocks.listSkills, listSkillLibrary: mocks.listSkillLibrary }));
vi.mock("../../api/workspaces.js", () => ({
	generateWorkspaceDraft: mocks.generateWorkspaceDraft,
	getWorkspaceLocation: mocks.getWorkspaceLocation,
}));
vi.mock("../../stores/skills-store.js", () => ({ useSkillsStore: { getState: () => ({ importFromLibrary: mocks.importFromLibrary }) } }));
vi.mock("../../stores/workspaces-store.js", () => ({ useWorkspacesStore: { getState: () => ({ create: mocks.createWorkspace, update: mocks.updateWorkspace, updateLocation: mocks.updateLocation }) } }));

const localSkill = { name: "local-lesson", description: "Lesson", enabled: true, loaded: true };
const librarySkill = { name: "Exam2Knowledge", description: "Prepare exam lessons", installed: false };
const localAlternative = { name: "class-exam-review", description: "Review exam questions", installed: true };
const libraryAlternative = { name: "math-tutor", description: "Explain math", installed: false };

beforeAll(() => {
	if (!HTMLDialogElement.prototype.showModal) {
		HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
		HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
	}
});

beforeEach(() => {
	vi.resetAllMocks();
	clearNotices();
	mocks.listSkills.mockResolvedValue([localSkill, { ...localAlternative, enabled: true, loaded: true }]);
	mocks.listSkillLibrary.mockResolvedValue([librarySkill, libraryAlternative]);
	mocks.generateWorkspaceDraft.mockResolvedValue({
		name: "Math", purpose: "Prepare classes", skillNames: [localSkill.name], linkedWorkspaceIds: [], librarySkills: [librarySkill],
		alternativeSkills: [localAlternative, libraryAlternative],
	});
	mocks.createWorkspace.mockResolvedValue({ id: "math" });
	mocks.updateWorkspace.mockResolvedValue({ id: "ws-edit", name: "Updated Math" });
});

afterEach(() => {
	vi.unstubAllGlobals();
	clearNotices();
	cleanup();
});

async function generate(theme: "light" | "dark") {
	render(<TooltipProvider><div data-theme={theme}><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={vi.fn()} /></div></TooltipProvider>);
	fireEvent.change(screen.getByRole("textbox", { name: "home.description" }), { target: { value: "Math lesson planning" } });
	fireEvent.click(screen.getByRole("button", { name: "home.generate" }));
	await screen.findByText("home.reviewBannerTitle");
	fireEvent.click(screen.getByRole("tab", { name: /workspace\.navSkills/ }));
	return screen.findByRole("button", { name: `home.importSkill ${librarySkill.name}` });
}

describe("workspace skill recommendations", () => {
	it.each(["light", "dark"] as const)("offers a recommended import in %s and keeps it selected when the catalog finishes loading", async (theme) => {
		let finishCatalog!: (items: typeof librarySkill[]) => void;
		mocks.listSkillLibrary.mockReturnValue(new Promise((resolve) => { finishCatalog = resolve; }));
		mocks.importFromLibrary.mockResolvedValue({ ...localSkill, name: "exam2knowledge" });

		const importButton = await generate(theme);
		expect(within(importButton.closest(".inno-ws-skill-item")!).getByText("home.recommended")).toBeTruthy();
		const alternative = screen.getByRole<HTMLInputElement>("checkbox", { name: "class-exam-review home.alternativeSkill" });
		expect(alternative.checked).toBe(false);
		const alternativeImport = screen.getByRole("button", { name: "home.importSkill math-tutor" });
		expect(within(alternativeImport.closest(".inno-ws-skill-item")!).getByText("home.alternativeSkill")).toBeTruthy();
		fireEvent.click(importButton);
		const checkbox = await screen.findByRole<HTMLInputElement>("checkbox", { name: /^exam2knowledge/ });
		expect(checkbox.checked).toBe(true);
		await act(async () => finishCatalog([librarySkill]));
		expect(screen.queryByRole("button", { name: `home.importSkill ${librarySkill.name}` })).toBeNull();
		fireEvent.click(alternative);

		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({
			skillNames: [localSkill.name, "exam2knowledge", localAlternative.name],
		})));
	});

	it("shows the enabled catalog in all mode even with recommendations, then restores the selection", async () => {
		await generate("light");
		const changeScope = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
		fireEvent.click(screen.getByRole("checkbox", { name: "class-exam-review home.alternativeSkill" }));
		changeScope("home.skillScopeAll");
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(screen.queryByRole("button", { name: /home.importSkill/ })).toBeNull();
		expect(screen.queryByRole("tab", { name: "home.skillFilterRecommended" })).toBeNull();
		expect(screen.getByRole("button", { name: "workspace.skillDetail local-lesson" })).toBeTruthy();
		changeScope("home.skillScopeSelected");
		expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "class-exam-review home.alternativeSkill" }).checked).toBe(true);
		expect(screen.getByRole("button", { name: "home.importSkill Exam2Knowledge" })).toBeTruthy();
		changeScope("home.skillScopeAll");
		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({ skillScope: "all" })));
	});

	it("searches linked workspaces by purpose and preserves links across filters", async () => {
		const existing = { id: "science", name: "Lab", relPath: "science", isTemp: false, purpose: "Physics", createdAt: "", updatedAt: "" };
		render(<TooltipProvider><WorkspaceConfigurationDialog
			workspaces={[existing, { ...existing, id: "math", name: "Math", purpose: "Geometry" }]}
			onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		fireEvent.change(screen.getByRole("textbox", { name: /home.name/ }), { target: { value: "Notes" } });
		fireEvent.click(screen.getByRole("tab", { name: "workspace.navLinks" }));
		fireEvent.change(screen.getByRole("textbox", { name: "workspace.searchPlaceholder" }), { target: { value: "physics" } });
		expect(screen.queryByRole("checkbox", { name: "Math" })).toBeNull();
		fireEvent.click(screen.getByText("Lab"));
		fireEvent.click(screen.getByRole("button", { name: "home.clearSearch" }));
		fireEvent.click(screen.getByRole("radio", { name: "home.linkedCount 1" }));
		expect(screen.queryByRole("checkbox", { name: "Math" })).toBeNull();
		expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Lab" }).checked).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "workspace.newWorkspace" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({ linkedWorkspaceIds: ["science"] })));
	});

	it("saves the local recommendation without importing an unselected library skill", async () => {
		await generate("light");
		fireEvent.click(screen.getByRole("button", { name: "workspace.nextStep" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.newWorkspace" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({ skillNames: [localSkill.name] })));
		expect(mocks.importFromLibrary).not.toHaveBeenCalled();
	});

	it("defaults pin-to-home to checked and fills description from starter prompts", async () => {
		const onSaved = vi.fn();
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={onSaved} /></TooltipProvider>);
		fireEvent.click(screen.getByRole("button", { name: /home.starterLessonTitle/ }));
		expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "home.description" }).value).toBe("home.starterLesson");

		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		const pinCheckbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "home.pin" });
		expect(pinCheckbox.checked).toBe(true);

		fireEvent.change(screen.getByRole("textbox", { name: /home\.name/ }), { target: { value: "Math Prep" } });
		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: "math" }, true));
		expect(await screen.findByText("workspace.createdNotice Math Prep")).toBeTruthy();
	});

	it("supports inline AI skill suggestions in edit mode via the Skills section", async () => {
		const onSaved = vi.fn();
		const existing = { id: "ws-edit", name: "Math Studio", relPath: "ws-edit", isTemp: false, purpose: "Study", skillNames: [localSkill.name], privateSkillNames: ["lean-setup"], linkedWorkspaceIds: [], createdAt: "", updatedAt: "" };
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspace={existing} workspaces={[existing]} onClose={vi.fn()} onSaved={onSaved} /></TooltipProvider>);

		expect(screen.queryByRole("button", { name: "workspace.navAiDescribe" })).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: /workspace\.navSkills/ }));
		expect(screen.getByText("lean-setup")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "home.aiRecommendSkills" }));
		fireEvent.change(screen.getByRole("textbox", { name: "home.description" }), { target: { value: "Exam review" } });
		fireEvent.click(screen.getByRole("button", { name: "home.aiRecommendAction" }));

		expect(await screen.findByRole("button", { name: `home.importSkill ${librarySkill.name}` })).toBeTruthy();
		fireEvent.click(screen.getByRole("checkbox", { name: localSkill.name }));
		fireEvent.click(screen.getByRole("button", { name: "common.save" }));
		await waitFor(() => expect(mocks.updateWorkspace).toHaveBeenCalledWith("ws-edit", expect.objectContaining({
			name: "Math Studio",
			skillNames: [],
		})));
		expect(onSaved).toHaveBeenCalledWith({ id: "ws-edit", name: "Updated Math" }, false);
		expect(screen.queryByText(/workspace\.createdNotice/)).toBeNull();
	});

	it("opens manual setup without AI, supports jumping, going back and undoing a reset", async () => {
		render(<TooltipProvider><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
		expect(screen.queryByRole("tablist")).toBeNull();
		click(/workspace.customize/);
		expect(within(screen.getByRole("banner")).getAllByRole("tab")).toHaveLength(3);
		fireEvent.change(screen.getByRole("textbox", { name: /home.name/ }), { target: { value: "Manual" } });
		fireEvent.click(screen.getByRole("tab", { name: "workspace.navLinks" }));
		click("workspace.prevStep");
		expect(screen.getByRole("tab", { name: "workspace.navSkills", selected: true })).toBeTruthy();
		click("workspace.prevStep");
		click("workspace.backToStart");
		click(/workspace.customize/);
		click("workspace.resetDraft");
		click("workspace.undoReset");
		expect(screen.getByRole<HTMLInputElement>("textbox", { name: /home.name/ }).value).toBe("Manual");
		expect(mocks.generateWorkspaceDraft).not.toHaveBeenCalled();
		click("workspace.createDirectly");
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({ name: "Manual" })));
	});

	it("keeps manual and generated drafts independent and resumes without a second request", async () => {
		await generate("light");
		fireEvent.click(screen.getByRole("button", { name: "home.reviseDescription" }));
		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		expect(screen.getByRole<HTMLInputElement>("textbox", { name: /home.name/ }).value).toBe("");
		fireEvent.click(screen.getByRole("button", { name: "workspace.backToStart" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.resume" }));
		expect(screen.getByRole<HTMLInputElement>("textbox", { name: /home.name/ }).value).toBe("Math");
		expect(mocks.generateWorkspaceDraft).toHaveBeenCalledTimes(1);
	});

	it("keeps a native folder selection across mode changes and sends its grant only in local mode", async () => {
		const pickWorkspaceDirectory = vi.fn().mockResolvedValue({ canceled: false, path: "/example/Notes", grantToken: "grant" });
		vi.stubGlobal("innoDesktop", { pickWorkspaceDirectory });
		render(<TooltipProvider><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		const mode = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
		mode("workspace.locationModeExternal");
		fireEvent.click(screen.getByRole("button", { name: "workspace.chooseFolder" }));
		const confirmDialog = await screen.findByRole("alertdialog", { name: "workspace.locationPickTitle" });
		expect(within(confirmDialog).getByRole("button", { name: "workspace.locationBindDirectly" }).className).toContain("inno-primary-button");
		expect(within(confirmDialog).getByRole("button", { name: "workspace.locationCreateCopy" }).className).toContain("inno-secondary-button");
		fireEvent.click(within(confirmDialog).getByRole("button", { name: "workspace.locationBindDirectly" }));
		await screen.findByText("/example/Notes");
		mode("workspace.locationModeManaged");
		expect(screen.queryByText("/example/Notes")).toBeNull();
		mode("workspace.locationModeExternal");
		expect(screen.getByText("/example/Notes")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({
			name: "Notes", externalPath: "/example/Notes", grantToken: "grant",
		})));
	});

	it("lets create mode cancel folder pick or create a managed copy from the chosen folder", async () => {
		const pickWorkspaceDirectory = vi.fn().mockResolvedValue({ canceled: false, path: "/example/Course", grantToken: "copy-grant" });
		vi.stubGlobal("innoDesktop", { pickWorkspaceDirectory });
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		fireEvent.click(screen.getByRole("radio", { name: "workspace.locationModeExternal" }));

		fireEvent.click(screen.getByRole("button", { name: "workspace.chooseFolder" }));
		const firstDialog = await screen.findByRole("alertdialog", { name: "workspace.locationPickTitle" });
		fireEvent.click(within(firstDialog).getByRole("button", { name: "common.cancel" }));
		expect(screen.queryByText("/example/Course")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "workspace.chooseFolder" }));
		const secondDialog = await screen.findByRole("alertdialog", { name: "workspace.locationPickTitle" });
		fireEvent.click(within(secondDialog).getByRole("button", { name: "workspace.locationCreateCopy" }));
		expect(await screen.findByText("/example/Course")).toBeTruthy();
		expect(screen.getByText("workspace.locationModeCopy")).toBeTruthy();
		expect(screen.getByText("workspace.locationCopyHint")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({
			name: "Course", externalPath: "/example/Course", grantToken: "copy-grant", copyFromExternal: true,
		})));
		expect(await screen.findByText("workspace.createdCopyNotice Course")).toBeTruthy();
	});

	it("offers creating a managed copy when rebinding an existing workspace folder", async () => {
		const pickWorkspaceDirectory = vi.fn().mockResolvedValue({ canceled: false, path: "/example/Source", grantToken: "rebind-grant" });
		vi.stubGlobal("innoDesktop", { pickWorkspaceDirectory, openWorkspaceFolder: vi.fn() });
		mocks.getWorkspaceLocation.mockResolvedValue({ id: "ws-edit", absolutePath: "workspaces/ws-edit", isExternal: false, hasFiles: true });
		mocks.updateLocation.mockResolvedValue({
			workspace: { id: "ws-edit", name: "Math Studio", relPath: "workspaces/ws-edit", isTemp: false, createdAt: "", updatedAt: "" },
			migration: { copied: 2, skippedConflicts: [], failed: 0 },
		});
		const existing = { id: "ws-edit", name: "Math Studio", relPath: "workspaces/ws-edit", isTemp: false, purpose: "Study", skillNames: [], privateSkillNames: [], linkedWorkspaceIds: [], createdAt: "", updatedAt: "" };
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspace={existing} workspaces={[existing]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);

		await waitFor(() => expect(mocks.getWorkspaceLocation).toHaveBeenCalledWith("ws-edit"));
		fireEvent.click(screen.getByRole("button", { name: "workspace.changeLocation" }));
		const dialog = await screen.findByRole("alertdialog", { name: "workspace.locationChangeTitle" });
		expect(within(dialog).getByRole("button", { name: "workspace.locationBindDirectly" }).className).toContain("inno-primary-button");
		expect(within(dialog).getByRole("button", { name: "workspace.locationCopyAndSwitch" }).className).toContain("inno-secondary-button");
		fireEvent.click(within(dialog).getByRole("button", { name: "workspace.locationCreateCopy" }));

		await waitFor(() => expect(mocks.updateLocation).toHaveBeenCalledWith("ws-edit", {
			externalPath: "/example/Source", grantToken: "rebind-grant", copyFromExternal: true,
		}));
		expect(await screen.findByText("workspace.locationCopiedFromExternalNotice 2")).toBeTruthy();
	});

	it("renders the intro CTA and dialog actions as pill buttons with the accent CTA class", () => {
		render(<TooltipProvider><WorkspaceConfigurationDialog workspaces={[]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		const cta = screen.getByRole("button", { name: "home.generate" });
		expect(cta.className).toContain("inno-ui-button--pill");
		expect(cta.className).toContain("inno-ws-generate-btn");

		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));
		expect(screen.getByRole("button", { name: "workspace.createDirectly" }).className).toContain("inno-ui-button--pill");
		expect(screen.getByRole("button", { name: "workspace.nextStep" }).className).toContain("inno-ui-button--pill");

		const highlight = document.querySelector<HTMLElement>(".inno-ws-highlight");
		expect(highlight).toBeTruthy();
		expect(highlight?.closest('[role="tab"]')).toBeNull();
		expect(highlight?.style.transform).toBe("translateX(0%)");
		fireEvent.click(screen.getByRole("tab", { name: "workspace.navLinks" }));
		expect(highlight?.style.transform).toBe("translateX(200%)");
	});

	it("uses Tooltip instead of native title on the edit-mode location path and falls back to relPath", async () => {
		vi.stubGlobal("innoDesktop", { openWorkspaceFolder: vi.fn() });
		mocks.getWorkspaceLocation.mockResolvedValue({ id: "ws-edit", absolutePath: "", isExternal: false, hasFiles: false });
		const existing = { id: "ws-edit", name: "Math Studio", relPath: "workspaces/math-studio", isTemp: false, purpose: "Study", skillNames: [], privateSkillNames: [], linkedWorkspaceIds: [], createdAt: "", updatedAt: "" };
		render(<TooltipProvider delayDuration={0}><WorkspaceConfigurationDialog workspace={existing} workspaces={[existing]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);

		const pathEl = await screen.findByText("workspaces/math-studio");
		await waitFor(() => expect(mocks.getWorkspaceLocation).toHaveBeenCalledWith("ws-edit"));
		expect(pathEl.getAttribute("title")).toBeNull();
		fireEvent.pointerMove(pathEl);
		expect(await screen.findByRole("tooltip")).toHaveProperty("textContent", "workspaces/math-studio");
	});

	it("shows 4 icons by default, expands to all 15 (including classic), and lets users pick a custom icon", async () => {
		const used = { id: "existing-1", name: "Existing", relPath: "existing-1", isTemp: false, icon: "spark" as const, createdAt: "", updatedAt: "" };
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspaces={[used]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);
		fireEvent.click(screen.getByRole("button", { name: /workspace.customize/ }));

		const iconGroup = screen.getByRole("radiogroup", { name: "workspace.iconTitle" });
		expect(screen.getByText("workspace.iconAutoAssigned")).toBeTruthy();
		expect(within(iconGroup).getAllByRole("radio")).toHaveLength(4);
		expect(within(iconGroup).getByRole("radio", { name: "workspace.icons.orbit" }).getAttribute("aria-checked")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "workspace.iconMore" }));
		expect(within(iconGroup).getAllByRole("radio")).toHaveLength(15);
		expect(screen.getByText("workspace.iconClassicGroup")).toBeTruthy();
		fireEvent.click(within(iconGroup).getByRole("radio", { name: "workspace.icons.bolt" }));
		expect(screen.queryByText("workspace.iconAutoAssigned")).toBeNull();
		expect(within(iconGroup).getByRole("radio", { name: "workspace.icons.bolt" }).getAttribute("aria-checked")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: "workspace.iconLess" }));
		expect(within(iconGroup).getAllByRole("radio")).toHaveLength(4);
		expect(within(iconGroup).getByRole("radio", { name: "workspace.icons.bolt" }).getAttribute("aria-checked")).toBe("true");

		fireEvent.change(screen.getByRole("textbox", { name: /home\.name/ }), { target: { value: "Physics" } });
		fireEvent.click(screen.getByRole("button", { name: "workspace.createDirectly" }));
		await waitFor(() => expect(mocks.createWorkspace).toHaveBeenCalledWith(expect.objectContaining({ name: "Physics", icon: "bolt" })));
	});

	it("shows the saved icon in edit mode and persists switching to a classic icon", async () => {
		const existing = { id: "ws-edit", name: "Math Studio", relPath: "ws-edit", isTemp: false, icon: "book" as const, purpose: "Study", skillNames: [], privateSkillNames: [], linkedWorkspaceIds: [], createdAt: "", updatedAt: "" };
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspace={existing} workspaces={[existing]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);

		const iconGroup = screen.getByRole("radiogroup", { name: "workspace.iconTitle" });
		expect(screen.queryByText("workspace.iconAutoAssigned")).toBeNull();
		expect(within(iconGroup).getByRole("radio", { name: "workspace.icons.book" }).getAttribute("aria-checked")).toBe("true");
		fireEvent.click(screen.getByRole("button", { name: "workspace.iconMore" }));
		fireEvent.click(within(iconGroup).getByRole("radio", { name: "workspace.icons.classic-lab" }));
		fireEvent.click(screen.getByRole("button", { name: "common.save" }));
		await waitFor(() => expect(mocks.updateWorkspace).toHaveBeenCalledWith("ws-edit", expect.objectContaining({ icon: "classic-lab" })));
	});

	it("keeps a legacy workspace icon untouched when editing other fields", async () => {
		const legacy = { id: "ws-legacy", name: "Math Studio", relPath: "ws-legacy", isTemp: false, purpose: "Study", skillNames: [], privateSkillNames: [], linkedWorkspaceIds: [], createdAt: "", updatedAt: "" };
		render(<TooltipProvider><NoticeHost /><WorkspaceConfigurationDialog workspace={legacy} workspaces={[legacy]} onClose={vi.fn()} onSaved={vi.fn()} /></TooltipProvider>);

		expect(screen.getByText("workspace.iconKeepingOriginal")).toBeTruthy();
		fireEvent.change(screen.getByRole("textbox", { name: /home\.name/ }), { target: { value: "Math Studio v2" } });
		fireEvent.click(screen.getByRole("button", { name: "common.save" }));
		await waitFor(() => expect(mocks.updateWorkspace).toHaveBeenCalledTimes(1));
		expect(mocks.updateWorkspace.mock.calls[0]?.[1]).not.toHaveProperty("icon");
	});
});
