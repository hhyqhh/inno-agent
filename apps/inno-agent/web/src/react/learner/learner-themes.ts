import {
	Activity,
	Atom,
	AudioLines,
	Binary,
	BookOpen,
	Bot,
	Boxes,
	Braces,
	Brackets,
	Brain,
	BrainCircuit,
	BriefcaseBusiness,
	Calculator,
	ChartColumn,
	ChartNoAxesCombined,
	CircleAlert,
	CodeXml,
	Cog,
	Compass,
	Database,
	Dna,
	Earth,
	Feather,
	FlaskConical,
	Gavel,
	Globe,
	Headphones,
	HeartPulse,
	Landmark,
	Languages,
	Layers,
	ListChecks,
	ListFilter,
	ListOrdered,
	LockKeyhole,
	MessagesSquare,
	Mic,
	Music2,
	Network,
	Orbit,
	Palette,
	PenTool,
	Repeat2,
	Scale,
	Shapes,
	Sigma,
	SquareFunction,
	Stethoscope,
	Table2,
	Target,
	TrendingUp,
	Workflow,
	type LucideIcon,
} from "lucide-react";

export interface LearnerTheme {
	id: string;
	nameZh: string;
	nameEn: string;
	areaZh: string;
	areaEn: string;
	hue: number;
	bannerSrc: string;
	/** Word-boundary safe Latin tokens (case-insensitive) */
	latinTerms: readonly string[];
	/** Substring safe CJK tokens */
	cjkTerms: readonly string[];
}

export const LEARNER_THEMES: readonly LearnerTheme[] = [
	{
		id: "general",
		nameZh: "通用学习",
		nameEn: "General Learning",
		areaZh: "学习方法",
		areaEn: "Study Skills",
		hue: 260,
		bannerSrc: "/learner-themes/general.svg",
		latinTerms: ["general", "study", "review", "exam", "habit"],
		cjkTerms: ["通用", "复习", "备考", "学习习惯", "方法"],
	},
	{
		id: "code",
		nameZh: "编程开发",
		nameEn: "Programming",
		areaZh: "信息技术",
		areaEn: "Computing",
		hue: 218,
		bannerSrc: "/learner-themes/code.svg",
		latinTerms: ["programming", "coding", "python", "javascript", "typescript", "rust", "golang", "go", "java", "cpp", "c++", "frontend", "backend", "syntax", "react", "node"],
		cjkTerms: ["编程", "程序设计", "开发", "前端", "后端", "代码", "语法"],
	},
	{
		id: "language",
		nameZh: "语言学习",
		nameEn: "Languages",
		areaZh: "语言人文",
		areaEn: "Languages & Humanities",
		hue: 166,
		bannerSrc: "/learner-themes/language.svg",
		latinTerms: ["english", "vocabulary", "grammar", "reading", "writing", "listening", "speaking", "ielts", "toefl", "cet4", "cet6", "spanish", "french", "japanese", "german", "language"],
		cjkTerms: ["语言", "外语", "英语", "日语", "法语", "德语", "西班牙语", "韩语", "俄语", "汉语", "口语", "听力", "词汇", "单词", "翻译"],
	},
	{
		id: "math",
		nameZh: "数学与逻辑",
		nameEn: "Math & Logic",
		areaZh: "数理科学",
		areaEn: "STEM",
		hue: 249,
		bannerSrc: "/learner-themes/math.svg",
		latinTerms: ["math", "mathematics", "algebra", "linear_algebra", "calculus", "geometry", "trigonometry", "probability", "logic"],
		cjkTerms: ["数学", "代数", "微积分", "几何", "概率", "逻辑", "方程", "函数", "向量"],
	},
	{
		id: "physics",
		nameZh: "物理与天文",
		nameEn: "Physics & Astronomy",
		areaZh: "数理科学",
		areaEn: "STEM",
		hue: 211,
		bannerSrc: "/learner-themes/physics.svg",
		latinTerms: ["physics", "astronomy", "mechanics", "optics", "quantum", "thermodynamics", "electromagnetism"],
		cjkTerms: ["物理", "天文", "力学", "光学", "电磁", "热学", "电路", "量子"],
	},
	{
		id: "chem",
		nameZh: "化学与实验",
		nameEn: "Chemistry",
		areaZh: "数理科学",
		areaEn: "STEM",
		hue: 281,
		bannerSrc: "/learner-themes/chem.svg",
		latinTerms: ["chemistry", "chem", "organic", "inorganic", "molecule", "reaction"],
		cjkTerms: ["化学", "实验", "化合物", "分子", "溶液", "反应"],
	},
	{
		id: "biology",
		nameZh: "生命与环境",
		nameEn: "Biology & Ecology",
		areaZh: "数理科学",
		areaEn: "STEM",
		hue: 148,
		bannerSrc: "/learner-themes/biology.svg",
		latinTerms: ["biology", "ecology", "genetics", "dna", "cell", "botany", "environment"],
		cjkTerms: ["生物", "生命", "生态", "环保", "遗传", "细胞", "植物", "动物", "农业"],
	},
	{
		id: "earth",
		nameZh: "地理与地球",
		nameEn: "Geography & Earth",
		areaZh: "数理科学",
		areaEn: "STEM",
		hue: 191,
		bannerSrc: "/learner-themes/earth.svg",
		latinTerms: ["geography", "geology", "climate", "earth", "meteorology", "ocean"],
		cjkTerms: ["地理", "气象", "地质", "地球", "地图", "气候", "海洋"],
	},
	{
		id: "history",
		nameZh: "历史与人文",
		nameEn: "History & Humanities",
		areaZh: "语言人文",
		areaEn: "Languages & Humanities",
		hue: 32,
		bannerSrc: "/learner-themes/history.svg",
		latinTerms: ["history", "humanities", "philosophy", "sociology", "archaeology", "culture"],
		cjkTerms: ["历史", "人文", "哲学", "社会学", "考古", "文明", "文化"],
	},
	{
		id: "literature",
		nameZh: "语文与写作",
		nameEn: "Literature & Writing",
		areaZh: "语言人文",
		areaEn: "Languages & Humanities",
		hue: 345,
		bannerSrc: "/learner-themes/literature.svg",
		latinTerms: ["literature", "poetry", "essay", "rhetoric", "chinese"],
		cjkTerms: ["语文", "文学", "写作", "作文", "古诗", "诗词", "散文", "精读"],
	},
	{
		id: "art",
		nameZh: "美术与设计",
		nameEn: "Art & Design",
		areaZh: "艺术运动",
		areaEn: "Arts & Sports",
		hue: 354,
		bannerSrc: "/learner-themes/art.svg",
		latinTerms: ["art", "design", "ui", "ux", "painting", "drawing", "photography", "illustration"],
		cjkTerms: ["美术", "绘画", "设计", "素描", "色彩", "摄影", "构图", "版式"],
	},
	{
		id: "music",
		nameZh: "音乐与表演",
		nameEn: "Music & Performing",
		areaZh: "艺术运动",
		areaEn: "Arts & Sports",
		hue: 268,
		bannerSrc: "/learner-themes/music.svg",
		latinTerms: ["music", "dance", "piano", "guitar", "drama", "vocal", "harmony"],
		cjkTerms: ["音乐", "乐理", "声乐", "钢琴", "吉他", "编曲", "戏剧", "表演", "舞蹈"],
	},
	{
		id: "sport",
		nameZh: "体育与健康",
		nameEn: "Sports & Fitness",
		areaZh: "艺术运动",
		areaEn: "Arts & Sports",
		hue: 20,
		bannerSrc: "/learner-themes/sport.svg",
		latinTerms: ["sport", "sports", "fitness", "health", "running", "workout", "training"],
		cjkTerms: ["体育", "运动", "健身", "体能", "跑步", "球类"],
	},
	{
		id: "ai",
		nameZh: "人工智能",
		nameEn: "Artificial Intelligence",
		areaZh: "信息技术",
		areaEn: "Computing",
		hue: 255,
		bannerSrc: "/learner-themes/ai.svg",
		latinTerms: ["ai", "deep_learning", "machine_learning", "llm", "ml", "dl", "nlp", "transformer", "neural"],
		cjkTerms: ["人工智能", "大模型", "深度学习", "机器学习", "神经网络", "智能体", "提示词"],
	},
	{
		id: "data",
		nameZh: "数据与统计",
		nameEn: "Data & Statistics",
		areaZh: "信息技术",
		areaEn: "Computing",
		hue: 174,
		bannerSrc: "/learner-themes/data.svg",
		latinTerms: ["statistics", "data_science", "analytics", "pandas", "sql", "csv", "visualization"],
		cjkTerms: ["数据", "统计", "可视化", "回归", "分布", "相关系数", "表格"],
	},
	{
		id: "systems",
		nameZh: "计算机系统",
		nameEn: "Computer Systems",
		areaZh: "信息技术",
		areaEn: "Computing",
		hue: 222,
		bannerSrc: "/learner-themes/systems.svg",
		latinTerms: ["algorithms", "data_structures", "system_design", "database", "databases", "network", "networking", "os", "operating_system", "distributed", "security", "raft"],
		cjkTerms: ["数据结构", "算法", "系统设计", "数据库", "计算机网络", "操作系统", "分布式", "网络安全"],
	},
	{
		id: "engineering",
		nameZh: "工程与制造",
		nameEn: "Engineering",
		areaZh: "专业实践",
		areaEn: "Applied Professions",
		hue: 203,
		bannerSrc: "/learner-themes/engineering.svg",
		latinTerms: ["engineering", "mechanical", "electronics", "architecture", "automation", "cad", "robotics"],
		cjkTerms: ["工程", "机械", "建筑", "电子", "自动化", "制造", "制图", "建模"],
	},
	{
		id: "business",
		nameZh: "商业与经济",
		nameEn: "Business & Economics",
		areaZh: "专业实践",
		areaEn: "Applied Professions",
		hue: 42,
		bannerSrc: "/learner-themes/business.svg",
		latinTerms: ["economics", "business", "management", "finance", "accounting", "marketing", "product"],
		cjkTerms: ["经济", "商业", "金融", "会计", "管理", "创业", "营销", "运营", "项目"],
	},
	{
		id: "medical",
		nameZh: "医学与护理",
		nameEn: "Medicine & Care",
		areaZh: "专业实践",
		areaEn: "Applied Professions",
		hue: 350,
		bannerSrc: "/learner-themes/medical.svg",
		latinTerms: ["medicine", "medical", "nursing", "clinical", "anatomy", "psychology", "pharmacology"],
		cjkTerms: ["医学", "医疗", "护理", "临床", "药理", "生理", "心理", "急救"],
	},
	{
		id: "law",
		nameZh: "法律与社会",
		nameEn: "Law & Society",
		areaZh: "专业实践",
		areaEn: "Applied Professions",
		hue: 235,
		bannerSrc: "/learner-themes/law.svg",
		latinTerms: ["law", "legal", "politics", "policy", "contract", "constitution", "civic"],
		cjkTerms: ["法律", "法学", "政治", "法条", "合同", "判例", "公共管理", "公民"],
	},
];

const THEME_BY_ID = new Map(LEARNER_THEMES.map((theme) => [theme.id, theme]));

export function getLearnerTheme(themeId?: string | null): LearnerTheme {
	if (themeId && THEME_BY_ID.has(themeId)) {
		return THEME_BY_ID.get(themeId)!;
	}
	return LEARNER_THEMES[0];
}

export function getLearnerThemeName(theme: LearnerTheme, language = "zh"): string {
	return language.toLowerCase().startsWith("zh") ? theme.nameZh : theme.nameEn;
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesLatinToken(haystack: string, token: string): boolean {
	// Token boundaries handle dots, underscores, hyphens, spaces, and CJK neighbors safely
	// so `go` never matches `trigonometry` and `ai` never matches `painting`.
	const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}(?:$|[^a-z0-9])`, "i");
	return pattern.test(haystack);
}

/**
 * Resolve the best matching visual theme ID from a direction name, domain key,
 * or concept title without false substring hits on short Latin words.
 */
export function matchThemeId(text: string): string {
	const raw = text.trim();
	if (!raw) return "general";
	const lower = raw.toLowerCase();

	// 1. Exact ID or localized theme name match
	for (const theme of LEARNER_THEMES) {
		if (
			lower === theme.id
			|| lower === theme.nameZh.toLowerCase()
			|| lower === theme.nameEn.toLowerCase()
		) {
			return theme.id;
		}
	}

	// 2. Specific subject match (skip `general` until fallback)
	for (const theme of LEARNER_THEMES) {
		if (theme.id === "general") continue;
		if (theme.cjkTerms.some((term) => raw.includes(term))) {
			return theme.id;
		}
		if (theme.latinTerms.some((term) => matchesLatinToken(lower, term))) {
			return theme.id;
		}
	}

	// 3. Common CJK language suffix heuristic (e.g. "葡萄牙语", "意大利语", "粤语")
	if (/[\u4e00-\u9fff]{1,4}语$/.test(raw) && !raw.includes("术语") && !raw.includes("成语")) {
		return "language";
	}

	return "general";
}

const CONCEPT_ICON_RULES: ReadonlyArray<{ pattern: RegExp; icon: LucideIcon }> = [
	{ pattern: /切片|列表|数组|slice|list|array|bracket/i, icon: Brackets },
	{ pattern: /字典|映射|对象|dict|map|json|brace/i, icon: Braces },
	{ pattern: /函数|方法|回调|func|lambda|closure/i, icon: SquareFunction },
	{ pattern: /循环|迭代|递归|loop|iter|repeat/i, icon: Repeat2 },
	{ pattern: /异常|错误|调试|error|exception|bug/i, icon: CircleAlert },
	{ pattern: /表格|csv|excel|table|dataframe/i, icon: Table2 },
	{ pattern: /聚合|可视化|图表|相关|chart|plot|agg|group/i, icon: ChartNoAxesCombined },
	{ pattern: /分布|直方|bar|column|hist/i, icon: ChartColumn },
	{ pattern: /筛选|过滤|索引|filter|index|query/i, icon: ListFilter },
	{ pattern: /排序|序列|sort|order/i, icon: ListOrdered },
	{ pattern: /推导|清单|测验|check|comprehension/i, icon: ListChecks },
	{ pattern: /变量|布尔|类型|二进制|binary|bool|type/i, icon: Binary },
	{ pattern: /条件|流程|状态机|workflow|branch|state/i, icon: Workflow },
	{ pattern: /字符|语法|代码|html|xml|string|syntax/i, icon: CodeXml },
	{ pattern: /元组|层级|图层|layer|tuple/i, icon: Layers },
	{ pattern: /矩阵|张量|容器|box|tensor|matrix/i, icon: Boxes },
	{ pattern: /统计|均值|中位数|求和|微积分|sigma|sum|mean|calc/i, icon: Sigma },
	{ pattern: /几何|集合|概率|形状|shape|set|geometry|prob/i, icon: Shapes },
	{ pattern: /算术|方程|计算|algebra|equation/i, icon: Calculator },
	{ pattern: /听力|连读|弱读|listen|audio/i, icon: Headphones },
	{ pattern: /口语|复述|发音|speak|pronounc/i, icon: Mic },
	{ pattern: /重音|节奏|韵律|stress|rhythm|intonation/i, icon: AudioLines },
	{ pattern: /对话|问候|交流|辩论|dialog|chat|conversa/i, icon: MessagesSquare },
	{ pattern: /单词|词汇|翻译|vocab|word|cet|ielts|toefl/i, icon: Languages },
	{ pattern: /诗词|文学|修辞|poem|poetry|literature/i, icon: Feather },
	{ pattern: /作文|写作|writing|essay/i, icon: PenTool },
	{ pattern: /原子|力学|物理|量子|atom|physics|force/i, icon: Atom },
	{ pattern: /天文|天体|轨道|astronomy|orbit/i, icon: Orbit },
	{ pattern: /化学|反应|实验|溶液|chem|flask|reaction/i, icon: FlaskConical },
	{ pattern: /遗传|生物|细胞|dna|bio|gene/i, icon: Dna },
	{ pattern: /地球|地理|气候|earth|geo/i, icon: Earth },
	{ pattern: /方向|经纬|地图|compass|map/i, icon: Compass },
	{ pattern: /历史|文明|史料|history|civilization/i, icon: Landmark },
	{ pattern: /色彩|美术|绘画|设计|art|color|design/i, icon: Palette },
	{ pattern: /音乐|音符|乐理|music|chord|melody/i, icon: Music2 },
	{ pattern: /运动|体能|心率|sport|fitness|heart/i, icon: HeartPulse },
	{ pattern: /大模型|模型|神经|ai|llm|neural|model/i, icon: BrainCircuit },
	{ pattern: /智能体|agent|bot/i, icon: Bot },
	{ pattern: /数据库|sql|database/i, icon: Database },
	{ pattern: /网络|数据结构|图论|network|graph|tree/i, icon: Network },
	{ pattern: /安全|加密|权限|security|auth|crypto/i, icon: LockKeyhole },
	{ pattern: /工程|机械|自动|engineer|mech|auto/i, icon: Cog },
	{ pattern: /经济|金融|供需|econ|finance|trend/i, icon: TrendingUp },
	{ pattern: /商业|管理|运营|business|manage/i, icon: BriefcaseBusiness },
	{ pattern: /医学|临床|护理|med|clinic/i, icon: Stethoscope },
	{ pattern: /生理|健康|physio|health/i, icon: Activity },
	{ pattern: /判例|司法|gavel|case/i, icon: Gavel },
	{ pattern: /法律|法理|权利|law|legal|scale/i, icon: Scale },
	{ pattern: /记忆|思维|认知|memory|brain/i, icon: Brain },
	{ pattern: /目标|计划|target|goal/i, icon: Target },
];

const THEME_FALLBACK_ICONS: Record<string, LucideIcon> = {
	general: BookOpen,
	code: CodeXml,
	language: Globe,
	math: Sigma,
	physics: Atom,
	chem: FlaskConical,
	biology: Dna,
	earth: Earth,
	history: Landmark,
	literature: Feather,
	art: Palette,
	music: Music2,
	sport: HeartPulse,
	ai: BrainCircuit,
	data: ChartNoAxesCombined,
	systems: Network,
	engineering: Cog,
	business: TrendingUp,
	medical: Stethoscope,
	law: Scale,
};

export function resolveConceptVisual(concept: { concept_name: string; domain?: string; concept_id?: string }): {
	theme: LearnerTheme;
	Icon: LucideIcon;
} {
	const search = `${concept.concept_name} ${concept.domain ?? ""} ${concept.concept_id ?? ""}`;
	const themeId = matchThemeId(`${concept.domain ?? ""} ${concept.concept_name}`);
	const theme = getLearnerTheme(themeId);
	for (const rule of CONCEPT_ICON_RULES) {
		if (rule.pattern.test(search)) {
			return { theme, Icon: rule.icon };
		}
	}
	return { theme, Icon: THEME_FALLBACK_ICONS[theme.id] ?? BookOpen };
}

/**
 * Pick a theme randomly from the learner's active direction themes, preferring
 * subject-specific art over `"general"` and avoiding repeating `previousThemeId`
 * whenever at least two distinct subject themes are available.
 */
export function pickRandomHeroTheme(
	pool: readonly string[],
	previousThemeId?: string | null,
	random: () => number = Math.random,
): string {
	const unique = Array.from(new Set(pool.filter(Boolean)));
	if (unique.length === 0) return "general";
	const specific = unique.filter((id) => id !== "general");
	const base = specific.length > 0 ? specific : unique;
	if (base.length === 1) return base[0];
	const candidates = previousThemeId ? base.filter((id) => id !== previousThemeId) : base;
	const effective = candidates.length > 0 ? candidates : base;
	const clamped = Math.min(0.999999, Math.max(0, random()));
	const idx = Math.floor(clamped * effective.length);
	return effective[idx] ?? base[0];
}
