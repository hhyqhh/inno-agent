import { tokenize } from "@openuidev/lang-core";

/**
 * Match the two unambiguous shorthands accepted by the Web renderer. Only
 * SDK component tokens can start an edit. Strings (including inline HTML),
 * comments, nested arguments and expressions must keep their original bytes.
 */
export function normalizeOpenUiProgram(code: string): string {
	const calls = new Map<number, "Card" | "Text">();
	for (const token of tokenize(code)) {
		if (token.start === undefined || (token.v !== "Card" && token.v !== "Text")) continue;
		const start = token.start + token.v.length;
		const space = /^\s*\(/.exec(code.slice(start));
		if (space) calls.set(start + space[0].length - 1, token.v);
	}
	if (!calls.size) return code;

	const stack: Array<{ name?: string; comma?: number }> = [];
	const chunks: string[] = [];
	let last = 0;
	for (let i = 0; i < code.length; i++) {
		const char = code[i];
		if (char === '"' || char === "'") {
			while (++i < code.length && code[i] !== char) {
				if (code[i] === "\\") i++;
			}
		} else if (char === "/" && code[i + 1] === "/") {
			while (i < code.length && code[i] !== "\n") i++;
		} else if ("([{".includes(char)) {
			stack.push({ name: calls.get(i) });
		} else if (",)]}".includes(char)) {
			const frame = char === "," ? stack.at(-1) : stack.pop();
			if (!frame?.name) continue;
			if (frame.comma === undefined) {
				if (char === ",") frame.comma = i;
				continue;
			}
			const start = frame.comma + 1;
			const arg = code.slice(start, i);
			const replacement = frame.name === "Text" && /^\s*"(?:xl|2xl|3xl)"\s*$/.test(arg)
				? arg.replace(/"(?:xl|2xl|3xl)"/, '"lg"')
				: frame.name === "Card" && char === ")" && /^\s*\d+\s*$/.test(arg)
					? arg.replace(/\d+/, "null, $&")
					: undefined;
			if (replacement !== undefined) {
				chunks.push(code.slice(last, start), replacement);
				last = i;
			}
			frame.name = undefined;
		}
	}
	return chunks.length ? chunks.join("") + code.slice(last) : code;
}
