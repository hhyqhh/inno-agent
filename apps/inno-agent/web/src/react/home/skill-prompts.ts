import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import type { SkillDisplayCopies } from "../../types/skills.js";

/**
 * Curated starter prompt templates for built-in skills so clicking any quick
 * skill pill inserts both its `$skill` smart bubble and an actionable prompt.
 */
const ZH_CN_SKILL_PROMPTS: Record<string, string> = {
	"k12-lesson-planning": "帮我设计一节五年级数学课，主题是分数的意义。请包括教学目标、课堂导入、探究活动和课后练习。",
	"lesson-plan": "帮我设计一节 45 分钟的结构化教案，包含教学重难点、师生互动环节和随堂检测。",
	"backwards-design-unit-planner": "按逆向教学设计框架规划一个完整的学习单元，从预期学习结果倒推评估任务与学习活动。",
	"explicit-instruction-sequence-builder": "按「教师示范—引导练习—独立练习」的节奏，设计一份可直接上课的显性教学流程。",
	"k12-lesson-differentiation": "帮我把一份现有教学任务改写为面向基础、进阶和拓展三层学生的分层学习材料。",
	"differentiation-adapter": "在不降低核心学习目标的前提下，为不同水平和学习风格的学生设计差异化任务支架。",
	"scope-and-sequence-designer": "梳理这门课程的学期教学进度表，标出核心概念的先修关系与螺旋进阶安排。",
	"formative-assessment-technique-selector": "针对本节课的关键概念，设计 3 个能快速暴露学生迷思概念的随堂形成性检测题。",
	"pptx": "根据当前主题整理成一份结构清晰的演示文稿大纲与 10 页幻灯片内容，并附上每页排版与配图建议。",
	"frontend-slides": "帮我把这份内容制作成带流畅动画与交互演示的单文件网页幻灯片。",
	"baoyu-slide-deck": "提炼内容核心结构，设计一组视觉统一、适合课堂或汇报分享的幻灯片配图方案。",
	"storm-research": "围绕「AI 辅助教学与个性化学习」做一次多视角联网深度调研，按研究问题、主要结论与可靠来源整理报告。",
	"paper-lookup": "帮我检索近五年关于该研究主题的代表性论文与综述，整理核心发现与原文出处。",
	"tavily-search": "联网检索该主题的最新进展、权威资料与关键数据，并标注信息来源。",
	"scholar-distill": "整理这位学者的核心研究脉络、代表作方法论与主要学术贡献，用于文献综述参考。",
	"citation-management": "查找并核对这批文献的完整著录信息，生成规范的 BibTeX 引用条目。",
	"xlsx": "分析这份表格数据的整体趋势、分组差异与异常值，并给出适合展示的图表建议与透视总结。",
	"education-descriptive-statistics": "对这组教育数据进行清洗与描述统计分析，输出均值、标准差、分布特征和规范的结果表述。",
	"education-inferential-statistics": "根据我的研究问题与数据类型选择合适的统计检验方法，并解读效应量与前提假设检验。",
	"education-advanced-quantitative-modeling": "针对多层嵌套或追踪数据设计合适的定量统计模型（如 HLM / SEM），并说明变量设定与检验步骤。",
	"education-quantitative-data-cleaning": "帮我检查这份问卷或实验数据中的缺失值、异常响应与编码问题，给出可复现的清洗步骤。",
	"education-quantitative-study-design": "设计一项定量教育研究方案，明确自变量、因变量、抽样策略与统计检验计划。",
	"education-learning-analytics-design": "把这批平台学习行为日志转化为可解释的学习分析指标，并设计相应的教学干预策略。",
	"education-learning-analytics-modeling": "围绕学业预警或知识追踪目标，设计特征工程方案与评估指标。",
	"education-qualitative-coding-analysis": "对这些访谈文本进行逐段开放式与主轴编码，提炼核心主题并保留原文佐证。",
	"education-qualitative-study-design": "设计一份完整的质性研究方案，包括研究问题、抽样逻辑、访谈提纲与效度保障。",
	"education-ai-assisted-qualitative-analysis": "协助梳理这份质性访谈资料并生成初步编码框架，同时标出需要人工复核的模糊段落。",
	"education-coder-reliability": "核查两位编码员的编码一致性，计算信度指标并指出分歧最大的编码类别。",
	"education-mixed-methods-design": "设计一个定量与定性互补的混合研究方案，说清两阶段数据的整合方式。",
	"education-action-research-design": "围绕我在教学中遇到的真实痛点，设计一轮「计划—行动—观察—反思」行动研究方案。",
	"education-design-based-research": "规划一轮教育设计研究（DBR），明确设计原则、迭代评估方式与理论产出。",
	"education-systematic-review-preparation": "制定规范的系统性文献综述方案，涵盖检索式、纳排标准、文献筛选与质量评估表。",
	"education-meta-analysis-preparation": "梳理这批实证研究的样本量与统计量，提取可合并的效应量并规划异质性检验。",
	"education-literature-map": "分析这一领域的核心文献，梳理研究热点演进路线与主要研究派别。",
	"education-evidence-check": "逐条核查这段论文论述的文献证据是否充分、是否存在过时或逻辑跳跃。",
	"education-theory-framework-matching": "根据我的研究问题推荐 2–3 个契合的教育学/心理学理论框架，并说明分析切入点。",
	"education-research-question-generation": "结合现有研究空白，帮我打磨 3 个聚焦且可操作的研究问题与对应假设。",
	"education-topic-decomposition": "把这个宽泛的教育研究方向拆解为几个具体、有研究价值的论文子选题。",
	"education-paper-type-router": "根据我手头现有的材料与数据，判断最适合投稿的论文类型与写作结构。",
	"education-policy-comparative-analysis": "对比分析不同地区或阶段的教育政策文本，提炼关键制度变化与执行差异。",
	"education-program-evaluation": "为这个教学改革或课程项目设计评估方案，明确核心指标与数据采集路径。",
	"education-psychometric-scale-development": "设计一份教育测量量表的维度结构、题项池编写原则与信效度检验步骤。",
	"education-survey-instrument-design": "帮我设计一份面向学生的调查问卷，包含维度划分、题项设计及预测试建议。",
	"education-sampling-data-management": "规划此次教育调研的抽样方法、样本量估算与匿名化数据管理规范。",
	"education-validity-reliability-analysis": "对这套测验或量表数据进行信度（Cronbach α）与结构效度检验，整理标准报告。",
	"education-variable-identification": "从我的研究设想中梳理核心自变量、因变量、中介/调节变量与操作性定义。",
	"docx": "帮我起草并排版一份结构规范的 Word 文档，包含清晰标题层级、要点列表与总结。",
	"doc-coauthoring": "通过分步提问与结构化共创，和我一起打磨这份正式提案/方案文档。",
	"comment-on-docx": "审阅这份 Word 文档的结构、逻辑与表达，在不改动正文的前提下附上精准批注建议。",
	"pdf": "提取并整理这份 PDF 文档的核心章节、关键图表数据与待核对事项。",
	"markitdown": "把这份文档/网页内容整理为结构清晰的 Markdown 笔记，保留标题层级与关键表格。",
	"Exam2Knowledge": "分析这些练习或试卷题目，归纳高频考点、典型解题套路与易错陷阱。",
	"class-exam-review": "分析全班测验成绩与错题分布，生成一份面向课堂讲评的学情分析与巩固练习。",
	"homework-grader": "对照评分量规批改这批作业，给出分项得分、具体修改建议与整体薄弱点总结。",
	"ketang-choubei-moxie": "根据这份课文/单词/知识点清单，制作一个离线可用的课堂抽背与默写互动页面。",
	"edu-analytic-geometry": "把这道解析几何题制作成带动态坐标图形与分步推导的交互式教学网页。",
	"edu-solid-geometry": "把这道立体几何题做成可旋转观察三维空间关系的分步讲解网页。",
	"math-tutor": "我想彻底弄懂这个数学概念/题目，请通过启发式提问一步步引导我推导，先不要直接给答案。",
	"socratic-tutor": "我想通过苏格拉底式提问练习这段代码或算法思路，请循序渐进地给我提示。",
	"tutor": "围绕今天我想学的新主题，先用直观类比解释核心原理，再出 2 道小问题检验我的理解。",
	"learning-opportunities": "结合我刚写完的这段代码，设计 2 个简短的思考练习帮我真正吃透实现细节。",
	"baoyu-infographic": "把这份长文或数据报告的核心脉络，整理成一张重点突出、结构清楚的信息图设计稿。",
	"baoyu-comic": "把这个知识点或教学案例改编成 4–6 格趣味科普漫画分镜剧本。",
	"baoyu-url-to-markdown": "把这篇网页文章的核心内容抓取并整理为干净易读的 Markdown 笔记。",
	"baoyu-youtube-transcript": "整理这个教学视频的完整要点脉络、双语关键术语与时间戳摘要。",
	"canvas-design": "围绕这个主题设计一张主题鲜明、排版克制的宣传/课程海报方案。",
	"smart-illustrator": "为这篇文章/课件的关键段落构思并生成风格统一的配图提示与插画方案。",
	"ian-xiaohei-illustrations": "为这段中文文章配几幅简洁有趣的手绘风小黑插图描述。",
	"theme-factory": "为当前课件或网页设计一套主次分明、对比度合规的色彩与字体主题方案。",
	"algorithmic-art": "用代码创作一个可参数调节的生成艺术作品，展示数学规律与视觉美感。",
	"web-artifacts-builder": "制作一个可交互的网页小工具或数据可视化演示页面。",
	"frontend-design": "设计并实现一个简洁现代的前端界面原型，兼顾桌面端与窄屏适配。",
	"webapp-testing": "编写自动化端到端测试脚本，检查该网页关键交互流程、控制台报错与页面截图。",
	"paper-to-dialogue-video": "把这篇学术论文改编成通俗生动的双人中文播客对话脚本与分镜配图说明。",
	"paper-to-xhs": "把这篇论文的核心结论提炼成有事实依据、适合小红书传播的图文笔记。",
	"prompt-engineer": "帮我优化这段提示词，明确角色、输入边界、输出格式和防幻觉约束，并给出对比测试用例。",
	"skill-creator": "帮我设计并创建一个新的可复用技能（SKILL.md），定义触发场景、输入输出与评测用例。",
	"understand": "分析当前工作区代码库结构，梳理核心模块边界、关键数据流与入口文件。",
	"mcp-builder": "帮我设计和实现一个规范的 MCP Server 工具集，明确工具 Schema 与错误处理。",
	"claude-api": "帮我编写或排查基于模型 API 的流式调用与结构化输出代码。",
	"email-sender": "起草一封得体清晰的通知邮件正文与主题，确认收件信息后再执行发送。",
};

const EN_SKILL_PROMPTS: Record<string, string> = {
	"k12-lesson-planning": "Design a 45-minute grade-5 math lesson on fractions, including objectives, warm-up, hands-on inquiry, and exit practice.",
	"lesson-plan": "Create a structured 45-minute lesson plan with key concepts, guided activities, and formative checks.",
	"pptx": "Turn this topic into a clear 10-slide presentation outline with slide titles, key takeaways, and visual suggestions.",
	"frontend-slides": "Build an animated, single-file interactive web presentation from this content.",
	"storm-research": "Run a multi-perspective research synthesis on this topic, organized by research questions, key findings, and cited sources.",
	"paper-lookup": "Search academic databases for key papers and recent reviews on this topic with structured summaries.",
	"tavily-search": "Search the live web for the latest developments, benchmarks, and authoritative sources on this topic.",
	"xlsx": "Analyze this spreadsheet for trends, group comparisons, and outliers, and recommend clear charts.",
	"education-descriptive-statistics": "Clean and summarize this dataset with descriptive statistics, distribution insights, and publication-ready text.",
	"docx": "Draft and structure a clean Word document with clear headings, key takeaways, and action items.",
	"math-tutor": "Guide me through understanding this math problem step by step with questions instead of giving away the final answer.",
	"socratic-tutor": "Coach me through this coding problem using Socratic questions and progressive hints.",
	"tutor": "Explain the core intuition behind this topic first, then test my understanding with two quick questions.",
	"understand": "Map the architecture, key entry points, and core module boundaries of this codebase.",
	"prompt-engineer": "Refine this prompt with clear constraints, output schema, and edge-case test inputs.",
	"markitdown": "Convert and organize this source material into clean, structured Markdown notes.",
};

/** Featured priority order when picking the 4 quick-action pills on the welcome bar. */
const FEATURED_SKILL_PRIORITY = [
	"k12-lesson-planning",
	"lesson-plan",
	"pptx",
	"frontend-slides",
	"storm-research",
	"paper-lookup",
	"xlsx",
	"education-descriptive-statistics",
	"Exam2Knowledge",
	"math-tutor",
	"socratic-tutor",
	"docx",
	"understand",
	"prompt-engineer",
];

export function getSkillStarterPrompt(name: string, language: string, displayCopies?: SkillDisplayCopies, rawDescription?: string): string {
	const isZh = language.toLowerCase().startsWith("zh");
	const curated = isZh ? ZH_CN_SKILL_PROMPTS[name] : EN_SKILL_PROMPTS[name];
	if (curated) return curated;
	const friendlyName = getFriendlySkillName(name, language, displayCopies?.[name]);
	const desc = getFriendlySkillDescription(name, language, displayCopies?.[name]) || rawDescription?.trim() || "";
	if (isZh) {
		return desc
			? `请使用「${friendlyName}」帮我完成以下任务（${desc.replace(/[。.]$/, "")}）：`
			: `请使用「${friendlyName}」协助我完成以下任务：`;
	}
	return desc
		? `Help me with ${friendlyName} (${desc.replace(/\.$/, "")}): `
		: `Help me complete a task using ${friendlyName}: `;
}

export function sortQuickSkills<T extends { name: string }>(skills: T[], workspacePreferred?: readonly string[]): T[] {
	const preferredSet = new Set(workspacePreferred ?? []);
	const priorityIndex = new Map(FEATURED_SKILL_PRIORITY.map((slug, idx) => [slug, idx]));
	return [...skills].sort((a, b) => {
		const aWs = preferredSet.has(a.name) ? 0 : 1;
		const bWs = preferredSet.has(b.name) ? 0 : 1;
		if (aWs !== bWs) return aWs - bWs;
		const aPri = priorityIndex.get(a.name) ?? Number.MAX_SAFE_INTEGER;
		const bPri = priorityIndex.get(b.name) ?? Number.MAX_SAFE_INTEGER;
		if (aPri !== bPri) return aPri - bPri;
		return a.name.localeCompare(b.name);
	});
}
