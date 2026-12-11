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
});
