import { useEffect, useMemo, useRef, useState } from "react";
import { workspaceFileUrl } from "../../api/workspace.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import {
	fileThumbnailCacheKey,
	getCachedFileThumbnail,
	loadFileThumbnail,
	shouldLoadFileThumbnail,
	type FileThumbnailResult,
} from "./file-thumbnail.js";
import { formatFileSize, isCodeFile } from "./start-page-utils.js";

export interface FileCoverArtProps {
	file: {
		path: string;
		name: string;
		size?: number;
		updatedAt?: string;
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

function objectPositionClass(position: "center" | "top" | "left top"): string {
	if (position === "center") return "object-center";
	if (position === "left top") return "object-left-top";
	return "object-top";
}

/**
 * Thumbnail artwork rendered on Workspace Start Page v2 pinned & grid cards.
 * Uses direct workspace image URLs, Electron native thumbnails (Tier B),
 * client-side PDF.js / @silurus/ooxml first-page renders (Tier A), or
 * real excerpts from /api/workspace/file-excerpt (Tier C).
 */
export function FileCoverArt({ file, workspaceId, previewText }: FileCoverArtProps) {
	const hostRef = useRef<HTMLDivElement | null>(null);
	const kind = kindFromName(file.name);
	const ext = extensionOf(file.name);
	const extLabel = fileExtLabel(file.name);
	const stem = fileDisplayStem(file.name);
	const dirLabel = fileDirectoryLabel(file.path);
	const sizeLabel = formatFileSize(file.size);
	const isCode = isCodeFile(file.name);
	const isDelimited = ext === ".csv" || ext === ".tsv";
	const inlineSnippet = useMemo(
		() => previewText?.replace(/\r\n/g, "\n").trim().slice(0, 260) || "",
		[previewText],
	);

	const target = useMemo(
		() => ({
			path: file.path,
			name: file.name,
			workspaceId: workspaceId ?? null,
			size: file.size,
			updatedAt: file.updatedAt,
			hasInlinePreviewText: Boolean(inlineSnippet),
		}),
		[file.name, file.path, file.size, file.updatedAt, inlineSnippet, workspaceId],
	);
	const targetKey = fileThumbnailCacheKey(target);
	const needsAsyncThumbnail = shouldLoadFileThumbnail(target);

	const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
	const [imgErrorKey, setImgErrorKey] = useState<string | null>(null);
	const [loadedState, setLoadedState] = useState<{ key: string; result: FileThumbnailResult } | null>(() => {
		const cached = getCachedFileThumbnail(target);
		return cached ? { key: targetKey, result: cached } : null;
	});

	useEffect(() => {
		if (!needsAsyncThumbnail || inView) return;
		const node = hostRef.current;
		if (!node || typeof IntersectionObserver === "undefined") {
			setInView(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					setInView(true);
					observer.disconnect();
				}
			},
			{ rootMargin: "120px" },
		);
		observer.observe(node);
		return () => observer.disconnect();
	}, [inView, needsAsyncThumbnail]);

	useEffect(() => {
		if (!needsAsyncThumbnail || !inView) return;
		const cached = getCachedFileThumbnail(target);
		if (cached) {
			setLoadedState((prev) => (prev?.key === targetKey && prev.result === cached ? prev : { key: targetKey, result: cached }));
			return;
		}
		let cancelled = false;
		void loadFileThumbnail(target).then((result) => {
			if (!cancelled) setLoadedState({ key: targetKey, result });
		});
		return () => {
			cancelled = true;
		};
	}, [inView, needsAsyncThumbnail, target, targetKey]);

	const hasImgError = imgErrorKey === targetKey;
	const resolved = loadedState?.key === targetKey ? loadedState.result : null;
	const metaLine = [extLabel, dirLabel, sizeLabel].filter(Boolean).join(" · ");

	if (kind === "image" && !hasImgError) {
		if (needsAsyncThumbnail) {
			if (resolved?.kind === "image") {
				return (
					<div
						ref={hostRef}
						className="relative flex aspect-[1.94] w-full items-center justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)]"
					>
						<img
							src={resolved.src}
							alt={file.name}
							loading="lazy"
							decoding="async"
							onError={() => setImgErrorKey(targetKey)}
							className="h-full w-full object-cover object-center"
						/>
					</div>
				);
			}
			if (resolved === null) {
				return (
					<div
						ref={hostRef}
						className="relative flex aspect-[1.94] w-full items-center justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)]"
						aria-hidden="true"
					/>
				);
			}
		}
		return (
			<div
				ref={hostRef}
				className="relative flex aspect-[1.94] w-full items-center justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)]"
			>
				<img
					src={workspaceFileUrl(file.path, workspaceId ?? undefined)}
					alt={file.name}
					loading="lazy"
					decoding="async"
					onError={() => setImgErrorKey(targetKey)}
					className="h-full w-full object-cover"
				/>
			</div>
		);
	}

	if (resolved?.kind === "image" && !hasImgError) {
		const bgClass = kind === "ppt"
			? "bg-[image:var(--inno-cover-slide-bg)]"
			: kind === "xls"
				? "bg-[image:var(--inno-cover-chart-bg)]"
				: "bg-[var(--inno-cover-doc-bg)]";
		return (
			<div
				ref={hostRef}
				className={`relative flex aspect-[1.94] w-full items-center justify-center overflow-hidden ${bgClass}`}
				aria-hidden="true"
			>
				<img
					src={resolved.src}
					alt=""
					loading="lazy"
					decoding="async"
					onError={() => setImgErrorKey(targetKey)}
					className={`h-full w-full object-cover ${objectPositionClass(resolved.position)}`}
				/>
			</div>
		);
	}

	const excerptText = inlineSnippet || (resolved?.kind === "excerpt" ? resolved.excerpt : "");
	const excerptMeta = resolved?.kind === "excerpt" ? resolved.meta : undefined;

	if (kind === "ppt") {
		return (
			<div
				ref={hostRef}
				className="inno-ws-cover-slide relative flex aspect-[1.94] w-full items-center overflow-hidden bg-[image:var(--inno-cover-slide-bg)] text-left text-[var(--inno-cover-slide-fg)] [container-type:inline-size]"
				aria-hidden="true"
			>
				<div className="relative z-[1] mx-[7cqw] grid min-w-0 flex-1 gap-[1.8cqw] leading-[1.3]">
					<small className="truncate text-[3.5cqw] font-medium tracking-[0.06em] text-[var(--inno-cover-slide-muted)]">
						{dirLabel || extLabel}
					</small>
					<b className="line-clamp-2 text-[6.5cqw] font-semibold leading-[1.3] tracking-[0.01em]">
						{stem}
					</b>
					{excerptText ? (
						<p className="line-clamp-2 text-[3.4cqw] leading-[1.45] text-[var(--inno-cover-slide-muted)]">
							{excerptText}
						</p>
					) : file.sourceSessionTitle || sizeLabel ? (
						<span className="truncate text-[3.7cqw] text-[var(--inno-cover-slide-muted)]">
							{[file.sourceSessionTitle, sizeLabel].filter(Boolean).join(" · ")}
						</span>
					) : null}
				</div>
			</div>
		);
	}

	if (kind === "xls") {
		return (
			<div
				ref={hostRef}
				className="relative flex aspect-[1.94] w-full items-center overflow-hidden bg-[image:var(--inno-cover-chart-bg)] text-left text-[var(--inno-cover-chart-fg)] [container-type:inline-size]"
				aria-hidden="true"
			>
				<div className="absolute inset-[6.5cqw_7cqw_-1cqw] rounded-t-[4cqw] bg-[var(--inno-cover-chart-paper)] px-[6cqw] pt-[5cqw] shadow-[0_3px_13px_rgba(47,151,131,0.12)]">
					<b className="block truncate text-[5.6cqw] font-semibold leading-[1.2] text-[var(--inno-cover-chart-fg)]">
						{stem}
					</b>
					<div className="mt-[2.4cqw] flex items-center gap-[1.8cqw] truncate text-[3.3cqw] opacity-80">
						<span className="inline-block h-[2cqw] w-[2cqw] shrink-0 rounded-[3px] bg-[var(--inno-cover-chart-accent)]" />
						<span className="truncate">{excerptMeta || metaLine}</span>
					</div>
					{excerptText ? (
						<p className={`mt-[2.8cqw] line-clamp-4 whitespace-pre-wrap break-words text-[3.2cqw] leading-[1.5] opacity-80 ${isDelimited ? "font-mono" : ""}`}>
							{excerptText}
						</p>
					) : (
						<p className="mt-[3.2cqw] truncate text-[3.2cqw] opacity-65">
							{excerptMeta ? metaLine : sizeLabel || extLabel}
						</p>
					)}
				</div>
			</div>
		);
	}

	return (
		<div
			ref={hostRef}
			className="relative flex aspect-[1.94] w-full items-start justify-center overflow-hidden bg-[var(--inno-cover-doc-bg)] [container-type:inline-size]"
			aria-hidden="true"
		>
			<div className="mt-[6cqw] w-[78%] rounded-[2cqw] bg-[var(--inno-cover-doc-paper)] p-[5cqw] text-start text-[var(--inno-cover-doc-fg)] shadow-[0_2px_10px_rgba(15,23,42,0.06)]">
				<b className="mb-[2.4cqw] block truncate text-[4.8cqw] font-semibold">
					{stem}
				</b>
				{excerptText ? (
					<p className={`line-clamp-4 whitespace-pre-wrap break-words text-[3.3cqw] leading-[1.5] opacity-80 ${isCode ? "font-mono" : ""}`}>
						{excerptText}
					</p>
				) : (
					<small className="block truncate text-[3.2cqw] opacity-65">
						{excerptMeta || metaLine}
					</small>
				)}
			</div>
		</div>
	);
}
