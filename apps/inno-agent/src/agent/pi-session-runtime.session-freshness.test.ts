import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PiSessionRuntime } from "./pi-session-runtime.js";

interface FakeAgentRuntime {
	session: { readonly sessionFile: string | null };
	switchSession: (target: string, options?: { cwdOverride?: string }) => Promise<void>;
}

interface RuntimeInternals {
	runtime: FakeAgentRuntime;
	switchToSession: (sessionPath: string, opts?: { force?: boolean }) => Promise<void>;
	markSessionFileLoaded: (sessionPath?: string | null) => void;
}

function installFakeRuntime(runtime: PiSessionRuntime, sessionFile: string): FakeAgentRuntime {
	let current: string | null = sessionFile;
	const fake: FakeAgentRuntime = {
		session: {
			get sessionFile() {
				return current;
			},
		},
		switchSession: vi.fn(async (target: string) => {
			current = target;
		}),
	};
	(runtime as unknown as RuntimeInternals).runtime = fake;
	return fake;
}

describe("PiSessionRuntime session file freshness", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("reloads a same-path session when another worker appended to the file on disk", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-session-freshness-"));
		tempDirs.push(dir);
		const sessionPath = join(dir, "session.jsonl");
		await writeFile(sessionPath, "{\"type\":\"message\",\"id\":\"a\"}\n", "utf-8");

		const runtime = new PiSessionRuntime();
		const fake = installFakeRuntime(runtime, sessionPath);
		const internals = runtime as unknown as RuntimeInternals;

		await internals.switchToSession(sessionPath);
		const initialSwitches = (fake.switchSession as ReturnType<typeof vi.fn>).mock.calls.length;

		// Same path, unchanged file: reuse the in-memory runtime without switching.
		await internals.switchToSession(sessionPath);
		expect((fake.switchSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(initialSwitches);

		// Another worker appends a turn to the shared session file.
		await appendFile(sessionPath, "{\"type\":\"message\",\"id\":\"b\"}\n", "utf-8");

		await internals.switchToSession(sessionPath);
		expect((fake.switchSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(initialSwitches + 1);
	});

	it("skips the reload when the runtime itself just wrote the session file", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-session-freshness-"));
		tempDirs.push(dir);
		const sessionPath = join(dir, "session.jsonl");
		await writeFile(sessionPath, "{\"type\":\"message\",\"id\":\"a\"}\n", "utf-8");

		const runtime = new PiSessionRuntime();
		const fake = installFakeRuntime(runtime, sessionPath);
		const internals = runtime as unknown as RuntimeInternals;

		await internals.switchToSession(sessionPath);
		const initialSwitches = (fake.switchSession as ReturnType<typeof vi.fn>).mock.calls.length;

		// Simulate this runtime's own turn appending entries and recording the new revision.
		await appendFile(sessionPath, "{\"type\":\"message\",\"id\":\"c\"}\n", "utf-8");
		internals.markSessionFileLoaded(sessionPath);

		await internals.switchToSession(sessionPath);
		expect((fake.switchSession as ReturnType<typeof vi.fn>).mock.calls.length).toBe(initialSwitches);
	});

	it("switches to the target session strictly before aligning targetModel so previous sessions are never mutated", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-session-align-order-"));
		tempDirs.push(dir);
		const prevSession = join(dir, "session-a.jsonl");
		const nextSession = join(dir, "session-b.jsonl");
		await writeFile(prevSession, "{\"type\":\"message\",\"id\":\"a\"}\n", "utf-8");
		await writeFile(nextSession, "{\"type\":\"message\",\"id\":\"b\"}\n", "utf-8");

		const runtime = new PiSessionRuntime();
		const callLog: string[] = [];
		let currentPath: string | null = prevSession;
		let currentModel: { provider: string; id: string; reasoning?: boolean } = { provider: "old", id: "old-model" };

		const targetModelObj = { provider: "deepseek", id: "deepseek-flash", reasoning: true };
		const fakeSession = {
			get sessionFile() {
				return currentPath;
			},
			get model() {
				return currentModel;
			},
			setModel: vi.fn(async (model: { provider: string; id: string }) => {
				callLog.push(`setModel:${model.provider}/${model.id}@${currentPath}`);
				currentModel = model;
			}),
			setThinkingLevel: vi.fn((level: string) => {
				callLog.push(`setThinking:${level}@${currentPath}`);
			}),
		};
		(runtime as unknown as {
			runtime: {
				session: typeof fakeSession;
				switchSession: (target: string) => Promise<void>;
			};
			configHolder: { current: { providers: Record<string, never>; defaultProvider: string; defaultModel: string } };
		}).runtime = {
			session: fakeSession,
			switchSession: vi.fn(async (target: string) => {
				callLog.push(`switchSession:${target}`);
				currentPath = target;
			}),
		};
		(runtime as unknown as {
			configHolder: { current: { providers: Record<string, never>; defaultProvider: string; defaultModel: string } };
		}).configHolder = {
			current: { providers: {}, defaultProvider: "old", defaultModel: "old-model" },
		};
		vi.spyOn(runtime.modelProvider, "getModelRegistry").mockReturnValue({
			find: (provider: string, id: string) =>
				provider === targetModelObj.provider && id === targetModelObj.id ? targetModelObj : undefined,
			refresh: vi.fn(async () => {}),
		} as never);

		await runtime.runPromptStreamingInSession(
			nextSession,
			"hello",
			() => {},
			undefined,
			{ shouldStart: () => false, onFinish: () => {}, onFinalizeFailure: () => {} },
			undefined,
			undefined,
			undefined,
			{ provider: "deepseek", modelId: "deepseek-flash", thinkingLevel: "high" },
		);

		expect(callLog).toEqual([
			`switchSession:${nextSession}`,
			`setModel:deepseek/deepseek-flash@${nextSession}`,
			`setThinking:high@${nextSession}`,
		]);
		expect(callLog.some((entry) => entry.includes(prevSession))).toBe(false);
	});
});
