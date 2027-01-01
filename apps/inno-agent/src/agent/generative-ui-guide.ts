import type { ResolvedGenerativeUiCapabilities } from "../config.js";
import { buildGenerativeUiPromptForCapabilities, GENERATIVE_UI_CAPABILITY_PROMPTS, GENERATIVE_UI_PROMPT } from "./generative-ui-prompt.js";

export const OPENUI_SCENES = ["basic", "study", "calculator", "chart", "drawing", "html", "media", "forms", "full"] as const;
type Scene = typeof OPENUI_SCENES[number];
type Group = Exclude<Scene, "full">;
type Capability = keyof ResolvedGenerativeUiCapabilities;

const core = "Col Row Card Title Text Caption Badge Spacer";
const inputs = "Grid Slider Button Select SegmentedControl Input";
const numeric = inputs + " Math @Round @Abs @Clamp @Default @Pow @Sqrt @Each @Range";
const groups: Record<Group, string> = {
	basic: "Grid Table List ListItem Divider",
	study: "Flashcard Carousel Grid Checkbox Button Math",
	calculator: numeric + " Checkbox",
	chart: numeric + " Chart Table",
	drawing: numeric + " Chart Svg G Circle Ellipse Rect Line Path Polyline Polygon SvgText @Concat @Join",
	html: inputs,
	media: "Grid Carousel Link",
	forms: inputs + " Checkbox RadioGroup TextArea DatePicker",
};

const examples: Record<Group, string> = {
	basic: 'root = Col([Title("Water"), Text("H₂O")])',
	study: 'root = Col([Flashcard("Capital of Japan?", "Tokyo")])',
	calculator: [
		'root = Col([Title("Circle"),Slider($r,1,10,1,"Radius"),Math("A = π r^2"),Text("Area = " + @Round(area,2))])',
		"$r = 3",
		"area = 3.14159 * $r * $r",
	].join("\n"),
	chart: [
		'root = Col([Slider($rate,0,20,1,"Growth","%"),Chart("line",rows,"year",["value"])])',
		"$rate = 5",
		'rows = @Each(@Range(0,7),"k",{year:k,value:@Round(100 * @Pow(1 + $rate / 100,k),2)})',
	].join("\n"),
	// Both the curve and the iteration markers use the same domain and coordinate transform.
	drawing: [
		'root = Col([Title("Gradient descent"),Grid([controls,plot],2,260,3)])',
		"$rate = 0.25",
		"$start = 2",
		'controls = Col([Math("f(x) = x^2"),Slider($rate,0.05,0.95,0.05,"Learning rate"),Slider($start,-2,2,0.1,"Start"),Text("After 6 steps: " + @Round(xs[6],3))])',
		'xs = @Each(@Range(0,7),"k",$start * @Pow(1 - 2 * $rate,k))',
		'samples = @Each(@Range(-20,21),"i",i / 10)',
		'curve = @Join(@Each(samples,"x",(150 + 60*x) + "," + (145 - 30*x*x))," ")',
		'dots = @Each(xs,"x",Circle(150 + 60*x,145 - 30*x*x,4,"success"))',
		'base = [Line(18,145,282,145,"muted"),Line(150,10,150,155,"muted"),Polyline(curve,null,"chart1",2)]',
		'plot = Svg(@Concat(base,dots),"0 0 300 165","Steps on a parabola")',
	].join("\n"),
	html: 'root = Col([HtmlView("<canvas></canvas>", 220, "Canvas")])',
	media: 'root = Col([Image("https://example.org/image.png","Description")])',
	forms: 'root = Col([Form([Input($name,"Name"), Button("Send",@ToAssistant("Name"))])])\n$name = ""',
};

const common = [
	"If you have not yet introduced the interaction, briefly tell the user what to try in normal prose before the tool call, unless they requested only the card.",
	"Focus on one interaction unless more are requested. Adapt the example and localize labels. Submit once via render_openui({code}). Never echo code. Fix rejections at most twice.",
	"Start with root = Col([...]). One name = expression per line. Forward references allowed. Use positional arguments, null to skip, double-quoted strings, arrays and objects. Gaps use 4px units.",
	"Declare $state = default for editable inputs. Derived values use ordinary names. Use + for strings, condition ? a : b, guard divisors and indices. Every Slider must change visible output. No tool queries.",
	"For missing signatures, request just those names via openui_guide with include only.",
].join("\n");

// Extract component, function and action signatures from the same frozen SDK reference.
const signatures = new Map<string, { line: string; capability?: Capability }>();
const optional = new Map<Group, Capability>([["html", "htmlView"], ["media", "externalMedia"], ["forms", "forms"]]);
function indexSignatures(prompt: string, capability?: Capability) {
	for (const line of prompt.split("\n")) {
		const name = line.startsWith("An action wires") ? "Action" : /^(?:- )?(@?\w+)\(/.exec(line)?.[1];
		if (name) signatures.set(name, { line, capability });
	}
}
indexSignatures(GENERATIVE_UI_PROMPT);
for (const key of optional.values()) indexSignatures(GENERATIVE_UI_CAPABILITY_PROMPTS[key], key);

export function getOpenUiSymbolCapability(name: string): Capability | undefined {
	return signatures.get(name)?.capability;
}

function isGroup(name: string): name is Group {
	return Object.hasOwn(groups, name);
}

export function buildOpenUiGuide(
	capabilities: ResolvedGenerativeUiCapabilities,
	scene?: Scene,
	include: readonly string[] = [],
): string {
	if (scene === "full") return buildGenerativeUiPromptForCapabilities(capabilities);
	// A follow-up with just symbol names should never pay for the core guide again.
	const requested = [...new Set(include.map((name) => name.trim()))];
	const primary = scene ?? (requested.length ? requested.find(isGroup) : "basic");
	const selected = new Set<Group>(primary ? [primary, ...requested.filter(isGroup)] : []);

	const sections: string[] = [];
	const names = new Set<string>();
	const addenda = new Set<Capability>();
	let example = primary;
	if (primary) {
		const enabled = [...optional].filter(([, key]) => capabilities[key]).map(([name]) => name);
		sections.push(common, "Optional capabilities enabled: " + (enabled.join(", ") || "none"));
		for (const name of core.split(" ")) names.add(name);
	}
	for (const group of selected) {
		const key = optional.get(group);
		if (key && !capabilities[key]) {
			sections.push(group + " is disabled.");
			if (group === primary) example = "basic";
			continue;
		}
		if (key) addenda.add(key);
		for (const name of groups[group].split(" ")) names.add(name);
	}
	for (const name of requested) {
		if (isGroup(name)) continue;
		if (signatures.has(name)) names.add(name);
		else sections.push(/^@?\w+$/.test(name) ? "Unknown symbol: " + name : "Use exact symbol names.");
	}

	if (names.has("Svg")) sections.push("Give Svg a viewBox and label. Use one coordinate transform. Flatten dynamic shapes with @Concat(base, dots).");
	if (names.has("Button")) sections.push('Button requires an action such as @Set($x, 1) or @Reset($x).');
	if (names.has("Math")) sections.push("Double backslashes in Math strings.");
	for (const name of names) {
		const signature = signatures.get(name);
		if (!signature) throw new Error(`Missing OpenUI signature: ${name}`);
		const { capability, line } = signature;
		if (capability && addenda.has(capability)) continue;
		sections.push(capability && !capabilities[capability] ? name + " is disabled." : line);
	}
	for (const key of addenda) {
		// A combined guide needs the capability rules but only one worked example.
		sections.push(GENERATIVE_UI_CAPABILITY_PROMPTS[key].split("### Example")[0].trimEnd());
	}
	if (example) sections.push("## Example", examples[example]);
	return sections.join("\n");
}
