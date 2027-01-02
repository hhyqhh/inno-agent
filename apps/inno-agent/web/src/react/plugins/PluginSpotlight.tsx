import { useCallback, useEffect, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Cable, ChevronLeft, ChevronRight, Puzzle } from "lucide-react";
import { IconButton, PAGE_BANNER_TONE } from "../ui/index.js";
import { isReducedMotionPreferred, subscribeReducedMotionChange } from "../../utils/reduce-motion.js";
import type { PluginId } from "../../types/plugins.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const SPOTLIGHT_ART_DIR = `${prefix}plugin-spotlight`;
const AUTO_PLAY_INTERVAL_MS = 5000;

type SpotlightId = "mcp" | "codemode" | "computer-use" | "generative-ui";

interface SpotlightScene {
	id: SpotlightId;
	pluginId: PluginId | null;
	art: string;
	tone: keyof typeof PAGE_BANNER_TONE;
}

const SCENES: SpotlightScene[] = [
	{
		id: "mcp",
		pluginId: null,
		art: `${SPOTLIGHT_ART_DIR}/mcp-weather.svg`,
		tone: "accent",
	},
	{
		id: "codemode",
		pluginId: "codemode",
		art: `${SPOTLIGHT_ART_DIR}/codemode.svg`,
		tone: "violet",
	},
	{
		id: "computer-use",
		pluginId: "computer-use",
		art: `${SPOTLIGHT_ART_DIR}/computer-use.svg`,
		tone: "mint",
	},
	{
		id: "generative-ui",
		pluginId: "generative-ui",
		art: `${SPOTLIGHT_ART_DIR}/generative-ui.svg`,
		tone: "gold",
	},
];

const SLIDE_DECOR_CLASS =
	"before:pointer-events-none before:absolute before:right-[-10%] before:top-[58%] before:-z-20 before:h-[115%] before:w-[68%] before:rotate-[-12deg] before:rounded-[50%] before:border-t before:border-white/70 before:bg-[linear-gradient(162deg,rgba(255,255,255,0.53),transparent_55%)] dark:before:border-white/10 dark:before:bg-[linear-gradient(162deg,rgba(255,255,255,0.08),transparent_55%)] after:pointer-events-none after:absolute after:right-[-24%] after:top-[48%] after:-z-20 after:h-[115%] after:w-[68%] after:rotate-[10deg] after:rounded-[50%] after:border-t after:border-white/70 after:bg-[linear-gradient(162deg,rgba(255,255,255,0.53),transparent_55%)] dark:after:border-white/10 dark:after:bg-[linear-gradient(162deg,rgba(255,255,255,0.08),transparent_55%)]";

export function PluginSpotlight({
	onOpenMcp,
	onOpenPlugin,
}: {
	onOpenMcp: () => void;
	onOpenPlugin: (id: PluginId) => void;
}) {
	const { t } = useTranslation();
	const [activeIndex, setActiveIndex] = useState(0);
	const [isHovered, setIsHovered] = useState(false);
	const [isFocused, setIsFocused] = useState(false);
	const reducedMotion = useSyncExternalStore(subscribeReducedMotionChange, isReducedMotionPreferred, isReducedMotionPreferred);
	const count = SCENES.length;

	const goTo = useCallback((index: number) => {
		setActiveIndex(((index % count) + count) % count);
	}, [count]);
	const goPrev = useCallback(() => goTo(activeIndex - 1), [activeIndex, goTo]);
	const goNext = useCallback(() => goTo(activeIndex + 1), [activeIndex, goTo]);

	const isPaused = isHovered || isFocused || reducedMotion;
	useEffect(() => {
		if (isPaused || count <= 1) return;
		// Restart the interval on every `activeIndex` change so manual clicks
		// never get immediately overridden by the pending tick.
		const timer = window.setInterval(() => {
			if (typeof document !== "undefined" && document.hidden) return;
			setActiveIndex((prev) => (prev + 1) % count);
		}, AUTO_PLAY_INTERVAL_MS);
		return () => window.clearInterval(timer);
	}, [isPaused, activeIndex, count]);

	const getCopy = (id: SpotlightId) => {
		switch (id) {
			case "mcp":
				return {
					name: t("plugins.spotlight.mcp.name", "外部工具"),
					kind: t("plugins.spotlight.mcp.kind", "MCP 服务"),
					title: t("plugins.spotlight.mcp.title", "连接外部服务，扩展助手能力"),
					desc: t("plugins.spotlight.mcp.desc", "按需接入天气查询等 MCP 服务，在对话中直接获取实时信息。"),
					cta: t("plugins.spotlight.mcp.cta", "管理 MCP 服务"),
					choiceLabel: t("plugins.spotlight.mcp.choiceLabel", "MCP 服务"),
				};
			case "codemode":
				return {
					name: t("plugins.spotlight.codemode.name", "代码模式"),
					kind: t("plugins.spotlight.codemode.kind", "Agent 插件"),
					title: t("plugins.spotlight.codemode.title", "让代码处理重复工作"),
					desc: t("plugins.spotlight.codemode.desc", "用一段脚本批量调用工具，整理多份文件和资料。"),
					cta: t("plugins.spotlight.codemode.cta", "查看插件"),
					choiceLabel: t("plugins.spotlight.codemode.choiceLabel", "代码模式"),
				};
			case "computer-use":
				return {
					name: t("plugins.spotlight.computerUse.name", "电脑控制"),
					kind: t("plugins.spotlight.computerUse.kind", "Agent 插件"),
					title: t("plugins.spotlight.computerUse.title", "把桌面操作交给助手"),
					desc: t("plugins.spotlight.computerUse.desc", "在授权后，让助手协助点击、输入和切换窗口。"),
					cta: t("plugins.spotlight.computerUse.cta", "查看插件"),
					choiceLabel: t("plugins.spotlight.computerUse.choiceLabel", "电脑控制"),
				};
			case "generative-ui":
				return {
					name: t("plugins.spotlight.generativeUi.name", "生成式界面"),
					kind: t("plugins.spotlight.generativeUi.kind", "OpenUI 插件"),
					title: t("plugins.spotlight.generativeUi.title", "把回答变成可交互卡片"),
					desc: t("plugins.spotlight.generativeUi.desc", "在对话中直接渲染图表、滑块、闪卡与 SVG 演示。"),
					cta: t("plugins.spotlight.generativeUi.cta", "查看插件"),
					choiceLabel: t("plugins.spotlight.generativeUi.choiceLabel", "生成式界面"),
				};
		}
	};

	const handleOpen = (scene: SpotlightScene) => {
		if (scene.pluginId) onOpenPlugin(scene.pluginId);
		else onOpenMcp();
	};

	const handleBlurCapture = (event: FocusEvent<HTMLElement>) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
			setIsFocused(false);
		}
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		if (event.key === "ArrowLeft") {
			event.preventDefault();
			goPrev();
		} else if (event.key === "ArrowRight") {
			event.preventDefault();
			goNext();
		}
	};

	return (
		<section
			aria-label={t("plugins.spotlight.label", "精选推荐")}
			aria-roledescription="carousel"
			className="group/spotlight relative w-full min-w-0 overflow-hidden rounded-2xl border border-inno-border"
			onMouseEnter={() => setIsHovered(true)}
			onMouseLeave={() => setIsHovered(false)}
			onFocusCapture={() => setIsFocused(true)}
			onBlurCapture={handleBlurCapture}
			onKeyDown={handleKeyDown}
		>
			<div
				className={reducedMotion ? "flex w-full" : "flex w-full transition-transform duration-500 ease-inno-out"}
				style={{ transform: `translateX(-${activeIndex * 100}%)` }}
			>
				{SCENES.map((scene, idx) => {
					const active = idx === activeIndex;
					const copy = getCopy(scene.id);
					return (
						<button
							key={scene.id}
							type="button"
							aria-hidden={!active}
							tabIndex={active ? 0 : -1}
							onClick={() => handleOpen(scene)}
							className={`relative isolate flex min-h-[192px] w-full shrink-0 flex-col items-start justify-center overflow-hidden pb-9 pl-10 pr-[34%] pt-6 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--inno-accent)] @max-[620px]:min-h-[168px] @max-[620px]:pb-8 @max-[620px]:pl-8 @max-[620px]:pr-[30%] @max-[620px]:pt-5 @max-[480px]:px-6 ${PAGE_BANNER_TONE[scene.tone]} ${SLIDE_DECOR_CLASS} group`}
						>
							<span className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--inno-accent)]">
								{scene.pluginId ? <Puzzle size={15} aria-hidden="true" /> : <Cable size={15} aria-hidden="true" />}
								<span>{copy.kind}</span>
								<i className="h-[3px] w-[3px] rounded-full bg-current opacity-65" aria-hidden="true" />
								<span>{copy.name}</span>
							</span>
							<strong className="mb-1 mt-2 max-w-full text-balance break-words text-xl font-semibold leading-snug tracking-[0.01em] text-[var(--inno-text)] @[720px]:text-2xl">
								{copy.title}
							</strong>
							<span className="max-w-[520px] text-inno-caption leading-relaxed text-[var(--inno-text-muted)] @max-[620px]:text-xs">
								{copy.desc}
							</span>
							<span className="mt-4 flex items-center gap-1.5 text-inno-caption font-medium text-[var(--inno-accent)] @max-[620px]:mt-3">
								<span>{copy.cta}</span>
								<ArrowRight size={15} aria-hidden="true" className="transition-transform duration-[var(--inno-dur-ui)] [html[data-effective-motion=full]_&]:group-hover:translate-x-0.5" />
							</span>
							<img
								src={scene.art}
								alt=""
								aria-hidden="true"
								className="pointer-events-none absolute right-[5%] top-0 -z-10 h-full w-[26%] max-w-[260px] object-contain transition-transform duration-[var(--inno-dur-modal)] ease-inno-out [html[data-effective-motion=full]_&]:group-hover:-translate-y-1 [html[data-effective-motion=full]_&]:group-hover:rotate-2 dark:brightness-95 dark:saturate-95 @max-[480px]:hidden"
							/>
						</button>
					);
				})}
			</div>

			<IconButton
				aria-label={t("plugins.spotlight.prev", "上一项")}
				variant="secondary"
				size="sm"
				shape="pill"
				onClick={goPrev}
				className="absolute left-2.5 top-1/2 z-10 -translate-y-1/2 border border-inno-border bg-[var(--inno-surface-raised)]/85 opacity-0 shadow-sm backdrop-blur-sm transition-opacity duration-[var(--inno-dur-ui)] group-hover/spotlight:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none @max-[480px]:hidden"
			>
				<ChevronLeft size={15} aria-hidden="true" />
			</IconButton>
			<IconButton
				aria-label={t("plugins.spotlight.next", "下一项")}
				variant="secondary"
				size="sm"
				shape="pill"
				onClick={goNext}
				className="absolute right-2.5 top-1/2 z-10 -translate-y-1/2 border border-inno-border bg-[var(--inno-surface-raised)]/85 opacity-0 shadow-sm backdrop-blur-sm transition-opacity duration-[var(--inno-dur-ui)] group-hover/spotlight:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none @max-[480px]:hidden"
			>
				<ChevronRight size={15} aria-hidden="true" />
			</IconButton>

			<div
				role="group"
				aria-label={t("plugins.spotlight.switchLabel", "切换推荐内容")}
				className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5"
			>
				{SCENES.map((item, idx) => {
					const active = idx === activeIndex;
					const copy = getCopy(item.id);
					return (
						<button
							key={item.id}
							type="button"
							aria-pressed={active}
							aria-label={copy.choiceLabel}
							title={copy.choiceLabel}
							onClick={() => goTo(idx)}
							className={`h-1.5 rounded-full transition-all duration-300 ease-inno-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--inno-accent)] motion-reduce:transition-none ${
								active
									? "w-6 bg-[var(--inno-accent)]"
									: "w-1.5 bg-[var(--inno-text-subtle)]/40 hover:bg-[var(--inno-text-subtle)]/70"
							}`}
						>
							<span className="sr-only">{copy.choiceLabel}</span>
						</button>
					);
				})}
			</div>
		</section>
	);
}
