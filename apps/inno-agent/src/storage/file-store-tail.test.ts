import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readJsonlTail, readJsonlTailAsync } from "./file-store.js";

const limits = vi.hoisted(() => ({ chunk: Infinity, eof: Infinity }));
function available(length: number, offset: number) {
	return Math.max(0, Math.min(length, limits.chunk, limits.eof - offset));
}
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return {
		...fs,
		readSync: (fd: number, buf: Buffer, offset: number, length: number, position: number) =>
			fs.readSync(fd, buf, offset, available(length, position), position),
	};
});
vi.mock("node:fs/promises", async (original) => {
	const fs = await original<typeof import("node:fs/promises")>();
	return {
		...fs,
		open: async (path: string, flags: string) => {
			const file = await fs.open(path, flags);
			return {
				read: (buf: Buffer, offset: number, length: number, position: number) =>
					file.read(buf, offset, available(length, position), position),
				stat: () => file.stat(),
				close: () => file.close(),
			};
		},
	};
});

let dir: string;
const prefix = '{"skip":1}\n';
const line = '{"title":"你好"}\r\n';
const last = '{"n":3}';
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "inno-jsonl-tail-"));
	limits.chunk = Infinity;
	limits.eof = Infinity;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

for (const read of [readJsonlTail, readJsonlTailAsync]) {
	it.each(["boundary", "partial", "short reads", "early EOF"])(read.name + " handles %s", async (mode) => {
		const path = join(dir, "events.jsonl");
		const suffix = mode === "early EOF" ? "\nmore" : "";
		writeFileSync(path, prefix + line + last + suffix);
		if (mode === "short reads") limits.chunk = 2;
		if (mode === "early EOF") limits.eof = Buffer.byteLength(prefix + line + last);
		const bytes = Buffer.byteLength(line + last + suffix);
		expect(await read(path, mode === "partial" ? bytes - 12 : bytes)).toEqual(
			mode === "partial" ? [{ n: 3 }] : [{ title: "你好" }, { n: 3 }],
		);
	});
}
