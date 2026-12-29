import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { listWorkspacePrivateSkills } from "../../api/workspace.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import {
	getFriendlySkillDescription,
	getFriendlySkillName,
	getShortSkillName,
} from "../../i18n/skill-descriptions.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import { subscribeWorkspacePrivateSkillsChanged } from "../../stores/workspace-store-helpers.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import type { PrivateSkillIconId, WorkspacePrivateSkill } from "../../types/workspace.js";
import { getWorkspaceVisibleSkillNames } from "../../utils/workspace-skills.js";
import { getSkillStarterPrompt, sortQuickSkills } from "./skill-prompts.js";

export const QUICK_SKILL_ALL_CATEGORY = "__all__";
export const QUICK_SKILL_PRIVATE_CATEGORY = "__private__";
export const QUICK_SKILL_UNCATEGORIZED = "__uncategorized__";

const PREFERRED_CATEGORY_ORDER = [
	"教学辅导",
	"研究检索",
	"内容创作",
	"文档处理",
	"数学与优化",
	"开发工具",
	"家庭教育",
] as const;

const PREFERRED_CATEGORY_RANK = new Map<string, number>(
	PREFERRED_CATEGORY_ORDER.map((category, index) => [category, index]),
);

export interface QuickSkillCatalogItem {
	/** Stable skill slug / key (used for `$skill` insertion and persistence). */
	name: string;
	/** Full localized display name. */
	label: string;
	/** Compact label for the welcome bar pills and 4-slot dock cards. */
	shortLabel: string;
	/** Friendly localized description (may be empty if unpolished). */
	description: string;
	/** Raw category key (or `QUICK_SKILL_PRIVATE_CATEGORY` / `QUICK_SKILL_UNCATEGORIZED`). */
	category: string;
	/** Localized category label for filter tabs and search matching. */
	categoryLabel: string;
	/** Whether this skill comes from global skills or `<workspace>/.skills/`. */
	source: "global" | "private";
	/** Optional preset icon id for private workspace skills. */
	privateIcon?: PrivateSkillIconId;
	/** Original SKILL.md description fallback for starter prompt generation. */
	rawDescription?: string;
	/** Original global category for `SkillBadge` fallback glyph resolution. */
	globalCategory?: string;
}

export interface QuickSkillCategoryTab {
	id: string;
	label: string;
}

export interface QuickSkillCatalogResult {
	hasLoaded: boolean;
	skills: QuickSkillCatalogItem[];
	skillByName: Map<string, QuickSkillCatalogItem>;
	recommendedNames: string[];
	categories: QuickSkillCategoryTab[];
	buildStarterPrompt: (item: QuickSkillCatalogItem) => string;
}

/**
 * Resolves all enabled skills visible in the active workspace — merging global
 * skills from `useSkillsStore` with private skills from `<workspace>/.skills/`
 * (including linked workspaces) — sorted in workspace-preferred recommendation order.
 */
export function useQuickSkillCatalog(workspace?: WorkspaceMeta): QuickSkillCatalogResult {
	const { t, i18n } = useTranslation();
	const [privateRefreshTick, setPrivateRefreshTick] = useState(0);
	const [privateSkillsByWorkspace, setPrivateSkillsByWorkspace] = useState<
		Record<string, WorkspacePrivateSkill[]>
	>({});
	const fetchSeqRef = useRef(0);

	const skillsState = useSkillsStore(
		useShallow((s) => ({
			skills: s.skills,
			library: s.library,
			displayCopies: s.displayCopies,
			hasLoaded: s.hasLoaded,
		})),
	);
	const allWorkspaces = useWorkspacesStore((s) => s.workspaces);

	useEffect(() => {
		if (!skillsState.hasLoaded) {
			void useSkillsStore.getState().load();
		}
	}, [skillsState.hasLoaded]);

	useEffect(() => subscribeWorkspacePrivateSkillsChanged(() => {
		setPrivateRefreshTick((tick) => tick + 1);
	}), []);

	// Determine which workspaces have private skills to load (active + linked).
	const privateTargetWorkspaceIds = useMemo(() => {
		if (!workspace || workspace.isTemp) return [] as string[];
		const ids: string[] = [];
		const seen = new Set<string>();
		const pushIfHasPrivate = (ws: WorkspaceMeta | undefined) => {
			if (!ws || ws.isTemp || ws.id.startsWith("channel-") || seen.has(ws.id)) return;
			if ((ws.privateSkillNames?.length ?? 0) === 0) return;
			seen.add(ws.id);
			ids.push(ws.id);
		};
		pushIfHasPrivate(workspace);
		if (workspace.linkedWorkspaceIds?.length) {
			const byId = new Map(allWorkspaces.map((item) => [item.id, item]));
			for (const linkedId of workspace.linkedWorkspaceIds) {
				pushIfHasPrivate(byId.get(linkedId));
			}
		}
		return ids;
	}, [allWorkspaces, workspace]);

	const privateTargetKey = privateTargetWorkspaceIds.join("\0");
	const activePrivateNamesKey = (workspace?.privateSkillNames ?? []).join("\0");

	useEffect(() => {
		const targetIds = privateTargetKey ? privateTargetKey.split("\0") : [];
		if (targetIds.length === 0) {
			setPrivateSkillsByWorkspace({});
			return;
		}
		const reqId = ++fetchSeqRef.current;
		let cancelled = false;
		void Promise.all(
			targetIds.map(async (wsId): Promise<[string, WorkspacePrivateSkill[]]> => {
				try {
					const items = await listWorkspacePrivateSkills(wsId);
					return [wsId, Array.isArray(items) ? items : []];
				} catch {
					// Graceful fallback if the workspace API is unavailable (e.g. showcase or minimal test mocks).
					const sourceWs = wsId === workspace?.id
						? workspace
						: allWorkspaces.find((item) => item.id === wsId);
					const fallback = (sourceWs?.privateSkillNames ?? []).map((key): WorkspacePrivateSkill => ({
						key,
						displayName: key,
						description: "",
						format: "dir",
						path: `.skills/${key}/SKILL.md`,
						updatedAt: "",
					}));
					return [wsId, fallback];
				}
			}),
		).then((entries) => {
			if (cancelled || reqId !== fetchSeqRef.current) return;
			setPrivateSkillsByWorkspace(Object.fromEntries(entries));
		});
		return () => {
			cancelled = true;
		};
	}, [activePrivateNamesKey, allWorkspaces, privateRefreshTick, privateTargetKey, workspace]);

	const visibleSkillNames = useMemo(
		() => getWorkspaceVisibleSkillNames(workspace, allWorkspaces),
		[allWorkspaces, workspace],
	);

	const libraryCategoryByName = useMemo(() => {
		const map = new Map<string, string>();
		for (const item of skillsState.library) {
			const cat = item.category?.trim();
			if (cat) map.set(item.name, cat);
		}
		return map;
	}, [skillsState.library]);

	const mergedSkills = useMemo<QuickSkillCatalogItem[]>(() => {
		const privateCatLabel = t("home.quickSkillsPrivateCategory", "工作区私有");
		const uncategorizedLabel = t("skills.uncategorized", "未分类");
		const byName = new Map<string, QuickSkillCatalogItem>();

		// 1. Add visible enabled global skills first.
		for (const skill of skillsState.skills) {
			if (!skill.enabled) continue;
			if (visibleSkillNames && !visibleSkillNames.has(skill.name)) continue;
			const copy = skillsState.displayCopies[skill.name];
			const label = getFriendlySkillName(skill.name, i18n.language, copy);
			const shortLabel = getShortSkillName(skill.name, i18n.language, copy);
			const description = getFriendlySkillDescription(skill.name, i18n.language, copy) || skill.description || "";
			const rawCategory = skill.category?.trim() || libraryCategoryByName.get(skill.name) || "";
			const category = rawCategory || QUICK_SKILL_UNCATEGORIZED;
			const categoryLabel = rawCategory
				? t(`categories.${rawCategory}`, rawCategory)
				: uncategorizedLabel;
			byName.set(skill.name, {
				name: skill.name,
				label,
				shortLabel,
				description,
				category,
				categoryLabel,
				source: "global",
				rawDescription: skill.description,
				globalCategory: rawCategory || undefined,
			});
		}

		// 2. Overlay workspace private skills (active workspace first, then linked).
		for (const wsId of privateTargetWorkspaceIds) {
			const loaded = privateSkillsByWorkspace[wsId];
			const sourceWs = wsId === workspace?.id
				? workspace
				: allWorkspaces.find((item) => item.id === wsId);
			const entries: WorkspacePrivateSkill[] = loaded ?? (sourceWs?.privateSkillNames ?? []).map((key) => ({
				key,
				displayName: key,
				description: "",
				format: "dir",
				path: `.skills/${key}/SKILL.md`,
				updatedAt: "",
			}));

			for (const priv of entries) {
				if (visibleSkillNames && !visibleSkillNames.has(priv.key)) continue;
				const trimmedDisplay = priv.displayName?.trim();
				const copy = skillsState.displayCopies[priv.key];
				const label = trimmedDisplay && trimmedDisplay !== priv.key
					? trimmedDisplay
					: getFriendlySkillName(priv.key, i18n.language, copy);
				const shortLabel = trimmedDisplay && trimmedDisplay !== priv.key
					? trimmedDisplay
					: getShortSkillName(priv.key, i18n.language, copy);
				const description = priv.description?.trim()
					|| getFriendlySkillDescription(priv.key, i18n.language, copy)
					|| "";
				byName.set(priv.key, {
					name: priv.key,
					label,
					shortLabel,
					description,
					category: QUICK_SKILL_PRIVATE_CATEGORY,
					categoryLabel: privateCatLabel,
					source: "private",
					privateIcon: priv.icon,
					rawDescription: priv.description,
				});
			}
		}

		const preferred = [
			...(workspace?.privateSkillNames ?? []),
			...(workspace?.skillNames ?? []),
		];
		return sortQuickSkills(Array.from(byName.values()), preferred);
	}, [
		allWorkspaces,
		i18n.language,
		libraryCategoryByName,
		privateSkillsByWorkspace,
		privateTargetWorkspaceIds,
		skillsState.displayCopies,
		skillsState.skills,
		t,
		visibleSkillNames,
		workspace,
	]);

	const skillByName = useMemo(
		() => new Map(mergedSkills.map((item) => [item.name, item])),
		[mergedSkills],
	);

	const recommendedNames = useMemo(
		() => mergedSkills.slice(0, 4).map((item) => item.name),
		[mergedSkills],
	);

	const categories = useMemo<QuickSkillCategoryTab[]>(() => {
		const present = new Map<string, string>();
		for (const item of mergedSkills) {
			if (!present.has(item.category)) {
				present.set(item.category, item.categoryLabel);
			}
		}
		const ordered = Array.from(present.entries()).sort(([a], [b]) => {
			if (a === QUICK_SKILL_PRIVATE_CATEGORY) return -1;
			if (b === QUICK_SKILL_PRIVATE_CATEGORY) return 1;
			if (a === QUICK_SKILL_UNCATEGORIZED) return 1;
			if (b === QUICK_SKILL_UNCATEGORIZED) return -1;
			const rankA = PREFERRED_CATEGORY_RANK.get(a) ?? Number.MAX_SAFE_INTEGER;
			const rankB = PREFERRED_CATEGORY_RANK.get(b) ?? Number.MAX_SAFE_INTEGER;
			if (rankA !== rankB) return rankA - rankB;
			return a.localeCompare(b, i18n.language);
		});
		return [
			{ id: QUICK_SKILL_ALL_CATEGORY, label: t("home.filterAll", "全部") },
			...ordered.map(([id, label]) => ({ id, label })),
		];
	}, [i18n.language, mergedSkills, t]);

	const buildStarterPrompt = useMemo(
		() => (item: QuickSkillCatalogItem): string => {
			if (item.source === "private") {
				const curatedOrDefault = getSkillStarterPrompt(
					item.name,
					i18n.language,
					{
						...skillsState.displayCopies,
						[item.name]: {
							displayName: { zh: item.label, en: item.label },
							description: { zh: item.description, en: item.description },
						},
					},
					item.rawDescription,
				);
				return curatedOrDefault;
			}
			return getSkillStarterPrompt(
				item.name,
				i18n.language,
				skillsState.displayCopies,
				item.rawDescription,
			);
		},
		[i18n.language, skillsState.displayCopies],
	);

	return {
		hasLoaded: skillsState.hasLoaded,
		skills: mergedSkills,
		skillByName,
		recommendedNames,
		categories,
		buildStarterPrompt,
	};
}
