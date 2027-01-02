import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getRun, listRuns } from "../../api/terminal.js";
import type { RunRecord } from "../../types/terminal.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { RunsPanel } from "./RunsPanel.js";

vi.mock("../../api/terminal.js", () => ({ getRun: vi.fn(), listRuns: vi.fn(), archiveRun: vi.fn() }));
vi.mock("../../stores/notebook-store.js", () => ({ useNotebookStore: { getState: vi.fn() } }));

function record(sessionId: string, id = sessionId): RunRecord {
	return {
		sessionId, id, workspaceId: "workspace", command: `command-${id}`, cwd: "/tmp",
		startedAt: "2026-07-01T12:00:00Z", logPath: "run.log", outputBytes: 5, outputTail: `output-${id}`,
	};
}

const panel = (sessionId: string) => <RunsPanel sessionId={sessionId} onClose={vi.fn()} />;

beforeEach(() => {
	vi.mocked(listRuns).mockImplementation(async sessionId => [record(sessionId)]);
	vi.mocked(getRun).mockImplementation(async id => record(id[0], id));
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each(["resolve", "reject"])("ignores a late session A list %s after selecting a session B run", async (outcome) => {
	let resolveA!: (runs: RunRecord[]) => void;
	let rejectA!: (error: Error) => void;
	vi.mocked(listRuns)
		.mockImplementationOnce(() => new Promise((resolve, reject) => { resolveA = resolve; rejectA = reject; }))
		.mockResolvedValueOnce([record("B", "B1"), record("B", "B2")]);
	const view = render(panel("A"));
	view.rerender(panel("B"));
	await screen.findByText("output-B1");
	fireEvent.click(screen.getByRole("button", { name: /command-B2/ }));
	await screen.findByText("output-B2");
	await act(async () => {
		if (outcome === "resolve") resolveA([record("A")]);
		else rejectA(new Error("session A failed"));
	});
	expect(screen.queryByText("session A failed")).toBeNull();
	expect(screen.queryAllByText("command-A")).toHaveLength(0);
	expect(screen.getByText("output-B2")).toBeTruthy();
	expect(getRun).toHaveBeenCalledTimes(2);
});

it("drops the previous selection and detail immediately, even when the next list is empty", async () => {
	const view = render(panel("A"));
	await screen.findByText("output-A");
	vi.mocked(listRuns).mockResolvedValueOnce([]);
	view.rerender(panel("B"));
	expect(screen.queryByText("output-A")).toBeNull();
	await act(async () => {});
	expect(screen.queryAllByText("command-A")).toHaveLength(0);
	view.rerender(panel("C"));
	expect(await screen.findByText("output-C")).toBeTruthy();
});

it("ignores a late detail and rejects a response belonging to another session", async () => {
	let resolveA!: (run: RunRecord) => void;
	vi.mocked(getRun).mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve; }))
		.mockResolvedValueOnce(record("A", "B"));
	const view = render(panel("A"));
	await screen.findByText("command-A");
	view.rerender(panel("B"));
	await screen.findByRole("button", { name: /command-B/ });
	await act(async () => resolveA(record("A")));
	expect(getRun).toHaveBeenCalledTimes(2);
	expect(screen.queryByText("output-A")).toBeNull();
	expect(screen.queryByText("output-B")).toBeNull();
});
