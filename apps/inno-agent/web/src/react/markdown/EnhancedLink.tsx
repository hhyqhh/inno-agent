import { ExternalLink, ShieldCheck, X } from "lucide-react";
import { Children, createContext, type ComponentProps, type MouseEvent, useContext, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ExtraProps } from "streamdown";
import { Button, Popover, PopoverContent, PopoverTrigger, Tooltip } from "../ui/index.js";

export interface MarkdownRelativeLinkHandler {
	/** Resolve a relative href to a display/canonical target path, or null if non-navigable. */
	resolve: (href: string) => string | null;
	/** Open the resolved target (e.g. switch the active skill file). */
	onOpen: (resolvedPath: string, rawHref: string) => void;
}

export const MarkdownRelativeLinkContext = createContext<MarkdownRelativeLinkHandler | null>(null);

type EnhancedLinkProps = ComponentProps<"a"> & ExtraProps & {
	"data-inno-relative-href"?: string;
};

function parseWebUrl(href: string | undefined): URL | null {
	if (!href) return null;
	try {
		const url = new URL(href);
		return url.protocol === "http:" || url.protocol === "https:" ? url : null;
	} catch {
		return null;
	}
}

function scrollToHeading(anchor: HTMLAnchorElement, href: string) {
	try {
		const raw = decodeURIComponent(href.slice(1));
		if (!raw) return;
		const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(raw) : raw.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
		if (!escaped) return;
		// Heading ids are prefixed per MarkdownRuntime instance, so resolve
		// within the anchor's own message — otherwise duplicate heading text in
		// an older message would win the suffix match and scroll away.
		const scope: ParentNode = anchor.closest(".inno-markdown") ?? document;
		const exact = scope.querySelector<HTMLElement>(`#${escaped}`);
		const needle = `-${raw.toLowerCase()}`;
		const suffix = Array.from(scope.querySelectorAll<HTMLElement>("h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]"))
			.find((heading) => heading.id.toLowerCase().endsWith(needle));
		(exact ?? suffix)?.scrollIntoView({ behavior: "smooth", block: "start" });
	} catch {
		// Malformed anchors ("#", bad percent-encoding) are a no-op, not a crash.
	}
}

export function EnhancedLink({
	href,
	children,
	className,
	node: _node,
	onClick,
	"data-inno-relative-href": relativeHref,
	...props
}: EnhancedLinkProps) {
	const { t } = useTranslation();
	const relativeLinkHandler = useContext(MarkdownRelativeLinkContext);
	const [confirming, setConfirming] = useState(false);
	const url = useMemo(() => parseWebUrl(href), [href]);
	const childText = Children.toArray(children).join("").trim();
	const isCitation = /^\d+$/.test(childText);

	if (href?.startsWith("#")) {
		return <a {...props} href={href} className={className} onClick={(event) => {
			onClick?.(event);
			if (event.defaultPrevented) return;
			event.preventDefault();
			scrollToHeading(event.currentTarget, href);
		}}>{children}</a>;
	}

	if (!url) {
		const rawRelative = typeof relativeHref === "string" && relativeHref ? relativeHref : undefined;
		if (rawRelative && relativeLinkHandler) {
			const resolved = relativeLinkHandler.resolve(rawRelative);
			if (resolved) {
				const { target: _target, rel: _rel, ...safeProps } = props;
				return (
					<Tooltip label={resolved} tier="passive">
						<a
							{...safeProps}
							href={`#${encodeURIComponent(resolved)}`}
							className={className}
							onClick={(event) => {
								onClick?.(event);
								if (event.defaultPrevented) return;
								event.preventDefault();
								relativeLinkHandler.onOpen(resolved, rawRelative);
							}}
						>
							{children}
						</a>
					</Tooltip>
				);
			}
		}
		return <span className={className}>{children}</span>;
	}

	const openExternal = () => {
		setConfirming(false);
		window.open(url.href, "_blank", "noopener,noreferrer");
	};
	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		setConfirming(true);
	};

	return (
		<Popover open={confirming} onOpenChange={setConfirming}>
			<span className="group/link relative inline">
				<Tooltip
					label={<span className="inline-flex items-center gap-1"><ExternalLink size={12} />{isCitation ? `${t("markdown.citation", "引用 {{index}}", { index: childText })} · ` : ""}{url.hostname}</span>}
					description={url.href}
					side="top"
					align="start"
				>
					<PopoverTrigger asChild>
						<a
							{...props}
							href={url.href}
							target="_blank"
							rel="noopener noreferrer"
							aria-label={isCitation ? t("markdown.citationAt", "引用 {{index}}：{{host}}", { index: childText, host: url.hostname }) : props["aria-label"]}
							className={isCitation ? `mx-0.5 inline-flex min-w-5 items-center justify-center rounded-full bg-[var(--inno-accent-soft)] px-1.5 text-[length:var(--inno-font-size-2xs)] font-medium leading-5 text-[var(--inno-accent)] no-underline ${className ?? ""}` : className}
							onClick={handleClick}
						>
							{isCitation ? childText : children}
						</a>
					</PopoverTrigger>
				</Tooltip>
			</span>
			<PopoverContent
				align="start"
				side="top"
				sideOffset={6}
				aria-label={t("markdown.externalLinkConfirm", "打开外部链接确认")}
				className="inno-markdown-link-confirm w-[min(18rem,calc(100vw-16px))] p-[10px] text-[length:var(--inno-font-size-body-xs)] text-[var(--inno-text)]"
			>
				<span className="flex items-start gap-2"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-[var(--inno-accent)]" /><span className="min-w-0"><span className="block font-medium">{t("markdown.externalLinkTitle", "即将打开外部网站")}</span><span className="mt-0.5 block truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-muted)]">{url.hostname}</span></span></span>
				<span className="mt-2 flex justify-end gap-1.5">
					<Button variant="ghost" size="xs" shape="pill" onClick={() => setConfirming(false)}><X size={12} />{t("common.cancel", "取消")}</Button>
					<Button variant="primary" size="xs" shape="pill" onClick={openExternal}>{t("markdown.continueOpen", "继续打开")}</Button>
				</span>
			</PopoverContent>
		</Popover>
	);
}
