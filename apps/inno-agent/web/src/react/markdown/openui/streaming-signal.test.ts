import { describe, expect, it } from "vitest";
import { hasOpenUiFence, isThinkingPlanningOpenUi } from "./streaming-signal.js";

describe("OpenUI streaming signal helpers", () => {
	it("detects openui fences without matching plain prose or other languages", () => {
		expect(hasOpenUiFence("说明\n```openui-lang\nroot = Col([])")).toBe(true);
		expect(hasOpenUiFence("```openui\nroot = Col([])")).toBe(true);
		expect(hasOpenUiFence("```python\nprint('openui-lang')")).toBe(false);
		expect(hasOpenUiFence("我们聊聊 openui 进度")).toBe(false);
	});

	it("ignores ordinary discussions about OpenUI in thinking text", () => {
		expect(isThinkingPlanningOpenUi("")).toBe(false);
		expect(isThinkingPlanningOpenUi("现在项目里的 OpenUI 什么进度了？")).toBe(false);
		expect(isThinkingPlanningOpenUi("用户想了解怎么关闭 OpenUI 插件配置")).toBe(false);
		expect(isThinkingPlanningOpenUi("对比 OpenUI 和 ZCode 的实现差异")).toBe(false);
		expect(isThinkingPlanningOpenUi("解释一下 openui-lang 是什么")).toBe(false);
	});

	it("matches strong OpenUI generation intent and DSL syntax", () => {
		expect(isThinkingPlanningOpenUi("```openui-lang\nroot = Col([])")).toBe(true);
		expect(isThinkingPlanningOpenUi("Draft root = Col([head, chart])")).toBe(true);
		expect(isThinkingPlanningOpenUi("Draft root = Card(\"T\", [a])")).toBe(true);
		expect(isThinkingPlanningOpenUi("I'll use openui-lang to build an interactive slider demo")).toBe(true);
		expect(isThinkingPlanningOpenUi("打算用 openui-lang 构建一个受力分析交互面板")).toBe(true);
	});
});
