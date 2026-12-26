// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SessionMeta } from "../../api/sessions.js";
import {
	computeVirtualWindow,
	DEFAULT_FLAT_SESSION_ROW_HEIGHT,
	VirtualFlatSessionList,
} from "./VirtualFlatSessionList.js";

function makeSession(index: number): SessionMeta {
	return {
		id: `s-${index}`,
		name: `Session ${index}`,
		hasTopic: true,
		createdAt: "2026-12-01T10:00:00.000Z",
		updatedAt: "2026-12-01T10:00:00.000Z",
		messageCount: 2,
		preview: `Preview ${index}`,
		channels: ["web"],
		archived: false,
	};
}

describe("VirtualFlatSessionList", () => {
	it("computes bounded virtual windows with overscan and spacer padding", () => {
		const top = computeVirtualWindow({
			totalCount: 100,
			scrollTop: 0,
			viewportHeight: 480,
			rowHeight: 48,
			overscan: 4,
		});
		expect(top).toEqual({
			startIndex: 0,
			endIndex: 14,
			paddingTop: 0,
			paddingBottom: 85 * 48,
		});

		const mid = computeVirtualWindow({
			totalCount: 100,
			scrollTop: 48 * 40,
			viewportHeight: 480,
			rowHeight: 48,
			overscan: 4,
		});
		expect(mid).toEqual({
			startIndex: 36,
			endIndex: 54,
			paddingTop: 36 * 48,
			paddingBottom: 45 * 48,
		});
	});

	it("recalculates virtual spacers when the line count changes without a viewport resize", () => {
		const sessions = Array.from({ length: 100 }, (_, i) => makeSession(i));
		const scrollRef = createRef<HTMLDivElement>();
		const list = (rowMode: "single" | "double") => (
			<div ref={scrollRef}>
				<VirtualFlatSessionList
					sessions={sessions}
					active
					rowMode={rowMode}
					scrollContainerRef={scrollRef}
					renderSession={(session) => (
						<div key={session.id} style={{ marginBottom: 2 }} ref={(node) => {
							if (node) node.getBoundingClientRect = () => new DOMRect(0, 0, 320, rowMode === "single" ? 34 : 50);
						}}>{session.name}</div>
					)}
				/>
			</div>
		);
		const { rerender, unmount } = render(list("double"));
		const rows = scrollRef.current!.firstElementChild as HTMLElement;
		expect(rows.style.paddingBottom).toBe((100 - rows.childElementCount) * 52 + "px");
		rerender(list("single"));
		expect(rows.style.paddingBottom).toBe((100 - rows.childElementCount) * 36 + "px");
		unmount();
	});

	it("mounts only the visible slice for long flat session lists and updates on scroll", () => {
		vi.useFakeTimers();
		try {
			const sessions = Array.from({ length: 100 }, (_, i) => makeSession(i));
			const scrollRef = createRef<HTMLDivElement>();

			const { container } = render(
				<div ref={scrollRef} style={{ height: 480, overflowY: "auto" }}>
					<VirtualFlatSessionList
						sessions={sessions}
						active
						scrollContainerRef={scrollRef}
						renderSession={(session) => (
							<div key={session.id} data-session-id={session.id} style={{ height: DEFAULT_FLAT_SESSION_ROW_HEIGHT }}>
								{session.name}
							</div>
						)}
					/>
				</div>,
			);

			const scrollEl = scrollRef.current!;
			Object.defineProperty(scrollEl, "clientHeight", { value: 480, configurable: true });
			Object.defineProperty(scrollEl, "scrollTop", { value: 0, writable: true, configurable: true });

			const initialIds = Array.from(container.querySelectorAll("[data-session-id]")).map((el) => el.getAttribute("data-session-id"));
			expect(initialIds.length).toBeLessThan(35);
			expect(initialIds[0]).toBe("s-0");
			expect(container.querySelector('[data-session-id="s-80"]')).toBeNull();

			act(() => {
				scrollEl.scrollTop = DEFAULT_FLAT_SESSION_ROW_HEIGHT * 60;
				fireEvent.scroll(scrollEl);
				vi.runAllTimers();
			});

			expect(container.querySelector('[data-session-id="s-60"]')).toBeTruthy();
			expect(container.querySelector('[data-session-id="s-0"]')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it("skips transiently interactive rows when measuring stable virtual row height", () => {
		const sessions = Array.from({ length: 40 }, (_, i) => makeSession(i));
		const scrollRef = createRef<HTMLDivElement>();
		const { container } = render(
			<div ref={scrollRef}>
				<VirtualFlatSessionList
					sessions={sessions}
					active
					rowMode="double"
					scrollContainerRef={scrollRef}
					renderSession={(session) => {
						const isFirst = session.id === "s-0";
						return (
							<div
								key={session.id}
								data-session-id={session.id}
								data-menu-open={isFirst ? "true" : undefined}
								style={{ marginBottom: 2 }}
								ref={(node) => {
									if (node) node.getBoundingClientRect = () => new DOMRect(0, 0, 320, isFirst ? 45 : 44);
								}}
							>
								{session.name}
							</div>
						);
					}}
				/>
			</div>,
		);
		const rows = scrollRef.current!.firstElementChild as HTMLElement;
		const visibleCount = container.querySelectorAll("[data-session-id]").length;
		// Uses resting row (44 + 2 = 46px), NOT transient menu-open row (45 + 2 = 47px).
		expect(rows.style.paddingBottom).toBe(`${(40 - visibleCount) * 46}px`);
	});
});
