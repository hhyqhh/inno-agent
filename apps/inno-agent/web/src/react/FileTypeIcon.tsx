import type { LucideIcon, LucideProps } from "lucide-react";
import { File as FileIcon, FileImage, FileSpreadsheet, FileText, FileType, Presentation } from "lucide-react";
import type { AttachmentFileKind } from "../types/chat.js";
import { KIND_COLORS } from "./chat/smart-input/kinds.js";

const FILE_TYPE_ICONS: Record<AttachmentFileKind, LucideIcon> = {
	pdf: FileType,
	doc: FileText,
	xls: FileSpreadsheet,
	ppt: Presentation,
	image: FileImage,
	file: FileIcon,
};

const CODE_EXTENSIONS = new Set([
	"ts",
	"tsx",
	"js",
	"jsx",
	"mjs",
	"cjs",
	"py",
	"go",
	"rs",
	"java",
	"kt",
	"c",
	"cpp",
	"h",
	"hpp",
	"css",
	"scss",
	"html",
	"json",
	"yaml",
	"yml",
	"toml",
	"sh",
	"sql",
]);

function resolveBadgeSpec(
	kind: AttachmentFileKind,
	ext?: string,
	isCode?: boolean,
): { color: string; tag: string; isImage?: boolean } {
	const normalizedExt = (ext ?? "").replace(/^\./, "").toLowerCase();
	if (isCode || CODE_EXTENSIONS.has(normalizedExt)) {
		return { color: "#626de6", tag: "</>" };
	}
	if (kind === "ppt" || normalizedExt === "pptx" || normalizedExt === "ppt") {
		return { color: "#fb7845", tag: "P" };
	}
	if (kind === "xls" || normalizedExt === "xlsx" || normalizedExt === "xls" || normalizedExt === "csv") {
		return { color: "#10ae7b", tag: "X" };
	}
	if (kind === "pdf" || normalizedExt === "pdf") {
		return { color: "#ed5559", tag: "PDF" };
	}
	if (kind === "image") {
		return { color: "#976bea", tag: "", isImage: true };
	}
	if (normalizedExt === "md" || normalizedExt === "mdx" || normalizedExt === "markdown") {
		return { color: "#6382a3", tag: "M" };
	}
	if (kind === "doc" || normalizedExt === "docx" || normalizedExt === "doc" || normalizedExt === "rtf") {
		return { color: "#387cf2", tag: "W" };
	}
	if (normalizedExt === "txt" || normalizedExt === "log") {
		return { color: "#5d91bc", tag: "T" };
	}
	return { color: KIND_COLORS[kind] ?? "#5d91bc", tag: normalizedExt ? normalizedExt.slice(0, 3).toUpperCase() : "F" };
}

export interface FileTypeIconProps extends Omit<LucideProps, "color"> {
	kind: AttachmentFileKind;
	color?: string;
	ext?: string;
	isCode?: boolean;
	variant?: "lucide" | "badge";
}

/**
 * Format-specific icon: renders crisp Lucide outlines at compact chip sizes
 * (`variant="lucide"`) or the v2 folded-paper color badge (`variant="badge"`).
 */
export function FileTypeIcon({
	kind,
	color,
	ext,
	isCode,
	variant = "lucide",
	size = 16,
	className,
	style,
	...props
}: FileTypeIconProps) {
	if (variant === "badge") {
		const spec = resolveBadgeSpec(kind, ext, isCode);
		const fill = color ?? spec.color;
		const numericSize = typeof size === "number" ? size : Number.parseFloat(String(size)) || 28;
		const width = Math.round((numericSize * 36) / 39);
		const isWideTag = spec.tag.length >= 3;

		return (
			<svg
				viewBox="0 0 36 39"
				width={width}
				height={numericSize}
				aria-hidden="true"
				className={`inno-file-type-icon shrink-0${className ? ` ${className}` : ""}`}
				style={style}
			>
				<path fill={fill} opacity=".15" d="M10 2H24L33 11V32Q33 37 28 37H10Q6 37 6 33V6Q6 2 10 2Z" />
				<path d="M24 2V9Q24 11 26 11H33" fill={fill} opacity=".45" />
				<path d="M14 16H27M14 21H27M14 26H27M14 31H25" stroke={fill} opacity=".45" strokeWidth="1.6" />
				<rect x="1" y="11" width={isWideTag ? 27 : 22} height="22" rx="4.5" fill={fill} />
				{spec.isImage ? (
					<path d="M4.5 28L9.5 20.5 13 25 16 19.5 20.5 28Z" fill="#ffffff" />
				) : (
					<text
						fill="#ffffff"
						fontWeight="600"
						fontSize={isWideTag ? "9.5" : "13.5"}
						x={isWideTag ? 14.5 : 12}
						y="26.8"
						textAnchor="middle"
					>
						{spec.tag}
					</text>
				)}
			</svg>
		);
	}

	const Icon = FILE_TYPE_ICONS[kind];
	return (
		<Icon
			{...props}
			size={size}
			aria-hidden="true"
			className={`inno-file-type-icon shrink-0${className ? ` ${className}` : ""}`}
			style={{ color: color ?? KIND_COLORS[kind], ...style }}
		/>
	);
}
