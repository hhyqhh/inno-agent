import { useState } from "react";
import { workspaceFileUrl } from "../../api/workspace.js";
import { kindFromName } from "../chat/smart-input/kinds.js";
import { formatFileSize } from "./start-page-utils.js";

export interface FileCoverArtProps {
	file: {
		path: string;
		name: string;
		size?: number;
		sourceSessionTitle?: string;
	};
	workspaceId?: string | null;
	previewText?: string;
}

function fileDisplayStem(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(0, dot) : name;
}

function fileDirectoryLabel(path: string): string {
	const slash = path.lastIndexOf("/");
	return slash > 0 ? path.slice(0, slash) : "";
}

function fileExtLabel(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toUpperCase() : "FILE";
}

/**
 * Thumbnail artwork rendered on Workspace Start Page v2 pinned & grid cards.
 * Uses only real file metadata, cached open-tab excerpts, or live workspace image URLs.
 */
export function FileCoverArt({ file, workspaceId, previewText }: FileCoverArtProps) {
	const [imgError, setImgError] = useState(false);
	const kind = kindFromName(file.name);
	const ext = fileExtLabel(file.name);
	const stem = fileDisplayStem(file.name);
	const dirLabel = fileDirectoryLabel(file.path);
	const sizeLabel = formatFileSize(file.size);
	const snippet = previewText?.replace(/\s+/g, " ").trim().slice(0, 140);

	if (kind === "image" && !imgError) {
		return (
			<div className="relative flex aspect-[1.94] w-full items-center justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)] [container-type:inline-size]">
				<img
					src={workspaceFileUrl(file.path, workspaceId ?? undefined)}
					alt={file.name}
					loading="lazy"
					onError={() => setImgError(true)}
					className="h-full w-full object-cover"
				/>
			</div>
		);
	}

	if (kind === "ppt") {
		return (
			<div
				className="inno-ws-cover-slide relative flex aspect-[1.94] w-full items-center overflow-hidden bg-[image:var(--inno-cover-slide-bg)] text-left text-[var(--inno-cover-slide-fg)] [container-type:inline-size]"
				aria-hidden="true"
			>
				<div className="relative z-[1] ml-[7cqw] grid w-[58%] gap-[2cqw] leading-[1.3]">
					<small className="truncate text-[3.7cqw] font-medium tracking-[0.06em] text-[var(--inno-cover-slide-muted)]">
						{dirLabel || ext}
					</small>
					<b className="line-clamp-2 text-[7cqw] font-semibold leading-[1.35] tracking-[0.02em]">
						{stem}
					</b>
					{file.sourceSessionTitle || sizeLabel ? (
						<span className="truncate text-[3.9cqw] text-[var(--inno-cover-slide-muted)]">
							{[file.sourceSessionTitle, sizeLabel].filter(Boolean).join(" · ")}
						</span>
					) : null}
				</div>
				<svg
					viewBox="0 0 120 108"
					className="pointer-events-none absolute right-[3cqw] w-[36%] rotate-[5deg] opacity-90"
				>
					<rect x="24" y="18" width="76" height="58" rx="10" fill="currentColor" opacity="0.1" />
					<rect x="16" y="28" width="76" height="58" rx="10" fill="currentColor" opacity="0.18" />
					<path d="M32 62L46 47L58 57L74 39L82 48" fill="none" stroke="currentColor" strokeOpacity="0.6" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
					<circle cx="38" cy="40" r="4.5" fill="currentColor" opacity="0.5" />
				</svg>
			</div>
		);
	}

	if (kind === "xls") {
		return (
			<div
				className="relative flex aspect-[1.94] w-full items-center overflow-hidden bg-[image:var(--inno-cover-chart-bg)] text-left text-[var(--inno-cover-chart-fg)] [container-type:inline-size]"
				aria-hidden="true"
			>
				<div className="absolute inset-[6.5cqw_7cqw_-1cqw] rounded-t-[4cqw] bg-[var(--inno-cover-chart-paper)] px-[6cqw] pt-[5cqw] shadow-[0_3px_13px_rgba(47,151,131,0.12)]">
					<b className="block truncate text-[6cqw] font-semibold leading-[1.2] text-[var(--inno-cover-chart-fg)]">
						{stem}
					</b>
					<div className="mt-[3cqw] flex items-center gap-[1.8cqw] truncate text-[3.5cqw] opacity-80">
						<span className="inline-block h-[2cqw] w-[2cqw] rounded-[3px] bg-[var(--inno-cover-chart-accent)]" />
						<span>{[ext, dirLabel, sizeLabel].filter(Boolean).join(" · ")}</span>
					</div>
					<svg viewBox="0 0 120 48" className="mt-[3.5cqw] w-full opacity-90">
						<path d="M2 10H118M2 24H118M2 38H118" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="1.2" />
						<rect x="6" y="18" width="12" height="20" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.35" />
						<rect x="24" y="12" width="12" height="26" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.65" />
						<rect x="42" y="21" width="12" height="17" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.4" />
						<rect x="60" y="8" width="12" height="30" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.85" />
						<rect x="78" y="15" width="12" height="23" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.5" />
						<rect x="96" y="10" width="12" height="28" rx="2" fill="var(--inno-cover-chart-accent)" opacity="0.9" />
					</svg>
				</div>
			</div>
		);
	}

	return (
		<div
			className="relative flex aspect-[1.94] w-full items-start justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)] [container-type:inline-size]"
			aria-hidden="true"
		>
			<div className="mt-[6cqw] w-[75%] rounded-[2cqw] bg-[var(--inno-cover-doc-paper)] p-[5.5cqw] text-start text-[var(--inno-cover-doc-fg)] shadow-[0_2px_10px_rgba(15,23,42,0.06)]">
				<b className="mb-[3.2cqw] block truncate text-[5cqw] font-semibold">
					{stem}
				</b>
				{snippet ? (
					<p className="line-clamp-3 text-[3.5cqw] leading-[1.55] opacity-75">
						{snippet}
					</p>
				) : (
					<div className="grid gap-[2.4cqw]">
						<span className="block h-[1.5cqw] w-[94%] rounded-full bg-[var(--inno-cover-doc-line)]" />
						<span className="block h-[1.5cqw] w-[78%] rounded-full bg-[var(--inno-cover-doc-line)]" />
						<span className="block h-[1.5cqw] w-[86%] rounded-full bg-[var(--inno-cover-doc-line)]" />
						{dirLabel || sizeLabel ? (
							<small className="mt-[1cqw] truncate text-[3.2cqw] opacity-65">
								{[dirLabel, sizeLabel].filter(Boolean).join(" · ")}
							</small>
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}
