// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chat-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import { ActiveAssistantTurn } from "./ActiveAssistantTurn.js";

const initialLoad = usePluginsStore.getState().load;

beforeEach(() => {
	usePluginsStore.setState({ plugins: [], hasLoaded: false, isLoading: false, load: initialLoad });
	useChatStore.setState({
		isSending: false,
		streamingText: "",
		streamingTrace: [],
		completedTools: [],
		pendingQuestion: null,
		pendingPermission: null,
		streamingError: "",
	});
});

afterEach(() => {
	cleanup();
	usePluginsStore.setState({ load: initialLoad });
	vi.restoreAllMocks();
});

describe("ActiveAssistantTurn plugins cold-start loading", () => {
	it("loads plugins lazily on a live turn when plugins have not been loaded yet", () => {
		const load = vi.fn(async () => {});
		usePluginsStore.setState({ hasLoaded: false, load });

		render(<ActiveAssistantTurn isLive />);
		expect(load).toHaveBeenCalledTimes(1);
	});

	it("does not trigger plugin loading on settled turns or after plugins are loaded", () => {
		const load = vi.fn(async () => {});
		usePluginsStore.setState({ hasLoaded: false, load });

		render(
			<ActiveAssistantTurn
				isLive={false}
				message={{ role: "assistant", content: "hi", timestamp: 1 }}
			/>,
		);
		expect(load).not.toHaveBeenCalled();

		usePluginsStore.setState({ hasLoaded: true, load });
		render(<ActiveAssistantTurn isLive />);
		expect(load).not.toHaveBeenCalled();
	});
});
