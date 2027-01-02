// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubagentCard } from "./SubagentCard.js";
import type { SubagentRunGroup } from "../../types/subagent.js";

afterEach(cleanup);

describe("SubagentCard", () => {
	it("keeps a short completed task compact and makes the entire surface clickable", () => {
		const onInspect = vi.fn();
		const group: SubagentRunGroup = {
			id: "run-1", runId: "run-1", mode: "single", status: "completed",
			children: [{ key: "c0", index: 0, agent: "scout", label: "workspace-scout", status: "completed" }],
		};
		const { container, rerender } = render(<SubagentCard group={group} onInspect={onInspect} />);
		const button = screen.getByRole("button", { name: "查看子代理详情" });
		expect(button.classList.contains("w-fit")).toBe(true);
		expect(button.classList.contains("group/card-title")).toBe(true);
		expect(button.className).toContain("motion-safe:active:enabled:scale-[0.992]");
		expect(button.className).toContain("duration-[170ms]");
		expect(button.className).toContain("transition-[background-color,border-color,color,box-shadow,transform,scale]");
		expect(button.className).toContain("motion-reduce:transition-none");
		expect(button.querySelector("img")?.getAttribute("src")).toBe("/tab-icons/subagent.svg");
		fireEvent.click(screen.getByText("已完成"));
		expect(onInspect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runId: "run-1", index: 0 }));
		rerender(<SubagentCard group={group} />);
		expect(screen.queryByRole("button")).toBeNull();
		expect(container.querySelector(".group\\/card-title")).toBeNull();
		expect(container.querySelector(".motion-safe\\:active\\:enabled\\:scale-\\[0\\.992\\]")).toBeNull();
	});

	it("uses the SVG card disclosure for groups, with inert children when closed", () => {
		const group: SubagentRunGroup = {
			id: "run-1", runId: "run-1", mode: "parallel", status: "completed",
			children: [0, 1].map((index) => ({ key: String(index), index, agent: "worker", label: "Task " + index, status: "completed" })),
		};
		const inspect = vi.fn();
		render(<SubagentCard group={group} onInspect={inspect} />);
		const trigger = screen.getByRole("button", { expanded: false });
		const card = trigger.closest(".inno-subagent-card")!;
		expect(card.className).not.toContain("p-1");
		expect(card.className).toContain("motion-safe:has-[>button:enabled:active]:scale-[0.992]");
		expect(trigger.className).toContain("inno-corner-card");
		expect(trigger.className).not.toContain("bg-inno-accent-soft");
		const body = document.getElementById(trigger.getAttribute("aria-controls")!);
		expect(body?.hasAttribute("inert")).toBe(true);
		expect(body?.className).toContain("motion-safe:[transition:grid-template-rows_330ms_cubic-bezier(0.19,0.78,0.2,1)]!");
		expect(body?.className).toContain("motion-reduce:transition-none!");
		fireEvent.click(trigger);
		expect(body?.getAttribute("data-state")).toBe("open");
		expect(trigger.className).toContain("inno-corner-card-t");
		const nestedRow = screen.getByRole("button", { name: /Task 1/ });
		expect(nestedRow.className).toContain("motion-safe:active:enabled:scale-[0.985]");
		fireEvent.click(trigger);
		expect(screen.queryByRole("button", { name: /Task 1/ })).toBeNull();
		expect(inspect).not.toHaveBeenCalled();
	});

	it("renders unified parallel card without split inspect box and opens clicked child", () => {
		const onInspect = vi.fn();
		const group: SubagentRunGroup = {
			id: "run-1",
			runId: "run-1",
			mode: "parallel",
			status: "running",
			children: [
				{ key: "c0", index: 0, agent: "scout", label: "Auth entry", status: "running", currentTool: "read", isAsync: true },
				{ key: "c1", index: 1, agent: "reviewer", label: "Tests", status: "completed", durationMs: 4200, isAsync: true },
			],
		};

		const { container } = render(<SubagentCard group={group} onInspect={onInspect} />);
		expect(container.querySelector("svg")).not.toBeNull();
		expect(screen.getByText("并行子任务 · 2 项")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "详情" })).toBeNull();

		fireEvent.click(screen.getByText("Auth entry"));
		expect(onInspect).toHaveBeenCalledWith(expect.objectContaining({ runId: "run-1", index: 0, agent: "scout", label: "Auth entry" }));
	});

	it("renders single-child card as one unified row without duplicate label or split border", () => {
		const onInspect = vi.fn();
		const group: SubagentRunGroup = {
			id: "459ab760-eec0-4134-8b35-347c900d8a6d",
			runId: "459ab760-eec0-4134-8b35-347c900d8a6d",
			mode: "single",
			status: "completed",
			children: [
				{ key: "c0", index: 0, runId: "459ab760-eec0-4134-8b35-347c900d8a6d", agent: "scout", label: "workspace-recon", status: "completed", toolCount: 5, durationMs: 7000, isAsync: true },
			],
		};

		render(<SubagentCard group={group} onInspect={onInspect} />);
		expect(screen.getAllByText("workspace-recon")).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: "查看子代理详情" }));
		expect(onInspect).toHaveBeenCalledWith(expect.objectContaining({ runId: "459ab760-eec0-4134-8b35-347c900d8a6d", agent: "scout", label: "workspace-recon" }));
	});

	it("glides card height smoothly when transitioning between single and parallel, and skips on mount or reduce motion", () => {
		const originalAnimate = HTMLElement.prototype.animate;
		const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
		const calls: Array<{ el: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions; anim: { onfinish: (() => void) | null; oncancel: (() => void) | null; cancel: () => void } }> = [];
		let mockHeight = 48;
		HTMLElement.prototype.animate = function (frames, options) {
			const anim = { onfinish: null as (() => void) | null, oncancel: null as (() => void) | null, cancel: vi.fn() };
			calls.push({ el: this, frames: Array.isArray(frames) ? frames : [], options: typeof options === "object" && options ? options : {}, anim });
			return anim as unknown as Animation;
		};
		Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
			configurable: true,
			get() { return mockHeight; },
		});
		try {
			const singleGroup: SubagentRunGroup = {
				id: "run-m", runId: "run-m", mode: "single", status: "running",
				children: [{ key: "c0", index: 0, agent: "scout", label: "First", status: "running", isAsync: true }],
			};
			const parallelGroup: SubagentRunGroup = {
				id: "run-m", runId: "run-m", mode: "parallel", status: "running",
				children: [
					{ key: "c0", index: 0, agent: "scout", label: "First", status: "running", isAsync: true },
					{ key: "c1", index: 1, agent: "worker", label: "Second", status: "running", isAsync: true },
				],
			};
			const { rerender } = render(<SubagentCard group={singleGroup} />);
			expect(calls).toHaveLength(0);

			mockHeight = 180;
			rerender(<SubagentCard group={parallelGroup} />);
			expect(calls).toHaveLength(1);
			expect(calls[0]!.frames).toEqual([{ height: "48px" }, { height: "180px" }]);
			expect(calls[0]!.options).toMatchObject({ duration: 330, easing: "cubic-bezier(0.19, 0.78, 0.2, 1)" });
			expect(calls[0]!.el.style.overflow).toBe("hidden");
			calls[0]!.anim.onfinish?.();
			expect(calls[0]!.el.style.overflow).toBe("");

			calls.length = 0;
			mockHeight = 48;
			rerender(<SubagentCard group={singleGroup} />);
			expect(calls).toHaveLength(1);
			expect(calls[0]!.frames).toEqual([{ height: "180px" }, { height: "48px" }]);

			calls.length = 0;
			document.documentElement.dataset.effectiveMotion = "reduce";
			mockHeight = 180;
			rerender(<SubagentCard group={parallelGroup} />);
			expect(calls).toHaveLength(0);
		} finally {
			delete document.documentElement.dataset.effectiveMotion;
			HTMLElement.prototype.animate = originalAnimate;
			if (originalOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalOffsetHeight);
		}
	});
});
