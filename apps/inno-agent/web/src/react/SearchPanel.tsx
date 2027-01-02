import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BookOpen, File, Folder, MessageSquareText, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SearchCategory, SearchResponse, SearchResult, SearchResultCategory } from "../../../src/shared/search.js";
import { searchInnoAgent } from "../api/search.js";
import { Button, cn, Dialog, getTabTriggerId, IconButton, Input, MenuOption, TabPanel, Tabs, WorkingLogo } from "./ui/index.js";

const SEARCH_CATEGORIES: SearchCategory[] = ["all", "conversation", "workspace", "file", "knowledge"];
const EMPTY_RESULTS: SearchResponse = { results: [], total: 0, counts: {} };

function resultIcon(category: SearchResultCategory) {
	switch (category) {
		case "conversation": return <MessageSquareText size={15} />;
		case "workspace": return <Folder size={15} />;
		case "file": return <File size={15} />;
		case "knowledge": return <BookOpen size={15} />;
	}
}

function useSearchResults(query: string, category: SearchCategory) {
	const { t } = useTranslation();
	const trimmed = query.trim();
	const search = useMemo(() => ({ query: trimmed, category }), [trimmed, category]);
	const [page, setPage] = useState<{
		search: typeof search;
		response: SearchResponse;
		loadingMore: boolean;
		error: string;
	} | null>(null);
	// The debounce delays only I/O. A previous page must never be selectable
	// or supply a pagination offset for the new query, even before effects run.
	const current = page?.search === search ? page : null;
	const request = useRef<AbortController | null>(null);
	useEffect(() => {
		if (!search.query) {
			setPage(null);
			return;
		}
		const controller = new AbortController();
		request.current = controller;
		const timer = window.setTimeout(() => {
			if (controller.signal.aborted) return;
			void searchInnoAgent(search.query, search.category, controller.signal)
				.then((next) => {
					// Cancellation can race with a resolved response; never restore stale results.
					if (!controller.signal.aborted) {
						setPage({ search, response: next, loadingMore: false, error: "" });
					}
				})
				.catch((reason: unknown) => {
					if (!controller.signal.aborted) {
						setPage({
							search,
							response: EMPTY_RESULTS,
							loadingMore: false,
							error: reason instanceof Error ? reason.message : t("globalSearch.failed"),
						});
					}
				});
		}, 180);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
			if (request.current === controller) request.current = null;
		};
	}, [search, t]);
	const loadMore = async () => {
		const controller = request.current;
		if (!controller || !current || current.response.nextOffset === undefined || current.loadingMore) return;
		setPage({ ...current, loadingMore: true, error: "" });
		try {
			const next = await searchInnoAgent(search.query, search.category, controller.signal, current.response.nextOffset);
			if (controller.signal.aborted) return;
			const merged = new Map(current.response.results.map((result) => [result.id, result]));
			for (const result of next.results) merged.set(result.id, result);
			setPage({ search, response: { ...next, results: [...merged.values()] }, loadingMore: false, error: "" });
		} catch (reason) {
			if (!controller.signal.aborted) {
				setPage({ ...current, error: reason instanceof Error ? reason.message : t("globalSearch.failed") });
			}
		}
	};
	return {
		...(current?.response ?? EMPTY_RESULTS),
		loading: Boolean(trimmed) && !current,
		loadingMore: current?.loadingMore ?? false,
		error: current?.error ?? "",
		loadMore,
	};
}

interface SearchPanelProps {
	standalone?: boolean;
	macTitlebarInset?: boolean;
	onClose: () => void;
	onNavigate: (result: SearchResult) => void | Promise<void>;
}

const SearchResultRow = memo(function SearchResultRow({
	id, result, dateFormatter, archivedLabel, active, highlighted, onPointerMove, onOpen,
}: {
	id: string;
	result: SearchResult;
	dateFormatter: Intl.DateTimeFormat;
	archivedLabel: string;
	active: boolean;
	highlighted: boolean;
	onPointerMove: () => void;
	onOpen: (result: SearchResult) => void;
}) {
	const timestamp = result.category === "conversation" ? Date.parse(result.subtitle) : Number.NaN;
	return (
		<MenuOption
			id={id}
			className="inno-search-result items-center w-full min-w-0 min-h-[60px] [html[data-ui-scale=compact]_&]:min-h-[56px] p-2 text-left"
			type="button"
			role="option"
			aria-selected={active}
			tabIndex={-1}
			data-active={highlighted}
			data-highlighted={highlighted ? "" : undefined}
			onPointerMove={onPointerMove}
			onClick={() => onOpen(result)}
		>
			<span className="inno-search-result-icon inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg bg-inno-surface-muted text-inno-text-subtle" aria-hidden="true">{resultIcon(result.category)}</span>
			<span className="inno-search-result-copy flex flex-1 flex-col gap-1 min-w-0">
				<span className="inno-search-result-heading flex items-center gap-2 min-w-0">
					<span className="inno-search-result-title min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-sm leading-[22px] [html[data-ui-scale=compact]_&]:leading-[20px] font-medium">{result.title}</span>
					{result.archived ? <span className="inno-search-result-badge shrink-0 px-1.5 py-0.5 rounded-full bg-inno-surface-muted text-inno-text-subtle text-xs leading-none font-normal">{archivedLabel}</span> : null}
					{!Number.isNaN(timestamp) ? (
						<time className="inno-search-result-time overflow-hidden text-xs leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px] text-ellipsis whitespace-nowrap shrink-0 ml-auto text-inno-text-subtle tabular-nums max-[641px]:hidden" dateTime={result.subtitle}>{dateFormatter.format(timestamp)}</time>
					) : null}
				</span>
				{result.category === "file" || result.category === "workspace" ? (
					<span className="inno-search-result-subtitle overflow-hidden text-inno-text-muted text-xs leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px] text-ellipsis whitespace-nowrap">{result.subtitle}</span>
				) : result.snippet ? <span className="inno-search-result-snippet overflow-hidden text-inno-text-muted text-xs leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px] text-ellipsis whitespace-nowrap">{result.snippet}</span> : null}
			</span>
		</MenuOption>
	);
});

export function SearchPanel({ standalone = false, macTitlebarInset = false, onClose, onNavigate }: SearchPanelProps) {
	const { t, i18n } = useTranslation();
	const [query, setQuery] = useState("");
	const [category, setCategory] = useState<SearchCategory>("all");
	const [activeIndex, setActiveIndex] = useState(0);
	const [keyboardActive, setKeyboardActive] = useState(true);
	const id = useId();
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const { results, counts, nextOffset, loading, loadingMore, error, loadMore } = useSearchResults(query, category);
	const dateFormatter = useMemo(() => new Intl.DateTimeFormat(i18n?.language, {
		year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
	}), [i18n?.language]);
	const categoryNames = useMemo<Record<SearchCategory, string>>(() => ({
		all: t("globalSearch.tabs.all"),
		conversation: t("globalSearch.tabs.conversation"),
		workspace: t("globalSearch.tabs.workspace"),
		file: t("globalSearch.tabs.file"),
		knowledge: t("globalSearch.tabs.knowledge"),
	}), [t]);
	const resultGroups = useMemo(() => {
		if (category !== "all") return [{ category, results }];
		return (["conversation", "workspace", "file", "knowledge"] as const)
			.map((item) => ({ category: item, results: results.filter((result) => result.category === item) }))
			.filter((group) => group.results.length > 0);
	}, [category, results]);
	const orderedResults = useMemo(() => resultGroups.flatMap((group) => group.results), [resultGroups]);
	const archivedLabel = t("globalSearch.archived");

	const handleResultPointerMove = useCallback(() => setKeyboardActive(false), []);
	const openResult = useCallback((result: SearchResult) => {
		void onNavigate(result.category === "conversation" ? { ...result, query: query.trim() } : result);
	}, [onNavigate, query]);
	const updateQuery = (next: string) => {
		setQuery(next);
		setActiveIndex(0);
		listRef.current?.scrollTo?.({ top: 0 });
	};
	const updateCategory = (next: SearchCategory) => {
		setCategory(next);
		setActiveIndex(0);
		listRef.current?.scrollTo?.({ top: 0 });
	};

	useEffect(() => {
		inputRef.current?.focus();
	}, []);
	useEffect(() => {
		if (!keyboardActive) return;
		listRef.current?.querySelector<HTMLElement>("[data-active='true']")?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, keyboardActive]);

	const selectCategory = (delta: number) => {
		const currentIndex = SEARCH_CATEGORIES.indexOf(category);
		const nextIndex = (currentIndex + delta + SEARCH_CATEGORIES.length) % SEARCH_CATEGORIES.length;
		updateCategory(SEARCH_CATEGORIES[nextIndex]);
		inputRef.current?.focus();
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.defaultPrevented || event.nativeEvent.isComposing) return;
		if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			onClose();
			return;
		}
		if ((event.ctrlKey || event.metaKey) && event.key === "ArrowLeft") {
			event.preventDefault();
			selectCategory(-1);
			return;
		}
		if ((event.ctrlKey || event.metaKey) && event.key === "ArrowRight") {
			event.preventDefault();
			selectCategory(1);
			return;
		}
		// Tabs and buttons own their activation keys. Only the search input drives results.
		if (event.target !== inputRef.current) return;
		setKeyboardActive(true);
		if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
			const input = event.target instanceof HTMLInputElement ? event.target : null;
			const atEdge = !input || !query || (event.key === "ArrowLeft"
				? input.selectionStart === 0 && input.selectionEnd === 0
				: input.selectionStart === input.value.length && input.selectionEnd === input.value.length);
			if (atEdge) {
				event.preventDefault();
				selectCategory(event.key === "ArrowLeft" ? -1 : 1);
				return;
			}
		}
		if (event.key === "ArrowDown" && orderedResults.length > 0) {
			event.preventDefault();
			setActiveIndex((index) => (index + 1) % orderedResults.length);
			return;
		}
		if (event.key === "ArrowUp" && orderedResults.length > 0) {
			event.preventDefault();
			setActiveIndex((index) => (index - 1 + orderedResults.length) % orderedResults.length);
			return;
		}
		if (event.key === "Enter" && orderedResults[activeIndex]) {
			event.preventDefault();
			openResult(orderedResults[activeIndex]);
		}
	};

	let resultIndex = -1;
	const surface = (
		<div
			className={cn(
				"inno-search-surface box-border flex flex-col min-w-0 min-h-0 text-inno-text overflow-hidden",
				standalone
					? "inno-search-surface--window w-full h-full border-0 rounded-none bg-transparent shadow-none"
					: "inno-search-surface--overlay bg-inno-surface border border-inno-border rounded-xl shadow-inno-soft w-[min(800px,100%)] h-[min(640px,100%)] max-h-full p-4 max-[641px]:w-full max-[641px]:h-full max-[641px]:max-h-full max-[641px]:p-3 max-[641px]:rounded-xl",
			)}
			role={standalone ? "region" : undefined}
			aria-label={standalone ? t("globalSearch.open") : undefined}
			onKeyDown={onKeyDown}
		>
			<div className="inno-search-header flex items-center gap-2 min-w-0 min-h-[36px] shrink-0">
				<div className="inno-search-input-wrap relative flex items-center gap-2 min-w-0 flex-1 min-h-[36px] px-3 border border-inno-border rounded-lg bg-inno-surface text-inno-text-subtle [-webkit-app-region:no-drag] focus-within:border-inno-border-strong [&>svg]:shrink-0">
					<Search size={16} aria-hidden="true" />
					<Input
						ref={inputRef}
						data-autofocus
						variant="bare"
						className="flex-1 text-sm"
						role="combobox"
						aria-autocomplete="list"
						aria-expanded={orderedResults.length > 0}
						aria-controls={`${id}-results`}
						aria-activedescendant={orderedResults[activeIndex] ? `${id}-result-${activeIndex}` : undefined}
						value={query}
						onChange={(event) => updateQuery(event.target.value)}
						placeholder={t("globalSearch.placeholder")}
						aria-label={t("globalSearch.placeholder")}
						autoComplete="off"
						spellCheck={false}
					/>
					{query ? <Button variant="ghost" size="xs" onClick={() => { updateQuery(""); inputRef.current?.focus(); }}>
						{t("globalSearch.clear")}
					</Button> : null}
				</div>
				{!standalone ? (
					<IconButton variant="ghost" size="sm" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				) : null}
			</div>

			<Tabs id={id} value={category} onValueChange={updateCategory}
				items={SEARCH_CATEGORIES.map((item) => ({ value: item, label: categoryNames[item] }))}
				ariaLabel={t("globalSearch.open")} className="inno-search-tabs mt-2 shrink-0 border-b border-inno-border" />

			<TabPanel ref={listRef} id={id} labelledBy={getTabTriggerId(id, category)} className="inno-search-results relative flex-1 min-h-0 overflow-auto overscroll-contain py-4">
			<div id={`${id}-results`} role="listbox" aria-label={categoryNames[category]} aria-busy={loading}>
				{!query.trim() ? (
					<div className="inno-search-empty flex flex-col items-center justify-center gap-2 min-h-[150px] text-sm absolute inset-0 text-inno-text-subtle [&_p]:m-0 [&_p]:text-inno-text-subtle">
						<Search size={32} strokeWidth={1.7} aria-hidden="true" />
						<p>{t("globalSearch.emptyPrompt")}</p>
					</div>
				) : loading && results.length === 0 ? (
					<div role="status" className="inno-search-status absolute inset-0 flex items-center justify-center gap-2 min-h-[150px] text-center text-inno-text-muted text-sm"><WorkingLogo />{t("globalSearch.loading")}</div>
				) : error && results.length === 0 ? (
					<div className="inno-search-status absolute inset-0 flex items-center justify-center gap-2 min-h-[150px] text-center text-inno-text-muted text-sm" role="alert">{error}</div>
				) : results.length === 0 ? (
					<div className="inno-search-status absolute inset-0 flex items-center justify-center gap-2 min-h-[150px] text-center text-inno-text-muted text-sm">{t("globalSearch.noResults")}</div>
				) : resultGroups.map((group) => (
					<section key={group.category} role="group" className="inno-search-group [&+.inno-search-group]:mt-6" aria-label={categoryNames[group.category]}>
						<div className="inno-search-group-heading flex items-center justify-between gap-2 min-h-[28px] px-2">
							<h2 className="inno-search-group-title m-0 text-inno-text-subtle text-xs font-medium leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px]">{categoryNames[group.category]} <span className="ml-1 font-normal tabular-nums">({counts?.[group.category] ?? group.results.length})</span></h2>
							{category === "all" && (counts?.[group.category] ?? 0) > group.results.length ? (
								<Button variant="ghost" size="xs" onClick={() => { updateCategory(group.category); inputRef.current?.focus(); }}>
									{t("globalSearch.viewAll")}
								</Button>
							) : null}
						</div>
						{group.results.map((result) => {
							resultIndex += 1;
							const index = resultIndex;
							const active = index === activeIndex;
							return (
								<SearchResultRow
									key={result.id}
									id={`${id}-result-${index}`}
									result={result}
									dateFormatter={dateFormatter}
									archivedLabel={archivedLabel}
									active={active}
									highlighted={active && keyboardActive}
									onPointerMove={handleResultPointerMove}
									onOpen={openResult}
								/>
							);
						})}
					</section>
				))}
			</div>
			{results.length > 0 && error ? <div className="inno-search-page-error p-2 text-inno-danger text-xs leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px]" role="alert">{error}</div> : null}
			{nextOffset !== undefined ? <div className="inno-search-more flex justify-center pt-3 pb-1">
				<Button variant="ghost" size="xs" disabled={loadingMore} onClick={() => void loadMore()}>
					{loadingMore ? t("globalSearch.loading") : t("globalSearch.loadMore")}
				</Button>
			</div> : null}
			</TabPanel>

			<footer className={cn(
				"inno-search-footer flex flex-wrap items-center gap-y-2 gap-x-4 px-2 pt-[5px] border-t border-inno-border text-inno-text-subtle text-xs leading-[18px] [html[data-ui-scale=compact]_&]:leading-[16px]",
				standalone ? "min-h-[37px] pb-2" : "min-h-[36px] pb-0",
			)}>
				<span>{t("globalSearch.shortcuts.move")}</span>
				<span>{t("globalSearch.shortcuts.open")}</span>
				<span>{t("globalSearch.shortcuts.switch")}</span>
				<span>{t("globalSearch.shortcuts.close")}</span>
			</footer>
		</div>
	);

	if (standalone) return (
		<div className={cn(
			"inno-search-window-root box-border w-full h-[100dvh] min-h-0 px-4 pt-2 pb-0 text-inno-text bg-inno-chat",
			macTitlebarInset && "inno-search-window-root--mac-titlebar relative pt-8",
		)}>
			{macTitlebarInset ? <div className="inno-search-window-drag-region absolute top-0 right-0 left-[76px] h-8 [-webkit-app-region:drag]" aria-hidden="true" /> : null}
			{surface}
		</div>
	);
	return (
		<Dialog className="inno-search-overlay flex items-center justify-center m-0 p-0 border-0 bg-transparent outline-none max-[641px]:items-stretch max-[641px]:p-2" label={t("globalSearch.open")} onClose={onClose}>
			{surface}
		</Dialog>
	);
}
