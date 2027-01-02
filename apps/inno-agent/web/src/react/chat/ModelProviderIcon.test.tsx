// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ModelProviderIcon } from "./ModelProviderIcon.js";

afterEach(cleanup);

const icons = () => [...document.querySelectorAll("img.inno-vendor-icon")].map((img) => img.getAttribute("src"));

describe("ModelProviderIcon", () => {
	it("prefers the provider's own icon whatever the model is", () => {
		// A Kimi model served through DeepSeek still shows DeepSeek: the provider brand comes first.
		render(<ModelProviderIcon provider="deepseek" modelId="kimi-k3.1-pro" />);
		expect(icons()).toEqual(["/provider-icons/deepseek.svg"]);
	});

	it("shows a platform's brand for the third-party models it hosts", () => {
		// Kimi on Tencent TokenHub shows Tencent Cloud, not Kimi.
		render(<ModelProviderIcon provider="tokenhub" modelId="kimi-k3.1-pro" />);
		expect(icons()).toEqual(["/provider-icons/tencentcloud.svg"]);
	});

	it("prefers model marks on gateway presets and falls back to the gateway icon", () => {
		render(<ModelProviderIcon provider="litellm.innospark.cn" modelId="innospark-pro" />);
		expect(icons()).toEqual(["/provider-icons/innospark.svg"]);
		cleanup();

		render(<ModelProviderIcon provider="litellm.innospark.cn" modelId="claude-opus-5-5" />);
		expect(icons()).toEqual(["/provider-icons/claude.svg"]);
		cleanup();

		render(<ModelProviderIcon provider="litellm.innospark.cn" modelId="custom-unrecognized" />);
		expect(icons()).toEqual(["/provider-icons/iaie.svg"]);
		cleanup();

		// Custom providerId (e.g. "ecnu") pointing at litellm.innospark.cn resolves the same gateway preset via baseUrl.
		render(<ModelProviderIcon provider="ecnu" baseUrl="https://litellm.innospark.cn/v1" modelId="custom-unrecognized" />);
		expect(icons()).toEqual(["/provider-icons/iaie.svg"]);
	});

	it.each([
		["claude-opus-5-5", "/provider-icons/claude.svg", null],
		["gpt-6.2-astra", "/provider-icons/openai.svg", "/provider-icons/openai-dark.svg"],
		["gemini-4-neon", "/provider-icons/gemini.svg", null],
		["grok-4.7", "/provider-icons/grok.svg", "/provider-icons/grok-dark.svg"],
		["glm-5.3", "/provider-icons/zhipu.svg", "/provider-icons/zhipu-dark.svg"],
		["kimi-k3.1-pro", "/provider-icons/kimi.svg", "/provider-icons/kimi-dark.svg"],
		["mimo-v2.6-pro", "/provider-icons/xiaomimimo.svg", "/provider-icons/xiaomimimo-dark.svg"],
		["qwen4-max", "/provider-icons/qwen.svg", null],
		["doubao-seed-2-1-pro-260915", "/provider-icons/doubao.svg", null],
		["step-5-preview", "/provider-icons/stepfun.svg", "/provider-icons/stepfun-dark.svg"],
		["hy4-flash", "/provider-icons/hunyuan.svg", null],
		["ernie-5.5-flash-preview", "/provider-icons/wenxin.svg", null],
		["sensenova-6.8-flash", "/provider-icons/sensenova.svg", null],
		["Ling-3.2-flash", "/provider-icons/ling.svg", null],
		["LongCat-2.5", "/provider-icons/longcat.svg", "/provider-icons/longcat-dark.svg"],
		["innospark-v1", "/provider-icons/innospark.svg", null],
	])("shows the model mark behind %s on a provider without an icon", (modelId, src, darkSrc) => {
		render(<ModelProviderIcon provider="my-endpoint" modelId={modelId} />);
		// Marks that follow the text color ship a dark-theme twin; colored marks are a single file.
		expect(icons()).toEqual(darkSrc ? [src, darkSrc] : [src]);
	});

	it("falls back to the robot when neither the provider nor the model is known", () => {
		const { container } = render(<ModelProviderIcon provider="my-endpoint" modelId="llama-3-70b" />);
		expect(icons()).toEqual([]);
		expect(container.querySelector("svg.inno-vendor-icon-fallback")).not.toBeNull();
	});

	it("falls back to the robot when there is no model id", () => {
		const { container } = render(<ModelProviderIcon provider="my-endpoint" />);
		expect(container.querySelector("svg.inno-vendor-icon-fallback")).not.toBeNull();
	});

	it("hides cleanly when the provider SVG fails to load and recovers when the icon changes", () => {
		const { rerender } = render(<ModelProviderIcon provider="deepseek" modelId="deepseek-chat" />);
		const img = document.querySelector("img.inno-vendor-icon");
		expect(img?.getAttribute("src")).toBe("/provider-icons/deepseek.svg");

		fireEvent.error(img!);
		expect(icons()).toEqual([]);

		rerender(<ModelProviderIcon provider="kimi" modelId="kimi-k3.1-pro" />);
		expect(icons()).toEqual([
			"/provider-icons/kimi.svg",
			"/provider-icons/kimi-dark.svg",
		]);
	});
});
