import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowRight, Cable, ChevronRight, Puzzle } from "lucide-react";
import { PAGE_BANNER, PAGE_BANNER_TONE } from "../ui/index.js";
import type { PluginId } from "../../types/plugins.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const SPOTLIGHT_ART_DIR = `${prefix}plugin-spotlight`;

type SpotlightId = "mcp" | "codemode" | "computer-use";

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
];

export function PluginSpotlight({
	onOpenMcp,
	onOpenPlugin,
}: {
	onOpenMcp: () => void;
	onOpenPlugin: (id: PluginId) => void;
}) {
	const { t } = useTranslation();
	const [activeIndex, setActiveIndex] = useState(0);
	const scene = SCENES[activeIndex] ?? SCENES[0];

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
					choiceSub: t("plugins.spotlight.mcp.choiceSub", "外部工具"),
				};
			case "codemode":
				return {
					name: t("plugins.spotlight.codemode.name", "代码模式"),
					kind: t("plugins.spotlight.codemode.kind", "Agent 插件"),
					title: t("plugins.spotlight.codemode.title", "让代码处理重复工作"),
					desc: t("plugins.spotlight.codemode.desc", "用一段脚本批量调用工具，整理多份文件和资料。"),
					cta: t("plugins.spotlight.codemode.cta", "查看插件"),
					choiceLabel: t("plugins.spotlight.codemode.choiceLabel", "代码模式"),
					choiceSub: t("plugins.spotlight.codemode.choiceSub", "Agent 插件"),
				};
			case "computer-use":
				return {
					name: t("plugins.spotlight.computerUse.name", "电脑控制"),
					kind: t("plugins.spotlight.computerUse.kind", "Agent 插件"),
					title: t("plugins.spotlight.computerUse.title", "把桌面操作交给助手"),
					desc: t("plugins.spotlight.computerUse.desc", "在授权后，让助手协助点击、输入和切换窗口。"),
					cta: t("plugins.spotlight.computerUse.cta", "查看插件"),
					choiceLabel: t("plugins.spotlight.computerUse.choiceLabel", "电脑控制"),
					choiceSub: t("plugins.spotlight.computerUse.choiceSub", "Agent 插件"),
				};
		}
	};

	const activeCopy = getCopy(scene.id);

	function handleOpenFeatured() {
		if (scene.pluginId) onOpenPlugin(scene.pluginId);
		else onOpenMcp();
	}

	return (
		<section
			aria-label={t("plugins.spotlight.label", "精选推荐")}
			className="grid grid-cols-[minmax(0,1fr)_clamp(190px,22cqw,255px)] gap-[18px] @max-[800px]:grid-cols-[minmax(0,1fr)_160px] @max-[800px]:gap-2.5 @max-[670px]:block"
		>
			<button
				key={scene.id}
				type="button"
				onClick={handleOpenFeatured}
				className={`${PAGE_BANNER.spotlight} ${PAGE_BANNER_TONE[scene.tone]} group text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--inno-accent)] before:pointer-events-none before:absolute before:right-[-16%] before:top-[60%] before:-z-20 before:h-[112%] before:w-[78%] before:rotate-[-13deg] before:rounded-[50%] before:border-t before:border-white/70 before:bg-[linear-gradient(162deg,rgba(255,255,255,0.53),transparent_55%)] dark:before:border-white/10 dark:before:bg-[linear-gradient(162deg,rgba(255,255,255,0.08),transparent_55%)] after:pointer-events-none after:absolute after:right-[-33%] after:top-[50%] after:-z-20 after:h-[112%] after:w-[78%] after:rotate-[11deg] after:rounded-[50%] after:border-t after:border-white/70 after:bg-[linear-gradient(162deg,rgba(255,255,255,0.53),transparent_55%)] dark:after:border-white/10 dark:after:bg-[linear-gradient(162deg,rgba(255,255,255,0.08),transparent_55%)]`}
			>
				<span className="flex flex-wrap items-center gap-2 text-xs font-medium text-[var(--inno-accent)]">
					{scene.pluginId ? <Puzzle size={15} aria-hidden="true" /> : <Cable size={15} aria-hidden="true" />}
					<span>{activeCopy.kind}</span>
					<i className="h-[3px] w-[3px] rounded-full bg-current opacity-65" aria-hidden="true" />
					<span>{activeCopy.name}</span>
				</span>
				<strong className="mt-2 mb-1 max-w-full text-balance break-words text-xl font-semibold leading-snug tracking-[0.01em] text-[var(--inno-text)] @[840px]:text-2xl">
					{activeCopy.title}
				</strong>
				<span className="text-inno-caption leading-relaxed text-[var(--inno-text-muted)] @max-[670px]:text-xs">
					{activeCopy.desc}
				</span>
				<span className="mt-4 flex items-center gap-1.5 text-inno-caption font-medium text-[var(--inno-accent)] @max-[800px]:mt-3">
					<span>{activeCopy.cta}</span>
					<ArrowRight size={15} aria-hidden="true" className="transition-transform duration-[var(--inno-dur-ui)] group-hover:translate-x-0.5" />
				</span>
				<img
					src={scene.art}
					alt=""
					aria-hidden="true"
					className="pointer-events-none absolute right-[1%] top-0 -z-10 h-full w-[34%] object-contain transition-transform duration-[var(--inno-dur-modal)] ease-inno-out group-hover:-translate-y-1 group-hover:rotate-2 motion-reduce:transform-none dark:brightness-95 dark:saturate-95 @max-[480px]:hidden"
				/>
			</button>

			<div
				role="group"
				aria-label={t("plugins.spotlight.switchLabel", "切换推荐内容")}
				className="grid grid-rows-3 gap-[5px] @max-[670px]:mt-2 @max-[670px]:grid-cols-3 @max-[670px]:grid-rows-none"
			>
				{SCENES.map((item, idx) => {
					const active = idx === activeIndex;
					const copy = getCopy(item.id);
					return (
						<button
							key={item.id}
							type="button"
							aria-pressed={active}
							onClick={() => setActiveIndex(idx)}
							className={`flex items-center justify-start gap-2.5 rounded-xl py-1.5 pl-[7px] pr-[13px] text-left text-sm font-medium transition-colors duration-[var(--inno-dur-ui)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--inno-border-strong)] @max-[800px]:gap-1 @max-[800px]:pl-1 @max-[800px]:pr-2 @max-[670px]:justify-center @max-[670px]:p-1.5 @max-[670px]:text-xs ${
								active
									? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
									: "text-[var(--inno-text)] hover:bg-[var(--inno-surface-muted)]"
							}`}
						>
							<img
								src={item.art}
								alt=""
								aria-hidden="true"
								className="w-[54px] shrink-0 object-contain dark:brightness-95 dark:saturate-95 @max-[800px]:w-12 @max-[670px]:w-9 @max-[390px]:hidden"
							/>
							<span className="min-w-0">
								<span className="block truncate">{copy.choiceLabel}</span>
								<small className="mt-0.5 block truncate text-xs font-normal text-[var(--inno-text-subtle)] @max-[670px]:hidden">
									{copy.choiceSub}
								</small>
							</span>
							{active ? (
								<ChevronRight size={15} aria-hidden="true" className="ml-auto shrink-0 @max-[670px]:hidden" />
							) : null}
						</button>
					);
				})}
			</div>
		</section>
	);
}
