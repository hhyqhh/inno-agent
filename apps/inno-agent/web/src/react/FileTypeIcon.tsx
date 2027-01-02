import type { LucideIcon, LucideProps } from "lucide-react";
import { File as FileIcon, FileImage, FileSpreadsheet, FileText, FileType, Presentation } from "lucide-react";
import type { AttachmentFileKind } from "../types/chat.js";
import { KIND_COLORS } from "./chat/smart-input/kinds.js";
import { resolveFileIconKind, WORKSPACE_TAB_ICONS } from "./workspace-tab-icons.js";

const FILE_TYPE_ICONS: Record<AttachmentFileKind, LucideIcon> = {
	pdf: FileType,
	doc: FileText,
	xls: FileSpreadsheet,
	ppt: Presentation,
	image: FileImage,
	file: FileIcon,
};

export interface FileTypeIconProps extends Omit<LucideProps, "color"> {
	kind: AttachmentFileKind;
	color?: string;
	ext?: string;
	isCode?: boolean;
	variant?: "lucide" | "badge";
}

/**
 * Format-specific icon: renders crisp Lucide outlines at compact chip sizes
 * (`variant="lucide"`) or the bundled gradient file icon (`variant="badge"`).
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
		const iconKind = resolveFileIconKind({ ext, kind, isCode });
		const numericSize = typeof size === "number" ? size : Number.parseFloat(String(size)) || 28;

		return (
			<img
				src={WORKSPACE_TAB_ICONS[iconKind]}
				alt=""
				width={numericSize}
				height={numericSize}
				aria-hidden="true"
				draggable={false}
				data-file-icon-kind={iconKind}
				className={`inno-file-type-icon shrink-0 object-contain select-none${className ? ` ${className}` : ""}`}
				style={style}
			/>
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
