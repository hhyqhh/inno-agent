import { open } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WordPdfPreview } from "../office/word-preview.js";
import { streamRangeFile } from "./file-response.js";

/** Native PDF viewers request byte ranges; do not buffer the whole PDF in React. */
export async function servePdf(req: IncomingMessage, res: ServerResponse, pdf: WordPdfPreview, head = false): Promise<void> {
	await streamRangeFile(req, res, {
		size: pdf.size,
		etag: pdf.etag,
		head,
		headers: {
			"Content-Type": "application/pdf",
			"Cache-Control": "private, no-cache",
			"X-Content-Type-Options": "nosniff",
		},
		createReadStream: async ({ start, end }) => {
			const handle = await open(pdf.path, "r");
			return handle.createReadStream({ start, end, autoClose: true });
		},
	});
}
