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
});
