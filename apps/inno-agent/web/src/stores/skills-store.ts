import { EventEmitter } from "./event-emitter.js";
import { deleteSkill, listSkills, reloadSkills, inlineSkillHtml, updateSkill, uploadSkill, getSkillTree, getSkillFile, saveSkillFile, listSkillLibrary, importSkillFromLibrary, polishSkills } from "../api/skills.js";
import type { SkillDisplayCopies, SkillInfo, SkillLibraryItem } from "../types/skills.js";
import { getFriendlySkillDescription } from "../i18n/skill-descriptions.js";
import type { WorkspaceTreeNode, WorkspaceFileDetail } from "../types/workspace.js";

interface SkillsStoreEvents {
	change: void;
}

export class SkillsStoreImpl extends EventEmitter<SkillsStoreEvents> {
	skills: SkillInfo[] = [];
	/** AI-polished metadata for skills added after the bundled initial copy. */
	displayCopies: SkillDisplayCopies = {};
	isLoading = false;
	hasLoaded = false;
	isUploading = false;
	error: string | null = null;
	private loadPromise: Promise<void> | null = null;

	// Detail / file browsing state
	selectedSkill: string | null = null;
	/** Pending skill name to open in the lightweight detail modal (e.g. from chat). */
	previewSkill: string | null = null;
	skillTree: WorkspaceTreeNode[] | null = null;
	isLoadingTree = false;
	currentFile: WorkspaceFileDetail | null = null;
	isLoadingFile = false;
	isEditing = false;
	editBuffer = "";
	isSaving = false;

	// Remote skill library state
	library: SkillLibraryItem[] = [];
	isLoadingLibrary = false;
	libraryError: string | null = null;
	/** Names currently being imported (for per-row spinners). */
	importing = new Set<string>();
	/** Transient success notice (e.g. library import finished); auto-clears. */
	notice: string | null = null;
	private noticeTimer: ReturnType<typeof setTimeout> | null = null;
	private treeRequestId = 0;
	private fileRequestId = 0;
	private displayCopyRequests = new Set<string>();

	private ensureDisplayCopies(items: Array<Pick<SkillInfo, "name" | "description">>) {
		const missing = items.filter((item) =>
			!getFriendlySkillDescription(item.name, "en")
			&& !this.displayCopies[item.name]
			&& !this.displayCopyRequests.has(item.name)
		);
		if (!missing.length) return;
		for (const item of missing) this.displayCopyRequests.add(item.name);
		void this.requestDisplayCopies(missing);
	}

	private async requestDisplayCopies(items: Array<Pick<SkillInfo, "name" | "description">>) {
		try {
			for (let offset = 0; offset < items.length; offset += 20) {
				const copies = await polishSkills(items.slice(offset, offset + 20));
				this.displayCopies = { ...this.displayCopies, ...copies };
				this.emit("change", undefined);
			}
		} catch {
			// Silent best-effort metadata: the next list load may retry failures.
		} finally {
			for (const item of items) this.displayCopyRequests.delete(item.name);
		}
	}

	private showNotice(message: string) {
		this.notice = message;
		if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
		this.noticeTimer = setTimeout(() => {
			this.notice = null;
			this.noticeTimer = null;
			this.emit("change", undefined);
		}, 3000);
	}

	async load() {
		// Deduplicate concurrent loads (e.g. hover prefetch + page mount) and
		// keep cached skills visible while revalidating in the background.
		if (this.loadPromise) return this.loadPromise;
		const showLoading = !this.hasLoaded;
		if (showLoading) {
			this.isLoading = true;
			this.error = null;
			this.emit("change", undefined);
		}
		this.loadPromise = (async () => {
			try {
				this.skills = await listSkills();
				this.error = null;
				this.hasLoaded = true;
				this.ensureDisplayCopies(this.skills);
			} catch (err) {
				if (!this.hasLoaded) {
					this.error = err instanceof Error ? err.message : "Failed to load skills";
					this.skills = [];
				}
			} finally {
				this.isLoading = false;
				this.loadPromise = null;
				this.emit("change", undefined);
			}
		})();
		return this.loadPromise;
	}

	async upload(file: File) {
		this.isUploading = true;
		this.error = null;
		this.emit("change", undefined);
		try {
			const skill = await uploadSkill(file);
			this.skills = [skill, ...this.skills.filter((item) => item.name !== skill.name)].sort((a, b) => a.name.localeCompare(b.name));
			this.ensureDisplayCopies([skill]);
		} catch (err) {
			this.error = err instanceof Error ? err.message : "Failed to upload skill";
		} finally {
			this.isUploading = false;
			this.emit("change", undefined);
		}
	}

	async setEnabled(name: string, enabled: boolean) {
		const skill = await updateSkill(name, enabled);
		this.skills = this.skills.map((item) => (item.name === name ? skill : item));
		this.emit("change", undefined);
	}

	async remove(name: string) {
		await deleteSkill(name);
		this.skills = this.skills.filter((item) => item.name !== name);
		if (this.previewSkill === name) {
			this.previewSkill = null;
		}
		if (this.selectedSkill === name) {
			this.treeRequestId++;
			this.fileRequestId++;
			this.selectedSkill = null;
			this.skillTree = null;
			this.currentFile = null;
			this.isLoadingTree = false;
			this.isLoadingFile = false;
			this.isEditing = false;
		}
		this.emit("change", undefined);
	}

	async reload() {
		const result = await reloadSkills();
		this.skills = result.skills;
		this.ensureDisplayCopies(this.skills);
		this.emit("change", undefined);
	}

	/* --- Remote skill library --- */

	async loadLibrary(forceRefresh = false) {
		this.isLoadingLibrary = true;
		this.libraryError = null;
		this.emit("change", undefined);
		try {
			this.library = await listSkillLibrary(forceRefresh);
			this.ensureDisplayCopies(this.library);
		} catch (err) {
			this.libraryError = err instanceof Error ? err.message : "Failed to load skill library";
			this.library = [];
		} finally {
			this.isLoadingLibrary = false;
			this.emit("change", undefined);
		}
	}

	async importFromLibrary(name: string) {
		if (this.importing.has(name)) return;
		// Replace the Set reference so useStoreSnapshot's shallow equality sees importing state changes.
		this.importing = new Set([...this.importing, name]);
		this.libraryError = null;
		this.emit("change", undefined);
		try {
			const skill = await importSkillFromLibrary(name);
			this.skills = [skill, ...this.skills.filter((item) => item.name !== skill.name)].sort((a, b) => a.name.localeCompare(b.name));
			this.library = this.library.map((item) =>
				item.name === name
					? {
							...item,
							installed: true,
							hasUpdate: false,
							localModified: false,
							localVersion: item.remoteVersion ?? item.localVersion,
						}
					: item,
			);
			this.ensureDisplayCopies([skill]);
			this.showNotice(skill.name);
			if (this.selectedSkill === skill.name) {
				void this.refreshTree();
			}
			return skill;
		} catch (err) {
			this.libraryError = err instanceof Error ? err.message : "Failed to import skill";
		} finally {
			const next = new Set(this.importing);
			next.delete(name);
			this.importing = next;
			this.emit("change", undefined);
		}
	}

	/* --- File browsing --- */

	/** Request the Skills Warehouse to open the lightweight detail modal for a skill. */
	openSkillPreview(name: string) {
		if (this.selectedSkill !== null) {
			this.treeRequestId++;
			this.fileRequestId++;
			this.selectedSkill = null;
			this.skillTree = null;
			this.currentFile = null;
			this.isLoadingTree = false;
			this.isLoadingFile = false;
			this.isEditing = false;
		}
		this.previewSkill = name;
		this.emit("change", undefined);
	}

	clearSkillPreview() {
		if (this.previewSkill === null) return;
		this.previewSkill = null;
		this.emit("change", undefined);
	}

	async selectSkill(name: string) {
		const requestId = ++this.treeRequestId;
		this.fileRequestId++;
		this.selectedSkill = name;
		this.previewSkill = null;
		this.currentFile = null;
		this.isLoadingFile = false;
		this.isEditing = false;
		this.isLoadingTree = true;
		this.emit("change", undefined);
		try {
			const data = await getSkillTree(name);
			if (requestId === this.treeRequestId && this.selectedSkill === name) {
				this.skillTree = data.children;
			}
		} catch {
			if (requestId === this.treeRequestId && this.selectedSkill === name) {
				this.skillTree = [];
			}
		} finally {
			if (requestId === this.treeRequestId && this.selectedSkill === name) {
				this.isLoadingTree = false;
				this.emit("change", undefined);
			}
		}
	}

	deselectSkill() {
		this.treeRequestId++;
		this.fileRequestId++;
		this.selectedSkill = null;
		this.skillTree = null;
		this.currentFile = null;
		this.isLoadingTree = false;
		this.isLoadingFile = false;
		this.isEditing = false;
		this.emit("change", undefined);
	}

	async selectFile(path: string) {
		const skillName = this.selectedSkill;
		if (!skillName) return;
		const requestId = ++this.fileRequestId;
		this.isEditing = false;
		this.isLoadingFile = true;
		this.emit("change", undefined);
		try {
			const file = await getSkillFile(skillName, path);
			if (requestId !== this.fileRequestId || this.selectedSkill !== skillName) return;
			if (file && file.kind === "html" && file.content) {
				file.content = await inlineSkillHtml(skillName, file.content, file.path);
				if (requestId !== this.fileRequestId || this.selectedSkill !== skillName) return;
			}
			this.currentFile = file;
		} catch {
			if (requestId === this.fileRequestId && this.selectedSkill === skillName) {
				this.currentFile = null;
			}
		} finally {
			if (requestId === this.fileRequestId && this.selectedSkill === skillName) {
				this.isLoadingFile = false;
				this.emit("change", undefined);
			}
		}
	}

	startEditing() {
		if (!this.currentFile?.content) return;
		this.isEditing = true;
		this.editBuffer = this.currentFile.content;
		this.emit("change", undefined);
	}

	/** Re-fetch the current file forcing text mode (for binary files the user wants to edit). */
	async openAsText() {
		const skillName = this.selectedSkill;
		const currentFile = this.currentFile;
		if (!skillName || !currentFile) return;
		const requestId = ++this.fileRequestId;
		this.isLoadingFile = true;
		this.emit("change", undefined);
		try {
			const file = await getSkillFile(skillName, currentFile.path, true);
			if (requestId === this.fileRequestId && this.selectedSkill === skillName) {
				this.currentFile = file;
			}
		} catch {
			// keep current file on failure
		} finally {
			if (requestId === this.fileRequestId && this.selectedSkill === skillName) {
				this.isLoadingFile = false;
				this.emit("change", undefined);
			}
		}
	}

	updateEditBuffer(value: string) {
		this.editBuffer = value;
		this.emit("change", undefined);
	}

	cancelEditing() {
		this.isEditing = false;
		this.emit("change", undefined);
	}

	async saveFile() {
		if (!this.selectedSkill || !this.currentFile) return;
		this.isSaving = true;
		this.emit("change", undefined);
		try {
			await saveSkillFile(this.selectedSkill, this.currentFile.path, this.editBuffer);
			this.currentFile = { ...this.currentFile, content: this.editBuffer };
			this.isEditing = false;
		} finally {
			this.isSaving = false;
			this.emit("change", undefined);
		}
	}

	async refreshTree() {
		const skillName = this.selectedSkill;
		if (!skillName) return;
		const requestId = ++this.treeRequestId;
		this.isLoadingTree = true;
		this.emit("change", undefined);
		try {
			const data = await getSkillTree(skillName);
			if (requestId === this.treeRequestId && this.selectedSkill === skillName) {
				this.skillTree = data.children;
			}
		} catch {
			if (requestId === this.treeRequestId && this.selectedSkill === skillName) {
				this.skillTree = [];
			}
		} finally {
			if (requestId === this.treeRequestId && this.selectedSkill === skillName) {
				this.isLoadingTree = false;
				this.emit("change", undefined);
			}
		}
	}
}

export const skillsStore = new SkillsStoreImpl();
