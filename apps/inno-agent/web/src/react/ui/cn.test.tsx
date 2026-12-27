// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./Button.js";
import { cn } from "./cn.js";
import { MenuOption } from "./Menu.js";
import { SegmentedControl } from "./Tabs.js";

afterEach(cleanup);

describe("cn custom @theme inline token merging", () => {
	it("preserves text color classes alongside custom Inno font-size tokens", () => {
		expect(cn("text-inno-primary-fg", "text-inno-caption")).toBe("text-inno-primary-fg text-inno-caption");
		expect(cn("text-inno-danger", "text-inno-micro")).toBe("text-inno-danger text-inno-micro");
		expect(cn("text-inno-text-muted", "text-inno-2xs")).toBe("text-inno-text-muted text-inno-2xs");
	});

	it("resolves conflicts between custom Inno font-size, shadow, and easing tokens and standard utilities", () => {
		expect(cn("text-inno-caption", "text-sm")).toBe("text-sm");
		expect(cn("text-xs", "text-inno-caption")).toBe("text-inno-caption");
		expect(cn("shadow-inno-soft", "shadow-[0_1px_3px_rgba(0,0,0,0.08)]")).toBe("shadow-[0_1px_3px_rgba(0,0,0,0.08)]");
		expect(cn("ease-inno-out", "ease-[var(--inno-slider-detent-ease)]")).toBe("ease-[var(--inno-slider-detent-ease)]");
	});

	it("keeps primary foreground color on sm primary buttons (regression: dark-on-dark button text)", () => {
		render(<Button variant="primary" size="sm" shape="pill">添加模型</Button>);
		const btn = screen.getByRole("button", { name: "添加模型" });
		expect(btn.className).toContain("bg-inno-primary");
		expect(btn.className).toContain("text-inno-primary-fg");
		expect(btn.className).toContain("text-inno-caption");
	});

	it("keeps rail segmented options circular and transparent instead of inheriting default rectangular card fill", () => {
		render(
			<SegmentedControl
				variant="rail"
				orientation="vertical"
				ariaLabel="Sidebar views"
				value="files"
				onValueChange={vi.fn()}
				items={[
					{ value: "messages", label: "Chat" },
					{ value: "files", label: "Files" },
				]}
			/>,
		);
		const filesOption = screen.getByRole("radio", { name: "Files" });
		expect(filesOption.className).toContain("rounded-full");
		expect(filesOption.className).not.toContain("rounded-md");
		expect(filesOption.className).toContain("aria-[checked=true]:bg-transparent");
		expect(filesOption.className).not.toContain("aria-[checked=true]:bg-inno-surface");
	});

	it("applies @layer utilities hover highlight and disabled cursor on MenuOption so bg-transparent/cursor-pointer do not shadow them", () => {
		render(<MenuOption role="option">DeepSeek V4 Pro</MenuOption>);
		const option = screen.getByRole("option", { name: "DeepSeek V4 Pro" });
		expect(option.className).toContain("bg-transparent");
		expect(option.className).toContain(
			"[&:hover:not(:disabled):not([data-disabled='']):not([data-disabled='true']):not([aria-disabled='true'])]:bg-inno-surface-muted",
		);
		expect(option.className).toContain("disabled:cursor-not-allowed");
		expect(option.className).toContain("aria-[disabled=true]:cursor-not-allowed");
	});
});
