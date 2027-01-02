import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	cancelLibreOfficeInstall, getLibreOfficeInstallProgress, getManagedLibreOfficeRoot,
	shutdownLibreOfficeInstall, startLibreOfficeInstall, subscribeLibreOfficeInstall, uninstallManagedLibreOffice,
} from "./libreoffice-installer.js";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(), inspect: vi.fn(), remove: vi.fn(), failTarget: "", failCode: "",
}));
vi.mock("node:child_process", async (original) => ({
	...await original<typeof import("node:child_process")>(), spawn: mocks.spawn,
}));
vi.mock("./engine-locator.js", () => ({
	inspectOfficeEngine: mocks.inspect, setManagedLibreOfficeDir: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => {
	const fs = await original<typeof import("node:fs/promises")>();
	return {
		...fs,
		rm: (path: string, options: Parameters<typeof fs.rm>[1]) => {
			mocks.remove(path);
			return fs.rm(path, options);
		},
		rename: async (from: string, to: string) => {
			if (to === mocks.failTarget && mocks.failCode) {
				const code = mocks.failCode;
				mocks.failCode = "";
				throw Object.assign(new Error(code), { code });
			}
			return fs.rename(from, to);
		},
	};
});

const platform = process.platform;
let dir: string;
let root: string;
let target: string;
let binary: string;
let extracted: string;
const payload = "synthetic installer";
const checksum = createHash("sha256").update(payload).digest("hex");

function start() {
	return new Promise<string>((resolve) => {
		const unsubscribe = subscribeLibreOfficeInstall(({ stage }) => {
			if (["error", "done", "cancelled"].includes(stage)) {
				unsubscribe();
				resolve(stage);
			}
		});
		startLibreOfficeInstall(dir);
	});
}

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "inno-install-lifecycle-"));
	root = getManagedLibreOfficeRoot(dir);
	target = join(root, "LibreOffice");
	binary = join(target, "program", "soffice.exe");
	mkdirSync(join(target, "program"), { recursive: true });
	writeFileSync(binary, "old");
	Object.defineProperty(process, "platform", { value: "win32", configurable: true });
	vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(url.endsWith(".sha256") ? checksum : payload)));
	mocks.failTarget = target;
	mocks.failCode = "";
	mocks.inspect.mockReset().mockResolvedValue({ status: "available" });
	mocks.spawn.mockReset().mockImplementation((_command: string, args: string[]) => {
		extracted = args.find(arg => arg.startsWith("TARGETDIR="))!.slice("TARGETDIR=".length);
		const folder = join(extracted, "LibreOffice", "program");
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "soffice.exe"), "new");
		const child = new EventEmitter();
		queueMicrotask(() => child.emit("close", 0));
		return child;
	});
});

afterEach(async () => {
	await uninstallManagedLibreOffice(dir);
	Object.defineProperty(process, "platform", { value: platform, configurable: true });
	vi.unstubAllGlobals();
	await rm(dir, { recursive: true, force: true });
});

it("checks the staged binary on the destination volume before promoting it", async () => {
	let oldVisible = false;
	mocks.inspect.mockImplementationOnce(async (candidate: string) => {
		oldVisible = await readFile(binary, "utf8") === "old";
		return { status: candidate && await readFile(candidate, "utf8") === "new" ? "available" : "missing" };
	});
	expect(await start()).toBe("done");
	expect(oldVisible).toBe(true);
	expect(relative(root, extracted).startsWith("..")).toBe(false);
	expect(await readFile(binary, "utf8")).toBe("new");
});

it.each(["EXDEV", "EIO", "verification", "cancel"])("keeps the previous engine on %s", async (reason) => {
	if (reason === "verification") mocks.inspect.mockResolvedValueOnce({ status: "missing" });
	else if (reason === "cancel") mocks.inspect.mockImplementationOnce(async () => {
		cancelLibreOfficeInstall();
		return { status: "available" };
	});
	else mocks.failCode = reason;
	expect(await start()).toBe(reason === "cancel" ? "cancelled" : "error");
	expect(await readFile(binary, "utf8")).toBe("old");
});

it("waits for the cancelled extractor to exit before removing the installation", async () => {
	const child = Object.assign(new EventEmitter(), { kill: vi.fn() });
	mocks.spawn.mockReturnValueOnce(child);
	const finished = start();
	await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledOnce());
	const removal = uninstallManagedLibreOffice(dir);
	await vi.waitFor(() => expect(child.kill).toHaveBeenCalledOnce());
	try {
		expect(mocks.remove).not.toHaveBeenCalledWith(root);
		expect(await readFile(binary, "utf8")).toBe("old");
	} finally {
		child.emit("close", 1);
	}
	expect(await finished).toBe("cancelled");
	await removal;
	expect(getLibreOfficeInstallProgress().stage).toBe("idle");
	expect(existsSync(root)).toBe(false);
});

it("cancels while downloading without running the extractor or replacing the engine", async () => {
	vi.mocked(fetch).mockImplementationOnce(async (_url, options) => new Promise((_resolve, reject) => {
		options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
	}));
	const finished = start();
	await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
	expect(cancelLibreOfficeInstall()).toBe(true);
	expect(await finished).toBe("cancelled");
	expect(mocks.spawn).not.toHaveBeenCalled();
	expect(await readFile(binary, "utf8")).toBe("old");
});

it("does not replace a working macOS bundle when the staged executable fails verification", async () => {
	Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
	const mac = join(root, "LibreOffice.app", "Contents", "MacOS");
	mkdirSync(mac, { recursive: true });
	writeFileSync(join(mac, "soffice"), "old");
	mocks.spawn.mockImplementation((command: string, args: string[]) => {
		if (command === "cp") {
			const staged = join(args[2], "Contents", "MacOS");
			mkdirSync(staged, { recursive: true });
			writeFileSync(join(staged, "soffice"), "new");
		}
		const child = new EventEmitter();
		queueMicrotask(() => child.emit("close", 0));
		return child;
	});
	mocks.inspect.mockResolvedValueOnce({ status: "missing" });
	expect(await start()).toBe("error");
	expect(mocks.inspect).toHaveBeenCalledWith(expect.stringContaining("soffice"));
	expect(await readFile(join(mac, "soffice"), "utf8")).toBe("old");
});

it("attempts hdiutil detach even if cancellation happens while attach is in flight", async () => {
	Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
	const spawnedCommands: Array<{ command: string; args: string[] }> = [];
	const attachChild = Object.assign(new EventEmitter(), {
		kill: vi.fn(() => {
			queueMicrotask(() => attachChild.emit("close", 1));
		}),
	});
	mocks.spawn.mockImplementation((command: string, args: string[]) => {
		spawnedCommands.push({ command, args });
		if (command === "hdiutil" && args[0] === "attach") return attachChild;
		const child = new EventEmitter();
		queueMicrotask(() => child.emit("close", 0));
		return child;
	});
	const finished = start();
	await vi.waitFor(() => expect(spawnedCommands.some((entry) => entry.command === "hdiutil" && entry.args[0] === "attach")).toBe(true));
	await shutdownLibreOfficeInstall(1_000);
	expect(await finished).toBe("cancelled");
	expect(attachChild.kill).toHaveBeenCalledOnce();
	expect(spawnedCommands.some((entry) => entry.command === "hdiutil" && entry.args[0] === "detach")).toBe(true);
});
