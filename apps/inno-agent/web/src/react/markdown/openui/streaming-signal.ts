/**
 * Streamdown selects a renderer on each chunk, including while the language
 * token is still arriving. Hold a short prefix and keep the "openui" alias
 * stable through "-lang". Never rewrite completed lines or stored Markdown.
 */
export function stabilizeOpenUiHeader(content: string): string {
	const tail = content.slice(-32);
	const start = tail.lastIndexOf("\n") + 1;
	if (start === 0 && content.length > tail.length) return content;
	const match = /^ {0,3}(?:`{3,}|~{3,})[ \t]*(o[a-z-]*)$/i.exec(tail.slice(start));
	if (!match) return content;
	const language = match[1].toLowerCase();
	if (!"openui-lang".startsWith(language)) return content;
	if (language.length < "openui".length) return content.slice(0, -match[0].length);
	return content.slice(0, -language.length) + "openui";
}
