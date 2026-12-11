/** Rendering-only fixes for the pinned EigenPal 2.42.0 OMML projector.
 * Upstream 2.42.0 natively handles m:d stretched delimiters, script baselines,
 * multi-slot rFonts and szCs, so this patch only retains the remaining gaps:
 * ctrlPr inside script arguments, rFonts hint, eqArr/func/acc/m structures,
 * Word's #(n) equation-number separator, and the node budget for formatted runs.
 * Keep canonical OOXML untouched and disable compact rewriting for added nodes.
 * Fail the build on upstream drift instead of silently losing equations again.
 */
const CHUNK = "/@docx-editor.dev/core/dist/chunk-WTE4ZS44.js";
const LAYOUT_CHUNK = "/@docx-editor.dev/core/dist/chunk-DGTOIBQS.js";
const MARK = "function innoMathCompatibleNode";

const extraProjection = `
function innoMathCompatibleNode(e) {
 if(!hw(e)) return null;
 if(e.localName==="eqArr") return vl(e,{eqArrPr:en,e:{min:1,max:32}}) && zs(Ce(e,"eqArrPr"),{maxDist:en},p=>{let v=Ce(p,"maxDist");return !v||Rl(v,new Set(["0","1","true","false","on","off"]))}) && $s(e,["e"]);
 if(e.localName==="func") return vl(e,{funcPr:en,fName:Si,e:Si})&&zs(Ce(e,"funcPr"),{})&&$s(e,["fName","e"]);
 if(e.localName==="acc") return vl(e,{accPr:en,e:Si})&&zs(Ce(e,"accPr"),{chr:en},p=>{let c=Ce(p,"chr");return !!c&&Rl(c,new Set(["\\u0305","\\u00af"]))})&&$s(e,["e"]);
 if(e.localName==="m") {
  if(!vl(e,{mPr:en,mr:{min:1,max:32}})||!zs(Ce(e,"mPr"),{mcs:en},p=>{let mcs=Ce(p,"mcs");return !mcs||vl(mcs,{mc:{min:1,max:32}})&&ga(mcs,"mc").every(mc=>vl(mc,{mcPr:Si})&&zs(Ce(mc,"mcPr"),{count:en,mcJc:en},pr=>{let count=Ce(pr,"count"),jc=Ce(pr,"mcJc");return (!count||Rl(count)&&/^([1-9]|[12][0-9]|3[0-2])$/.test(Xs(count)))&&(!jc||Rl(jc,new Set(["center"])))}))}))return false;
  let rows=ga(e,"mr"),count=ga(rows[0],"e").length;
  return count>0&&count<=32&&rows.every(row=>vl(row,{e:{min:count,max:count}})&&$s(row,["e"]));
 }
 return null;
}
function innoMathProjection(e,t,n) {
 if(e.localName==="acc") return Object.freeze({kind:"bar",position:"top",body:Zn(Ce(e,"e"),t,n+1),controlProperties:true});
 if(e.localName==="m") return Object.freeze({kind:"row",stacked:true,matrix:true,controlProperties:true,items:Object.freeze(ga(e,"mr").map(row=>Object.freeze({kind:"row",matrixRow:true,items:Object.freeze(ga(row,"e").map(cell=>Zn(cell,t,n+1)))})))});
 if(e.localName==="func") return Object.freeze({kind:"row",items:Object.freeze([Zn(Ce(e,"fName"),t,n+1),Zn(Ce(e,"e"),t,n+1)]),controlProperties:true});
 if(e.localName==="eqArr") {let rows=ga(e,"e");return Object.freeze({kind:"row",items:Object.freeze(rows.map(row=>Zn(row,t,n+1))),stacked:rows.length>1,controlProperties:true});}
 return null;
}
function innoMathNumberDelim(c) {
 return c.kind==="delimiter"&&c.opening==="("&&c.closing===")"&&c.items.length===1&&c.items[0].kind==="text"&&/^\\d+$/.test(c.items[0].value??"");
}
// Word's # before a parenthesized integer is an equation-number separator.
// Flatten display rows only (never vertical arrays), then replace just that
// bounded pattern. Literal hashes and the canonical OOXML remain untouched.
function innoMathNormalize(e) {
 if(e.kind==="delimiter") return Object.freeze({...e,items:Object.freeze(e.items.map(innoMathNormalize))});
 if(e.kind!=="row") return e;
 // Preserve each array branch as a horizontal row. Flattening it here made
 // every token a separate vertical branch and enlarged the brace to match.
 let items=e.items.map(innoMathNormalize).flatMap(c=>!e.stacked&&!e.matrixRow&&c.kind==="row"&&!c.stacked?c.items:[c]);
 for(let i=0;i<items.length-1;i++) if(items[i].kind==="text"&&items[i].value.endsWith("#")&&innoMathNumberDelim(items[i+1])) {
  let prefix=items[i].value.slice(0,-1);
  items[i]=Object.freeze({...items[i],value:prefix+"\\u2003"});
  let inner=items[i+1].items[0];
  items[i+1]=Object.freeze({...items[i+1],items:Object.freeze([Object.freeze({...inner,format:{...inner.format,normalText:true,italic:false}})])});
 }
 return Object.freeze({...e,items:Object.freeze(items)});
}
`;

const extraLayout = `
function innoMathRow(e,t,n,r,o) {
 if(!e.matrix&&!e.stacked) return r===1?$G(e.items,t,n,o):BP(e.items.map(a=>Xn(a,t,n,r,o)),_f(t,n,r,o));
 let items=e.items.map(a=>Xn(a,t,n,r,o)),metrics=_f(t,n,r,o);
 if(e.matrix&&items.length) {
  let gap=Vg(n,r,o).fontSizePt,columns=Math.max(...items.map(row=>row.items.length)),widths=Array.from({length:columns},(_,j)=>Math.max(...items.map(row=>row.items[j]?.box.width??0)));
  items=items.map(row=>{let x=0,cells=row.items.map((cell,j)=>{let placed=Ht(cell,x+(widths[j]-cell.box.width)/2,cell.box.y);x+=widths[j]+gap;return placed});return Object.freeze({...row,items:Object.freeze(cells),box:Ft(0,0,x-gap,row.box.height)});});
 }
 let gap=Vg(n,r,o).fontSizePt*.2,y=0,width=Math.max(0,...items.map(a=>a.box.width));
 let rows=items.map(a=>{let placed=Ht(a,0,y);y+=a.box.height+gap;return placed});
 let height=Math.max(metrics.height,y-gap);
 return Object.freeze({kind:"row",items:Object.freeze(rows),box:Ft(0,0,width,height),baseline:height/2+metrics.baseline-metrics.height/2});
}
`;

export function patchWordEditorMath(code: string, id: string): string | null {
	const path = id.replace(/\\/g, "/").split("?", 1)[0];
	if (path.endsWith(LAYOUT_CHUNK)) {
		if (code.includes("function innoMathRow")) return code;
		const before = 'case "row":return r===1?$G(e.items,t,n,o):BP(e.items.map(a=>Xn(a,t,n,r,o)),_f(t,n,r,o));';
		if (code.split(before).length !== 2) throw new Error("EigenPal 2.42.0 OMML layout patch no longer matches; review before upgrading.");
		return extraLayout + code.replace(before, 'case "row":return innoMathRow(e,t,n,r,o);');
	}
	if (!path.endsWith(CHUNK)) return null;
	if (code.includes(MARK)) return code;
	const replacements: [string, string][] = [
		['for(let d of s.attributes){let c=$ne.find(u=>u===d.localName);', 'for(let d of s.attributes){if(d.namespaceUri===i&&d.localName==="hint"){if(!["default","eastAsia","cs"].includes(d.value))return false;continue;}let c=$ne.find(u=>u===d.localName);'],
		['}else if(!t&&s.localName==="sty"){', '}else if(t&&s.localName==="color"&&s.children.length===0&&s.attributes.length===1&&s.attributes[0].namespaceUri===b&&s.attributes[0].localName==="val"&&["000000","auto"].includes(s.attributes[0].value)){continue;}else if(!t&&s.localName==="sty"){'],
		['return !a.has("szCs")||a.has("sz")', 'return true'],
		['t.children.length===0&&Rl(r,NF)', 't.children.every(c=>hw(c)&&c.localName==="ctrlPr"&&fF(c))&&Rl(r,NF)'],
		// Word's formatting metadata counts toward the original 256-node cap:
		// the reported Pearson equation has more nodes before any glyph layout.
		['maxDepth:24,maxNodes:256,maxTextLength:512', 'maxDepth:48,maxNodes:4096,maxTextLength:2048'],
		['r.children.every(qf)', 'r.children.every(c=>hw(c)&&c.localName==="ctrlPr"?fF(c):qf(c))'],
		['function qf(e){', `${extraProjection}\nfunction qf(e){let compatible=innoMathCompatibleNode(e);if(compatible!==null)return compatible;`],
		['for(let i of Qf(e))o.push(IF(i,t,n+1));', 'for(let i of Qf(e))if(!(hw(i)&&i.localName==="ctrlPr"&&fF(i)))o.push(IF(i,t,n+1));'],
		['function lre(e,t,n){if(!qf(e))return null;', 'function lre(e,t,n){if(!qf(e))return null;let compatible=innoMathProjection(e,t,n);if(compatible)return compatible;'],
		['expression:d,fallbackText:a,truncated:false', 'expression:innoMathNormalize(d),fallbackText:a,truncated:false'],
	];
	for (const [before, after] of replacements) {
		if (code.split(before).length !== 2) throw new Error("EigenPal 2.42.0 OMML patch no longer matches; review the equation projector before upgrading.");
		code = code.replace(before, after);
	}
	return code;
}
