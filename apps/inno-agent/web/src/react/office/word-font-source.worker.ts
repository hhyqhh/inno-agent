import { createFontSource } from "@docx-editor.dev/core/editor";

export type FontJob = {
	id: number;
	bytes: Uint8Array;
	request: Parameters<typeof createFontSource>[1];
	sourceId: string;
};

self.onmessage = ({ data }: MessageEvent<FontJob>) => {
	const { id, bytes, request, sourceId } = data;
	const result = createFontSource(bytes, request, { id: sourceId });
	const transfer = "source" in result ? [result.source.bytes.buffer] : [];
	self.postMessage({ id, result }, { transfer });
};
