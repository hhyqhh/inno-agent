import { createFontSource } from "@docx-editor.dev/core/editor";
import type { FontJob } from "./word-font-source.worker.js";

type Result = ReturnType<typeof createFontSource>;
let worker: Worker | undefined;
let sequence = 0;
let unavailable = false;
const jobs = new Map<number, (result: Result | undefined) => void>();

function startWorker() {
	const instance = new Worker(new URL("./word-font-source.worker.ts", import.meta.url), { type: "module" });
	instance.onmessage = ({ data }: MessageEvent<{ id: number; result: Result }>) => {
		jobs.get(data.id)?.(data.result);
		jobs.delete(data.id);
	};
	instance.onerror = instance.onmessageerror = () => {
		instance.terminate();
		worker = undefined;
		unavailable = true;
		for (const resolve of jobs.values()) resolve(undefined);
		jobs.clear();
	};
	return instance;
}

/** Validating multi-megabyte CJK collections can occupy the renderer for
 * hundreds of milliseconds. Keep the editor's own font admission rules and
 * transfer a copy so the bounded shared face cache never becomes detached. */
export async function prepareWordFont(bytes: Uint8Array, request: FontJob["request"], sourceId: string) {
	if (bytes.byteLength >= 1024 * 1024 && !unavailable && typeof Worker !== "undefined") {
		const id = ++sequence;
		try {
			const instance = worker ??= startWorker();
			const copy = bytes.slice();
			const result = await new Promise<Result | undefined>((resolve) => {
				jobs.set(id, resolve);
				instance.postMessage({ id, bytes: copy, request, sourceId } satisfies FontJob, [copy.buffer]);
			});
			if (result) return result;
		} catch {
			jobs.delete(id);
			unavailable = true;
		}
	}
	return createFontSource(bytes, request, { id: sourceId });
}
