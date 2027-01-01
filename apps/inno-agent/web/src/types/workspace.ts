export interface WorkspaceTreeNode {
	name: string;
	path: string;
	type: "file" | "directory";
	size?: number;
	updatedAt?: string;
	children?: WorkspaceTreeNode[];
}

export interface WorkspaceTree extends WorkspaceTreeNode {
	root: string;
	type: "directory";
	children: WorkspaceTreeNode[];
}

export type PrivateSkillIconId =
	| "spark"
	| "layers"
	| "orbit"
	| "block"
	| "bloom"
	| "bolt"
	| "gem"
	| "ripple";

export interface WorkspacePrivateSkill {
	key: string;
	displayName: string;
	description: string;
	icon?: PrivateSkillIconId;
	format: "dir" | "file";
	path: string;
	updatedAt: string;
}

export interface WorkspaceActivity {
	files: Array<{ path: string; lastSeenAt: string; sessionId?: string }>;
	trackingIncomplete: boolean;
}

export type WorkspaceFileKind = "markdown" | "html" | "pdf" | "image" | "office" | "text" | "binary";

/** Specific office format, used to pick the right client-side renderer. */
export type WorkspaceOfficeFormat = "doc" | "docx" | "xlsx" | "pptx";

export interface WorkspaceFileDetail {
	path: string;
	name: string;
	kind: WorkspaceFileKind;
	/** For office docs: which format, so the frontend picks the right renderer. */
	format?: WorkspaceOfficeFormat;
	mimeType: string;
	size: number;
	updatedAt: string;
	content?: string;
	/** SHA-256 of the original bytes, before text decoding. */
	contentHash?: string;
	url?: string;
	/** Word: converted PDF bytes. PPTX: per-slide SVG JSON. */
	previewUrl?: string;
	/** PPTX: optional LibreOffice high-fidelity PDF endpoint. */
	pdfPreviewUrl?: string;
}

/** One slide of a pptx rendered to SVG. */
export interface PptxSlide {
	index: number;
	svg: string;
}

/** Response shape of GET /api/workspace/pptx-preview. */
export interface PptxPreviewResult {
	name: string;
	slideCount: number;
	slides: PptxSlide[];
	canvasPx?: [number, number];
}

/** Node shape expected by react-arborist */
export interface ArboristNode {
	id: string;
	name: string;
	isLeaf: boolean;
	path: string;
	size?: number;
	updatedAt?: string;
	children?: ArboristNode[];
}

export const ARBORIST_INTERNAL_ROOT_ID = "__REACT_ARBORIST_INTERNAL_ROOT__";

export function toArboristNodes(nodes: WorkspaceTreeNode[]): ArboristNode[] {
	return nodes
		.filter((node) => node.name !== ARBORIST_INTERNAL_ROOT_ID && node.path !== ARBORIST_INTERNAL_ROOT_ID)
		.map((node) => ({
			id: node.path || node.name,
			name: node.name,
			isLeaf: node.type === "file",
			path: node.path,
			size: node.size,
			updatedAt: node.updatedAt,
			children: node.children ? toArboristNodes(node.children) : undefined,
		}));
}
