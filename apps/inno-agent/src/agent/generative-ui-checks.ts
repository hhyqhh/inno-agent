import { evaluate, isElementNode, type ASTNode, type ParseResult } from "@openuidev/lang-core";

function record(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function emptyContent(value: unknown): boolean {
	if (Array.isArray(value)) return value.every(emptyContent);
	if (typeof value === "string") return !value.trim();
	if (isElementNode(value)) {
		if (["Col", "Row", "Card", "Grid", "Box", "Carousel"].includes(value.typeName)) return emptyContent(value.props.children);
		if (["Text", "Title", "Caption", "Markdown"].includes(value.typeName)) return emptyContent(value.props.text);
		if (value.typeName === "Spacer" || value.typeName === "Divider") return true;
	}
	return value == null;
}

export type OpenUiSample = { name: string; value: number };
type Report = (message: string) => void;

export function checkComponent(
	name: string,
	props: Record<string, unknown>,
	insideForm: boolean,
	result: ParseResult,
	samples: OpenUiSample[],
	report: Report,
) {
	if (name === "Slider") {
		const { value, min, max, step } = props;
		if (typeof min === "number" && typeof max === "number" && min >= max) report("Slider requires min < max.");
		if (typeof step === "number" && step <= 0) report("Slider step must be positive.");
		if (insideForm) return;
		if (!record(value) || value.k !== "StateRef" || typeof value.n !== "string") {
			report("Slider outside Form needs a declared numeric $variable as its first argument.");
			return;
		}
		const initial = result.stateDeclarations[value.n];
		if (typeof initial !== "number" || !Number.isFinite(initial)) {
			report(`Slider needs a numeric default for ${value.n}.`);
		} else if (typeof min === "number" && typeof max === "number") {
			if (initial < min || initial > max) report(`Slider default for ${value.n} is outside its range.`);
			for (const limit of [min, max]) {
				if (limit !== initial) samples.push({ name: value.n, value: limit });
			}
		}
	}
	if (name === "Button" && !insideForm && props.action == null) report("Button outside Form needs an action such as @Reset($x).");
	if (name === "Chart" && Array.isArray(props.data)) {
		const rows = props.data;
		if (!rows.length) report("Chart needs at least one data row.");
		const x = props.x;
		if (typeof x === "string" && rows.length && !rows.some((row) => record(row) && Object.hasOwn(row, x))) {
			report("Chart x key is missing from the data.");
		}
		if (Array.isArray(props.series)) {
			for (const series of props.series) {
				// Dynamic series values remain expressions until the SDK evaluates them.
				if (typeof series === "string" && !rows.some((row) => record(row) && (typeof row[series] === "number" || record(row[series])))) {
					report("Chart series must name a numeric field in the data.");
				}
			}
		}
	}
}

// Probe only arithmetic on known scalar values. Unknown functions, template
// bindings and actions cannot be safely simulated on the server. Skip them
// rather than treating an unresolved operand as zero.
function probe(node: unknown, sample: OpenUiSample | undefined, result: ParseResult, report: Report) {
	const seen = new Map<object, unknown>();
	const context = {
		getState: (name: string) => sample?.name === name ? sample.value : result.stateDeclarations[name],
		resolveRef: () => undefined,
	};
	const visit = (value: unknown): unknown => {
		if (Array.isArray(value)) {
			for (const child of value) visit(child);
			return;
		}
		if (!record(value)) return;
		if (seen.has(value)) return seen.get(value);
		seen.set(value, undefined);
		if (isElementNode(value)) {
			for (const entry of Object.values(value.props)) visit(entry);
			return;
		}
		if (typeof value.k !== "string") {
			for (const item of Object.values(value)) visit(item);
			return;
		}
		const expr = value as ASTNode;
		let resolved: unknown;
		switch (expr.k) {
			case "Num":
			case "Str":
			case "Bool":
				resolved = expr.v;
				break;
			case "StateRef":
				resolved = context.getState(expr.n);
				break;
			case "BinOp": {
				const left = visit(expr.left);
				if (expr.op === "&&" || expr.op === "||") {
					if (left === undefined) return;
					if (expr.op === "&&" ? !left : left) return left;
				}
				const right = visit(expr.right);
				if (right === undefined) return;
				if ((expr.op === "/" || expr.op === "%") && right === 0) {
					report("Division by zero. Guard the divisor with a conditional.");
					return;
				}
				if (left !== undefined) resolved = evaluate(expr, context);
				break;
			}
			case "UnaryOp":
				if (visit(expr.operand) !== undefined) resolved = evaluate(expr, context);
				break;
			case "Ternary": {
				const cond = visit(expr.cond);
				if (cond !== undefined) resolved = visit(cond ? expr.then : expr.else);
				break;
			}
			case "Index": {
				const index = visit(expr.index);
				if (expr.obj.k === "Arr" && typeof index === "number" && (!Number.isInteger(index) || index < 0 || index >= expr.obj.els.length)) {
					report("Array index out of range. Check the list length before indexing.");
				}
				visit(expr.obj);
				break;
			}
			case "Comp":
				// A missing item with an explicit fallback is intentional.
				if (expr.name === "Default" && expr.args[0]?.k === "Index" && expr.args.length > 1) {
					visit(expr.args[1]);
				} else {
					visit(expr.args);
				}
				break;
			case "Arr":
				visit(expr.els);
				break;
			case "Obj":
				for (const [, item] of expr.entries) visit(item);
				break;
			case "Member":
				visit(expr.obj);
				break;
		}
		if (typeof resolved === "number" && !Number.isFinite(resolved)) report("Expression produces a non-finite number.");
		seen.set(value, resolved);
		return resolved;
	};
	visit(node);
}

export function checkProgram(result: ParseResult, samples: OpenUiSample[], report: Report) {
	if (result.root?.typeName !== "Col") report("The root component must be Col.");
	else if (!result.meta.errors.length && !result.meta.unresolved.length && emptyContent(result.root)) {
		report("Empty card. Include visible content in root.");
	}
	probe(result.root, undefined, result, report);
	// Bound validation cost for model-generated programs with many controls.
	for (const sample of samples.slice(0, 24)) {
		probe(result.root, sample, result, (message) => report(`${sample.name} = ${sample.value}: ${message}`));
	}
}
