/** Rendering-only compatibility for EigenPal 2.47.0 OMML projection. */
const CHUNK = "/@docx-editor.dev/core/dist/chunk-HE5BRUQS.js";
const MARK = "function innoProjectOmmlAtom";
const MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";

function normalizedPath(id: string): string {
	return id.replace(/\\/g, "/").split("?", 1)[0];
}

function projectionWrapper(): string {
	return `
function innoMathCloneWithoutControlProperties(node) {
 if (!node || typeof node !== "object" || node.kind === "textValue") return node;
 if (node.namespaceUri === ${JSON.stringify(MATH)} && node.localName === "ctrlPr") return null;
 if (!Array.isArray(node.children)) return node;
 const children = node.children
  .filter(child => !(child?.namespaceUri === ${JSON.stringify(MATH)} && child.localName === "maxDist"))
  .map(innoMathCloneWithoutControlProperties).filter(Boolean);
 return children.length === node.children.length && children.every((child, index) => child === node.children[index])
  ? node
  : {...node, children};
}
function innoMathNumberDelimiter(node) {
 return node?.kind === "delimiter" && node.opening === "(" && node.closing === ")" &&
  node.items?.length === 1 && node.items[0]?.kind === "text" && /^\\d+$/.test(node.items[0].value ?? "");
}
function innoMathNormalizeNumbers(node) {
 if (!node || typeof node !== "object") return node;
 if (node.kind === "delimiter") {
  return Object.freeze({...node, items:Object.freeze(node.items.map(innoMathNormalizeNumbers))});
 }
 if (node.kind === "equationArray") {
  return Object.freeze({...node, rows:Object.freeze(node.rows.map(innoMathNormalizeNumbers))});
 }
 if (node.kind !== "row" || !Array.isArray(node.items)) return node;
 const items = node.items.map(innoMathNormalizeNumbers);
 for (let index = 0; index + 1 < items.length; index += 1) {
  const text = items[index];
  const delimiter = items[index + 1];
  if (text?.kind !== "text" || !text.value.endsWith("#") || !innoMathNumberDelimiter(delimiter)) continue;
  const inner = delimiter.items[0];
  items[index] = Object.freeze({...text, value:text.value.slice(0, -1) + "\\u2003"});
  items[index + 1] = Object.freeze({...delimiter, items:Object.freeze([Object.freeze({...inner, format:{...inner.format, normalText:true, italic:false}})])});
 }
 const previous = items.at(-2);
 const next = items.at(-1);
 const lastRow = previous?.kind === "equationArray" ? previous.rows.at(-1) : null;
 const lastText = lastRow?.kind === "row" ? lastRow.items.at(-1) : null;
 if (lastText?.kind === "text" && lastText.value.endsWith("#") && innoMathNumberDelimiter(next)) {
  const rowItems = [...lastRow.items];
  rowItems[rowItems.length - 1] = Object.freeze({...lastText, value:lastText.value.slice(0, -1) + "\\u2003"});
  items[items.length - 2] = Object.freeze({...previous, rows:Object.freeze([...previous.rows.slice(0, -1), Object.freeze({...lastRow, items:Object.freeze(rowItems)})])});
  const inner = next.items[0];
  items[items.length - 1] = Object.freeze({...next, items:Object.freeze([Object.freeze({...inner, format:{...inner.format, normalText:true, italic:false}})])});
 }
 return Object.freeze({...node, items:Object.freeze(items)});
}
function innoProjectOmmlAtom(node) {
 let result = wwe(node);
 if (result?.expression?.kind === "fallback") {
  const retry = wwe(innoMathCloneWithoutControlProperties(node));
  if (retry?.expression?.kind !== "fallback") result = retry;
 }
 if (!result?.expression) return result;
 return Object.freeze({...result, expression:innoMathNormalizeNumbers(result.expression)});
}
`;
}

export function patchWordEditorMath(code: string, id: string): string | null {
	if (!normalizedPath(id).endsWith(CHUNK)) return null;
	if (code.includes(MARK)) return code;
	const exportAlias = "wwe as Ei";
	if (code.split(exportAlias).length !== 2) {
		throw new Error("EigenPal 2.47.0 OMML patch no longer matches; review before upgrading.");
	}
	return `${code.replace(exportAlias, "innoProjectOmmlAtom as Ei")}\n${projectionWrapper()}`;
}
