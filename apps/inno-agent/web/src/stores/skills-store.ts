import { create } from "zustand";
import { deleteSkill, listSkills, reloadSkills, inlineSkillHtml, updateSkill, uploadSkill, getSkillTree, getSkillFile, saveSkillFile, listSkillLibrary, importSkillFromLibrary, polishSkills } from "../api/skills.js";
import type { SkillDisplayCopies, SkillInfo, SkillLibraryItem } from "../types/skills.js";
import { getFriendlySkillDescription } from "../i18n/skill-descriptions.js";
import type { WorkspaceTreeNode, WorkspaceFileDetail } from "../types/workspace.js";

interface BatchSkillUpdateResult {
	updated: string[];
	failed: Array<{ name: string; error: string }>;
}

export interface SkillsState {
	skills: SkillInfo[];
	/** AI-polished metadata for skills added after the bundled initial copy. */
	displayCopies: SkillDisplayCopies;
	isLoading: boolean;
	hasLoaded: boolean;
	isUploading: boolean;
	error: string | null;

	// Detail / file browsing state
	selectedSkill: string | null;
	/** Pending skill name to open in the lightweight detail modal (e.g. from chat). */
	previewSkill: string | null;
	skillTree: WorkspaceTreeNode[] | null;
	isLoadingTree: boolean;
	currentFile: WorkspaceFileDetail | null;
	isLoadingFile: boolean;
	isEditing: boolean;
	editBuffer: string;
	isSaving: boolean;

	// Remote skill library state
	library: SkillLibraryItem[];
	isLoadingLibrary: boolean;
	libraryError: string | null;
	/** Names currently being imported (for per-row spinners). */
	importing: Set<string>;
	/** Transient success notice (e.g. library import finished); auto-clears. */
	notice: string | null;

	load: () => Promise<void>;
	upload: (file: File) => Promise<void>;
	setEnabled: (name: string, enabled: boolean) => Promise<void>;
	remove: (name: string) => Promise<void>;
	reload: () => Promise<void>;
	loadLibrary: (forceRefresh?: boolean) => Promise<void>;
	importFromLibrary: (name: string) => Promise<SkillInfo | undefined>;
	updateSkillsBatch: (names: string[]) => Promise<BatchSkillUpdateResult>;
	openSkillPreview: (name: string) => void;
	clearSkillPreview: () => void;
	selectSkill: (name: string) => Promise<void>;
	deselectSkill: () => void;
	selectFile: (path: string) => Promise<void>;
	startEditing: () => void;
	openAsText: () => Promise<void>;
	updateEditBuffer: (value: string) => void;
	cancelEditing: () => void;
	saveFile: () => Promise<void>;
	refreshTree: () => Promise<void>;
}

export function createSkillsStore() {
	let loadPromise: Promise<void> | null = null;
	let noticeTimer: ReturnType<typeof setTimeout> | null = null;
	let treeRequestId = 0;
	let fileRequestId = 0;
	const displayCopyRequests = new Set<string>();

	return create<SkillsState>()((set, get) => {
		const requestDisplayCopies = async (items: Array<Pick<SkillInfo, "name" | "description">>) => {
			try {
				for (let offset = 0; offset < items.length; offset += 20) {
					const copies = await polishSkills(items.slice(offset, offset + 20));
					set((state) => ({ displayCopies: { ...state.displayCopies, ...copies } }));
				}
			} catch {
				// Silent best-effort metadata: the next list load may retry failures.
			} finally {
				for (const item of items) displayCopyRequests.delete(item.name);
			}
		};

		const ensureDisplayCopies = (items: Array<Pick<SkillInfo, "name" | "description">>) => {
			const copies = get().displayCopies;
			const missing = items.filter((item) =>
				!getFriendlySkillDescription(item.name, "en")
				&& !copies[item.name]
				&& !displayCopyRequests.has(item.name),
			);
			if (!missing.length) return;
			for (const item of missing) displayCopyRequests.add(item.name);
			void requestDisplayCopies(missing);
		};

		const showNotice = (message: string) => {
			if (noticeTimer !== null) clearTimeout(noticeTimer);
			set({ notice: message });
			noticeTimer = setTimeout(() => {
				noticeTimer = null;
				set({ notice: null });
			}, 3000);
		};

		const runImportFromLibrary = async (
			name: string,
			opts?: { silentNotice?: boolean; suppressErrorBanner?: boolean },
		): Promise<SkillInfo | undefined> => {
			if (get().importing.has(name)) return undefined;
			set((state) => ({
				importing: new Set([...state.importing, name]),
				...(opts?.suppressErrorBanner ? {} : { libraryError: null }),
			}));
			try {
				const skill = await importSkillFromLibrary(name);
				set((state) => ({
					skills: [skill, ...state.skills.filter((item) => item.name !== skill.name)]
						.sort((a, b) => a.name.localeCompare(b.name)),
					library: state.library.map((item) =>
						item.name === name
							? {
								...item,
								installed: true,
								hasUpdate: false,
								localModified: false,
								localVersion: item.remoteVersion ?? item.localVersion,
							}
							: item,
					),
				}));
				ensureDisplayCopies([skill]);
				if (!opts?.silentNotice) showNotice(skill.name);
				if (get().selectedSkill === skill.name) {
					void get().refreshTree();
				}
				return skill;
			} catch (err) {
				if (!opts?.suppressErrorBanner) {
					set({ libraryError: err instanceof Error ? err.message : "Failed to import skill" });
					return undefined;
				}
				throw err;
			} finally {
				set((state) => {
					const next = new Set(state.importing);
					next.delete(name);
					return { importing: next };
				});
			}
		};

		return {
			skills: [],
			displayCopies: {},
			isLoading: false,
			hasLoaded: false,
			isUploading: false,
			error: null,

			selectedSkill: null,
			previewSkill: null,
			skillTree: null,
			isLoadingTree: false,
			currentFile: null,
			isLoadingFile: false,
			isEditing: false,
			editBuffer: "",
			isSaving: false,

			library: [],
			isLoadingLibrary: false,
			libraryError: null,
			importing: new Set<string>(),
			notice: null,

			async load() {
				// Deduplicate concurrent loads (e.g. hover prefetch + page mount) and
				// keep cached skills visible while revalidating in the background.
				if (loadPromise) return loadPromise;
				if (!get().hasLoaded) {
					set({ isLoading: true, error: null });
				}
				loadPromise = (async () => {
					try {
						const skills = await listSkills();
						set({ skills, error: null, hasLoaded: true });
						ensureDisplayCopies(skills);
					} catch (err) {
						if (!get().hasLoaded) {
							set({
								error: err instanceof Error ? err.message : "Failed to load skills",
								skills: [],
							});
						}
					} finally {
						loadPromise = null;
						set({ isLoading: false });
					}
				})();
				return loadPromise;
			},

			async upload(file: File) {
				set({ isUploading: true, error: null });
				try {
					const skill = await uploadSkill(file);
					set((state) => ({
						skills: [skill, ...state.skills.filter((item) => item.name !== skill.name)]
							.sort((a, b) => a.name.localeCompare(b.name)),
					}));
					ensureDisplayCopies([skill]);
				} catch (err) {
					set({ error: err instanceof Error ? err.message : "Failed to upload skill" });
				} finally {
					set({ isUploading: false });
				}
			},

			async setEnabled(name: string, enabled: boolean) {
				const skill = await updateSkill(name, enabled);
				set((state) => ({
					skills: state.skills.map((item) => (item.name === name ? skill : item)),
				}));
			},

			async remove(name: string) {
				await deleteSkill(name);
				const state = get();
				const clearingSelected = state.selectedSkill === name;
				if (clearingSelected) {
					treeRequestId++;
					fileRequestId++;
				}
				set((prev) => ({
					skills: prev.skills.filter((item) => item.name !== name),
					previewSkill: prev.previewSkill === name ? null : prev.previewSkill,
					...(clearingSelected
						? {
							selectedSkill: null,
							skillTree: null,
							currentFile: null,
							isLoadingTree: false,
							isLoadingFile: false,
							isEditing: false,
						}
						: {}),
				}));
			},

			async reload() {
				const result = await reloadSkills();
				set({ skills: result.skills });
				ensureDisplayCopies(result.skills);
			},

			/* --- Remote skill library --- */

			async loadLibrary(forceRefresh = false) {
				set({ isLoadingLibrary: true, libraryError: null });
				try {
					const library = await listSkillLibrary(forceRefresh);
					set({ library });
					ensureDisplayCopies(library);
				} catch (err) {
					set({
						libraryError: err instanceof Error ? err.message : "Failed to load skill library",
						library: [],
					});
				} finally {
					set({ isLoadingLibrary: false });
				}
			},

			async importFromLibrary(name: string) {
				return runImportFromLibrary(name);
			},

			async updateSkillsBatch(names: string[]) {
				const pending = Array.from(new Set(names)).filter((name) => !get().importing.has(name));
				if (pending.length === 0) return { updated: [], failed: [] };
				set({ libraryError: null });
				const updated: string[] = [];
				const failed: Array<{ name: string; error: string }> = [];
				let nextIndex = 0;
				const concurrency = Math.min(3, pending.length);
				await Promise.all(
					Array.from({ length: concurrency }, async () => {
						while (nextIndex < pending.length) {
							const name = pending[nextIndex++];
							try {
								const skill = await runImportFromLibrary(name, {
									silentNotice: true,
									suppressErrorBanner: true,
								});
								if (skill) updated.push(name);
							} catch (err) {
								failed.push({
									name,
									error: err instanceof Error ? err.message : "Failed to update skill",
								});
							}
						}
					}),
				);
				if (updated.length === 0 && failed.length > 0) {
					set({ libraryError: failed[0].error });
				}
				return { updated, failed };
			},

			/* --- File browsing --- */

			/** Request the Skills Warehouse to open the lightweight detail modal for a skill. */
			openSkillPreview(name: string) {
				if (get().selectedSkill !== null) {
					treeRequestId++;
					fileRequestId++;
					set({
						selectedSkill: null,
						skillTree: null,
						currentFile: null,
						isLoadingTree: false,
						isLoadingFile: false,
						isEditing: false,
						previewSkill: name,
					});
					return;
				}
				set({ previewSkill: name });
			},

			clearSkillPreview() {
				if (get().previewSkill === null) return;
				set({ previewSkill: null });
			},

			async selectSkill(name: string) {
				const requestId = ++treeRequestId;
				fileRequestId++;
				set({
					selectedSkill: name,
					previewSkill: null,
					currentFile: null,
					isLoadingFile: false,
					isEditing: false,
					isLoadingTree: true,
				});
				try {
					const data = await getSkillTree(name);
					if (requestId === treeRequestId && get().selectedSkill === name) {
						set({ skillTree: data.children });
					}
				} catch {
					if (requestId === treeRequestId && get().selectedSkill === name) {
						set({ skillTree: [] });
					}
				} finally {
					if (requestId === treeRequestId && get().selectedSkill === name) {
						set({ isLoadingTree: false });
					}
				}
			},

			deselectSkill() {
				treeRequestId++;
				fileRequestId++;
				set({
					selectedSkill: null,
					skillTree: null,
					currentFile: null,
					isLoadingTree: false,
					isLoadingFile: false,
					isEditing: false,
				});
			},

			async selectFile(path: string) {
				const skillName = get().selectedSkill;
				if (!skillName) return;
				const requestId = ++fileRequestId;
				set({ isEditing: false, isLoadingFile: true });
				try {
					const file = await getSkillFile(skillName, path);
					if (requestId !== fileRequestId || get().selectedSkill !== skillName) return;
					if (file && file.kind === "html" && file.content) {
						file.content = await inlineSkillHtml(skillName, file.content, file.path);
						if (requestId !== fileRequestId || get().selectedSkill !== skillName) return;
					}
					set({ currentFile: file });
				} catch {
					if (requestId === fileRequestId && get().selectedSkill === skillName) {
						set({ currentFile: null });
					}
				} finally {
					if (requestId === fileRequestId && get().selectedSkill === skillName) {
						set({ isLoadingFile: false });
					}
				}
			},

			startEditing() {
				const content = get().currentFile?.content;
				if (content == null) return;
				set({ isEditing: true, editBuffer: content, error: null });
			},

			/** Re-fetch the current file forcing text mode (for binary files the user wants to edit). */
			async openAsText() {
				const { selectedSkill: skillName, currentFile } = get();
				if (!skillName || !currentFile) return;
				const requestId = ++fileRequestId;
				set({ isLoadingFile: true });
				try {
					const file = await getSkillFile(skillName, currentFile.path, true);
					if (requestId === fileRequestId && get().selectedSkill === skillName) {
						set({ currentFile: file });
					}
				} catch {
					// keep current file on failure
				} finally {
					if (requestId === fileRequestId && get().selectedSkill === skillName) {
						set({ isLoadingFile: false });
					}
				}
			},

			updateEditBuffer(value: string) {
				set({ editBuffer: value });
			},

			cancelEditing() {
				set({ isEditing: false });
			},

			async saveFile() {
				const { selectedSkill, currentFile, editBuffer } = get();
				if (!selectedSkill || !currentFile || !get().isEditing || get().isSaving) return;
				const requestId = fileRequestId;
				const stillOpen = () => requestId === fileRequestId && get().selectedSkill === selectedSkill && get().currentFile === currentFile;
				set({ isSaving: true, error: null });
				try {
					await saveSkillFile(selectedSkill, currentFile.path, editBuffer);
					if (!stillOpen()) return;
					// Only the submitted snapshot is committed. Later edits still need a save.
					set({ currentFile: { ...currentFile, content: editBuffer }, isEditing: get().isEditing && get().editBuffer !== editBuffer });
				} catch (err) {
					if (stillOpen()) set({ error: err instanceof Error ? err.message : String(err) });
				} finally {
					set({ isSaving: false });
				}
			},

			async refreshTree() {
				const skillName = get().selectedSkill;
				if (!skillName) return;
				const requestId = ++treeRequestId;
				set({ isLoadingTree: true });
				try {
					const data = await getSkillTree(skillName);
					if (requestId === treeRequestId && get().selectedSkill === skillName) {
						set({ skillTree: data.children });
					}
				} catch {
					if (requestId === treeRequestId && get().selectedSkill === skillName) {
						set({ skillTree: [] });
					}
				} finally {
					if (requestId === treeRequestId && get().selectedSkill === skillName) {
						set({ isLoadingTree: false });
					}
				}
			},
		};
	});
}

export const useSkillsStore = createSkillsStore();
