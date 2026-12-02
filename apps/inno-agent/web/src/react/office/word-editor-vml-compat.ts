/** Extend the pinned legacy SVG projector, without converting or rewriting DOCX.
 * The worksheet's triangle uses an adjustment/formula template and its cloud
 * uses relative cubic curves. Later shapes reuse a template from a different
 * pict, and the star uses an EMU-sized coordinate system. Resolve templates
 * per XML part and normalize geometry independently of its coordinate scale.
 */
import { readFile } from "node:fs/promises";
import { transform } from "esbuild";

const CHUNK = "/@docx-editor.dev/core/dist/chunk-WTE4ZS44.js";
const MARK = "function innoVmlShape";
// Compile the small, bounded coordinate parser into the dependency's module.
// It has no imports; the SVG remains owned by the existing legacy projector.
const parserSource = readFile(new URL("./word-editor-vml-path.ts", import.meta.url), "utf8");
let parser: Promise<string> | undefined;
const projection = `
// Word scopes shapetype IDs to the XML part, not an individual w:pict. Keep a
// derived weak index so separately opened documents cannot share templates;
// never attach projection metadata to the original, saved OOXML tree.
const innoVmlTemplates=new WeakMap();
function innoIndexVmlTemplates(root) {
 let templates=new Map(),pictures=[],pending=[root];
 while(pending.length){let node=pending.pop();
  if($(node,Z,"shapetype")){let id=M(node,"id");if(id)templates.set(id,templates.has(id)?null:node);}
  if($(node,b,"pict"))pictures.push(node);
  if(node.children)for(let child of node.children)if(child.kind!=="textValue")pending.push(child);
 }
 if(templates.size)for(let pict of pictures)innoVmlTemplates.set(pict,templates);
 return root;
}
function innoVmlSafeAttrs(e) {
 return e.attributes.every(a=>{let k=a.localName.toLowerCase();return !k.startsWith("on")&&k!=="href"&&k!=="target";});
}
function innoVmlTemplate(e) {
 if(!$(e,Z,"shapetype")||!M(e,"path")||!innoVmlSafeAttrs(e))return false;
 return ae(e).every(n=>n.namespaceUri===Z&&["stroke","path","formulas","handles"].includes(n.localName)&&
  (n.localName==="formulas"?ae(n).every(f=>$(f,Z,"f")&&!ae(f).length):n.localName==="handles"?ae(n).every(h=>$(h,Z,"h")&&!ae(h).length):!ae(n).length));
}
function innoVmlShape(e,pict) {
 if(!$(e,Z,"shape")||!innoVmlSafeAttrs(e))return e;
 let type=M(e,"type"),templates=innoVmlTemplates.get(pict),template=type?(templates?.has(type.slice(1))?templates.get(type.slice(1)):ae(pict).find(n=>$(n,Z,"shapetype")&&"#"+M(n,"id")===type)):undefined;
 if(type&&!type.startsWith("#"))return e;
 if(type&&(!template||!innoVmlTemplate(template)))return e;
 let path=M(e,"path")??(template&&M(template,"path"));
 if(!path)return e;
 try {
  const coords=(M(e,"coordsize")??(template&&M(template,"coordsize"))??"21600,21600").split(",").map(Number),origin=(M(e,"coordorigin")??"0,0").split(",").map(Number);
  // coordsize is an arbitrary local scale (the worksheet star is 1152525 by
  // 1038225). Bound finite arithmetic, not the author's choice of units.
  if(coords.length!==2||origin.length!==2||![...coords,...origin].every(n=>Number.isFinite(n)&&Math.abs(n)<=1e12)||coords.some(n=>n<=0))return e;
  let formulas=ae(e).find(n=>$(n,Z,"formulas"))??(template&&ae(template).find(n=>$(n,Z,"formulas")));
  let resolve=vmlFormulaResolver(formulas?ae(formulas).map(n=>M(n,"eqn")??""):[],M(e,"adj")??(template&&M(template,"adj"))??"",coords[0],coords[1]);
  let paths=parseVmlPath(path,resolve);
  return {...e,innoVmlPaths:paths,innoVmlCoords:coords,innoVmlOrigin:origin};
 }catch{return e;}
}
function innoVmlPaint(e,t) {
 if(!e.innoVmlPaths)return undefined;
 // Retain upstream paint/style validation. No text, image, links or arbitrary
 // XML is copied into SVG; only finite parsed coordinates and validated colors.
 if(!innoVmlSafeAttrs(e)||ae(e).some(n=>n.namespaceUri!==Z||!["stroke","fill","path","formulas"].includes(n.localName)||n.localName!=="formulas"&&ae(n).length))return null;
 let paint=Ec(e);if(!paint)return null;
 let join=M(paint.strokeNode??e,"joinstyle")??"miter";if(!["miter","round","bevel"].includes(join))return null;
 if(paint.strokeNode&&["startarrow","endarrow"].some(k=>![undefined,"none"].includes(M(paint.strokeNode,k))))return null;
 const [cw,ch]=e.innoVmlCoords,[ox,oy]=e.innoVmlOrigin;
 const point=p=>[t.x+(p[0]-ox)*t.width/cw,t.y+(p[1]-oy)*t.height/ch];
 if(e.innoVmlPaths.some(path=>path.commands.some(c=>c.points.some(p=>point(p).some(n=>!Number.isFinite(n)||Math.abs(n)>1e5)))))return null;
 return e.innoVmlPaths.map(path=>{
  let d=path.commands.map(c=>({moveTo:"M",lnTo:"L",cubicBezTo:"C",quadBezTo:"Q",close:"Z"}[c.kind])+c.points.map(p=>point(p).join(",")).join(" ")).join(" ");
  return '<path d="'+d+'" fill="'+(path.fill?paint.fill:"none")+'" stroke="'+(path.stroke?paint.stroke:"none")+'" stroke-width="'+paint.weight+'" stroke-linejoin="'+join+'"/>';
 }).join("");
}
`;

export async function patchWordEditorVml(code: string, id: string): Promise<string | null> {
	if (!id.replace(/\\/g, "/").split("?", 1)[0].endsWith(CHUNK)) return null;
	if (code.includes(MARK)) return code;
	const replacements: [string, string][] = [
		["let i=Bd(f$(o[0],new Dd,Jb(),t.name,\"0\",!1));", "let i=innoIndexVmlTemplates(Bd(f$(o[0],new Dd,Jb(),t.name,\"0\",!1)));"],
		["contentType:t.contentType,root:Bd(r)", "contentType:t.contentType,root:innoIndexVmlTemplates(Bd(r))"],
		["let i=o[0],a=!!(t??r);", "let i=innoVmlShape(o[0],e),a=!!(t??r);"],
		["$(be,Z,\"shapetype\")&&!yc(be)", "$(be,Z,\"shapetype\")&&!yc(be)&&!innoVmlTemplate(be)"],
		["(x||k||[\"rect\",\"roundrect\",\"oval\"].includes(i.localName))?c2", "(x||k||i.innoVmlPaths||[\"rect\",\"roundrect\",\"oval\"].includes(i.localName))?c2"],
		["function I1(e,t,n=t,r=false,o){", "function I1(e,t,n=t,r=false,o){let innoSvg=innoVmlPaint(e,t);if(innoSvg!==undefined)return innoSvg;"],
	];
	for (const [before, after] of replacements) {
		if (code.split(before).length !== 2) throw new Error("EigenPal 2.42.0 VML patch no longer matches; review before upgrading.");
		code = code.replace(before, after);
	}
	parser ??= parserSource.then(source => transform(source.replace(/export /g, ""), { loader: "ts", target: "es2022" })).then(result => result.code);
	return code + "\n" + await parser + projection;
}
