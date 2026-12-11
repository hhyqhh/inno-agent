/**
 * Structured chat attachment types shared across server routes, session models,
 * and the stream registry.
 */

export type AttachmentFileKind = "pdf" | "doc" | "xls" | "ppt" | "image" | "file";

export interface AttachmentRef {
	/** Workspace-relative path using forward slashes. */
	path: string;
	kind: AttachmentFileKind;
	source: "workspace" | "upload";
}

export interface AttachmentBinding {
	/** The literal keyword the user converted into a bubble. */
	word: string;
	/** Occurrence index of `word` in the visible message text (0-based). */
	wordIndex: number;
	files: AttachmentRef[];
}

export interface ChatAttachments {
	bindings: AttachmentBinding[];
	loose: AttachmentRef[];
}
