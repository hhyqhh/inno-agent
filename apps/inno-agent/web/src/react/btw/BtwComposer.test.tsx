// @vitest-environment jsdom
import { createRef } from "react";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import type { BtwTabState } from "../../types/btw.js";
import { BtwComposer } from "./BtwComposer.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string) => (typeof fallback === "string" ? fallback : key),
	}),
}));

afterEach(cleanup);

function baseProps(isDocked: boolean) {
	const activeTab: BtwTabState = {
		id: "tab-1",
		number: 1,
		draft: "",
		scrollTop: 0,
		investigate: false,
		exchanges: [],
	};
	return {
		isDocked,
		sessionId: "session-1",
		activeTab,
		pending: false,
		inputRef: createRef<HTMLTextAreaElement | null>(),
		modelOptions: [],
		localModel: undefined,
		activeThinkingLevel: undefined,
		modelPickerOpen: false,
		setModelPickerOpen: vi.fn(),
		onSend: vi.fn(),
		onKeyDown: vi.fn(),
	};
}

describe("BtwComposer", () => {
	it.each([true, false])("shows the AI disclaimer below the composer (isDocked=%s)", (isDocked) => {
		const { container } = render(<BtwComposer {...baseProps(isDocked)} />);
		const composer = container.querySelector(".inno-btw-composer")!;
		const disclaimer = screen.getByText("内容由 AI 生成，请仔细甄别");
		expect(disclaimer.classList.contains("inno-btw-disclaimer")).toBe(true);
		expect(composer.compareDocumentPosition(disclaimer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});
});
