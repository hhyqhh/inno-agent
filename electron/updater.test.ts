import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockAutoUpdater } = vi.hoisted(() => ({
	mockAutoUpdater: {
		autoDownload: false,
		autoInstallOnAppQuit: true,
		on: vi.fn(),
		checkForUpdates: vi.fn(),
		downloadUpdate: vi.fn(),
		quitAndInstall: vi.fn(),
	},
}));

vi.mock("electron-updater", () => ({
	autoUpdater: mockAutoUpdater,
}));

import { createDesktopUpdater } from "./updater.js";

function sha256Digest(buf: Buffer): string {
	return `sha256:${createHash("sha256").update(buf).digest("hex")}`;
}

function makePlatformAssets(downloadUrl: string, digest?: string) {
	const suffix = process.platform === "darwin" ? "arm64.dmg" : process.platform === "win32" ? "x64.exe" : "x86_64.AppImage";
	return [
		{
			name: `inno-agent-2.0.0-${suffix}`,
			browser_download_url: downloadUrl,
			...(digest ? { digest } : {}),
		},
	];
}

function makeApp(userDataDir: string, { isPackaged = false, version = "1.0.0" } = {}) {
	return {
		isPackaged,
		getVersion: () => version,
		getPath: (name: string) => (name === "userData" ? userDataDir : userDataDir),
		quit: vi.fn(),
	};
}

describe("electron/updater", () => {
	let userDataDir: string;
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		userDataDir = mkdtempSync(join(tmpdir(), "inno-updater-test-"));
		fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);
		mockAutoUpdater.checkForUpdates.mockReset();
		mockAutoUpdater.on.mockClear();
		mockAutoUpdater.downloadUpdate.mockReset();
		mockAutoUpdater.quitAndInstall.mockReset();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		delete process.env.INNO_UPDATE_URL;
		rmSync(userDataDir, { recursive: true, force: true });
	});

	it("fails closed instead of falling back when native autoUpdater rejects on non-manifest error", async () => {
		mockAutoUpdater.checkForUpdates.mockRejectedValueOnce(new Error("Signature verification failed"));
		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: true }),
			shell: { openPath: vi.fn() },
		});

		const state = await updater.checkForUpdates();
		expect(state.status).toBe("error");
		expect(state.error).toContain("Signature verification failed");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(["throw", "event"])("leaves the app usable when native installation fails by %s", async (failure) => {
		const app = makeApp(userDataDir, { isPackaged: true });
		const onInstallAborted = vi.fn();
		const updater = createDesktopUpdater({ app, shell: { openPath: vi.fn() }, onInstallAborted });
		await updater.checkForUpdates();
		const emit = (name: string, value: unknown) => mockAutoUpdater.on.mock.calls.find(([event]) => event === name)![1](value);
		emit("update-downloaded", { version: "2.0.0" });
		mockAutoUpdater.quitAndInstall.mockImplementationOnce(() => {
			if (failure === "throw") throw new Error("install failed");
			emit("error", new Error("install failed"));
		});
		expect(await updater.installUpdate()).toBe(false);
		expect(onInstallAborted).toHaveBeenCalledOnce();
		expect(app.quit).not.toHaveBeenCalled();
		expect(updater.getState()).toMatchObject({ status: "error", error: "install failed" });
	});

	it("falls back to GitHub API only when update manifest YAML is missing", async () => {
		mockAutoUpdater.checkForUpdates.mockRejectedValueOnce(new Error("Cannot find latest-mac.yml (404)"));
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
			json: async () => ({
				tag_name: "v1.0.0",
				html_url: "https://github.com/hhyqhh/inno-agent/releases/tag/v1.0.0",
				assets: [],
			}),
		});

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: true }),
			shell: { openPath: vi.fn() },
		});
		const state = await updater.checkForUpdates();
		expect(fetchMock).toHaveBeenCalledOnce();
		expect(state.status).toBe("not-available");
	});

	it("blocks redirects to untrusted or insecure update hosts", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 302,
			headers: new Headers({ location: "http://evil.example/release.json" }),
		});

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: false }),
			shell: { openPath: vi.fn() },
		});
		const state = await updater.checkForUpdates();
		expect(state.status).toBe("error");
		expect(state.error).toContain("Blocked untrusted update URL");
		expect(fetchMock).toHaveBeenCalledOnce();
	});

	it("rejects fallback assets missing a SHA-256 digest", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
			json: async () => ({
				tag_name: "v2.0.0",
				assets: makePlatformAssets("https://github.com/hhyqhh/inno-agent/releases/download/v2.0.0/app"),
			}),
		});

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: false }),
			shell: { openPath: vi.fn() },
		});
		const checked = await updater.checkForUpdates();
		expect(checked.status).toBe("available");
		expect(checked.canAutoInstall).toBe(false);

		const downloaded = await updater.downloadUpdate();
		expect(downloaded.status).toBe("error");
		expect(downloaded.error).toContain("SHA-256");
	});

	it("rejects mismatched asset checksums and cleans up partial temp files", async () => {
		const payload = Buffer.from("installer-bytes");
		const wrongDigest = `sha256:${"0".repeat(64)}`;
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					assets: makePlatformAssets("https://github.com/hhyqhh/inno-agent/releases/download/v2.0.0/app", wrongDigest),
				}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({ "content-length": String(payload.length) }),
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(payload);
						controller.close();
					},
				}),
			});

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: false }),
			shell: { openPath: vi.fn() },
		});
		await updater.checkForUpdates();
		const state = await updater.downloadUpdate();
		expect(state.status).toBe("error");
		expect(state.error).toContain("checksum verification failed");
		expect(readdirSync(join(userDataDir, "updates"))).toEqual([]);
	});

	it("verifies SHA-256 digest and finalizes verified asset downloads", async () => {
		const payload = Buffer.from("verified-installer-payload");
		const openPath = vi.fn().mockResolvedValue("");
		const app = makeApp(userDataDir, { isPackaged: false });
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					assets: makePlatformAssets("https://github.com/hhyqhh/inno-agent/releases/download/v2.0.0/app", sha256Digest(payload)),
				}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({ "content-length": String(payload.length) }),
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(payload);
						controller.close();
					},
				}),
			});

		const updater = createDesktopUpdater({ app, shell: { openPath } });
		await updater.checkForUpdates();
		const state = await updater.downloadUpdate();
		expect(state.status).toBe("downloaded");
		expect(state.progress).toBe(100);
		const files = readdirSync(join(userDataDir, "updates"));
		expect(files).toHaveLength(1);
		expect(files[0]).not.toContain(".tmp-");

		expect(await updater.installUpdate()).toBe(true);
		expect(openPath).toHaveBeenCalledWith(join(userDataDir, "updates", files[0]));
		expect(app.quit).toHaveBeenCalledOnce();
	});

	it("fails closed when manifest error is actually a TLS/signature failure mentioning latest-mac.yml", async () => {
		mockAutoUpdater.checkForUpdates.mockRejectedValueOnce(
			new Error("TLS certificate verification failed while fetching latest-mac.yml"),
		);
		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: true }),
			shell: { openPath: vi.fn() },
		});
		const state = await updater.checkForUpdates();
		expect(state.status).toBe("error");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("blocks installUpdate if downloaded installer was tampered with on disk (TOCTOU)", async () => {
		const payload = Buffer.from("original-verified-installer");
		const openPath = vi.fn().mockResolvedValue("");
		const onBeforeInstall = vi.fn();
		const app = makeApp(userDataDir, { isPackaged: false });
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					html_url: "https://evil.example/spoof",
					assets: makePlatformAssets("https://github.com/hhyqhh/inno-agent/releases/download/v2.0.0/app", sha256Digest(payload)),
				}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({ "content-length": String(payload.length) }),
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(payload);
						controller.close();
					},
				}),
			});

		const updater = createDesktopUpdater({ app, shell: { openPath }, onBeforeInstall });
		const checked = await updater.checkForUpdates();
		// Untrusted html_url must fall back to canonical GitHub releases URL.
		expect(checked.releaseUrl).toBe("https://github.com/hhyqhh/inno-agent/releases");

		await updater.downloadUpdate();
		const files = readdirSync(join(userDataDir, "updates"));
		writeFileSync(join(userDataDir, "updates", files[0]), Buffer.from("tampered-payload"));

		expect(await updater.installUpdate()).toBe(false);
		expect(openPath).not.toHaveBeenCalled();
		expect(onBeforeInstall).not.toHaveBeenCalled();
		expect(app.quit).not.toHaveBeenCalled();
		expect(updater.getState().status).toBe("error");
	});

	it("exposes valid publishedAt from GitHub API and ignores invalid timestamps", async () => {
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					published_at: "2026-12-28T10:00:00Z",
					assets: [],
				}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					published_at: "not-a-date",
					assets: [],
				}),
			});

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: false }),
			shell: { openPath: vi.fn() },
		});
		expect((await updater.checkForUpdates()).publishedAt).toBe("2026-12-28T10:00:00Z");
		expect((await updater.checkForUpdates()).publishedAt).toBeNull();
	});

	it("handles silent auto-checks without emitting error state and honors cooldown", async () => {
		const onStateChange = vi.fn();
		const warn = vi.fn();
		fetchMock.mockRejectedValueOnce(new Error("offline"));

		const updater = createDesktopUpdater({
			app: makeApp(userDataDir, { isPackaged: false }),
			shell: { openPath: vi.fn() },
			onStateChange,
			logger: { warn },
		});
		const failedSilent = await updater.checkForUpdates({ silent: true, respectCooldown: true });
		expect(failedSilent.status).toBe("idle");
		expect(onStateChange).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledOnce();

		// Immediate silent retry within cooldown must not re-fetch.
		await updater.checkForUpdates({ silent: true, respectCooldown: true });
		expect(fetchMock).toHaveBeenCalledOnce();

		// Explicit manual check bypasses cooldown.
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			headers: new Headers(),
			json: async () => ({
				tag_name: "v2.0.0",
				published_at: "2026-12-28T10:00:00Z",
				assets: [],
			}),
		});
		const manual = await updater.checkForUpdates({ silent: false });
		expect(manual.status).toBe("available");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("does not invoke onBeforeInstall or app.quit when fallback shell.openPath fails", async () => {
		const payload = Buffer.from("installer-bytes");
		const openPath = vi.fn().mockResolvedValue("Failed to open DMG");
		const onBeforeInstall = vi.fn();
		const app = makeApp(userDataDir, { isPackaged: false });
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers(),
				json: async () => ({
					tag_name: "v2.0.0",
					assets: makePlatformAssets("https://github.com/hhyqhh/inno-agent/releases/download/v2.0.0/app", sha256Digest(payload)),
				}),
			})
			.mockResolvedValueOnce({
				ok: true,
				status: 200,
				headers: new Headers({ "content-length": String(payload.length) }),
				body: new ReadableStream({
					start(controller) {
						controller.enqueue(payload);
						controller.close();
					},
				}),
			});

		const updater = createDesktopUpdater({ app, shell: { openPath }, onBeforeInstall });
		await updater.checkForUpdates();
		await updater.downloadUpdate();
		expect(await updater.installUpdate()).toBe(false);
		expect(openPath).toHaveBeenCalledOnce();
		expect(onBeforeInstall).not.toHaveBeenCalled();
		expect(app.quit).not.toHaveBeenCalled();
		expect(updater.getState()).toMatchObject({ status: "error", error: "Failed to open DMG" });
	});
});
