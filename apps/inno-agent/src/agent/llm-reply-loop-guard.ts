import type { AssistantMessageEvent } from "@earendil-works/pi-ai";

// Adapted from minimax-code's LLMReplyLoopGuard design:
// Detects degenerate reasoning (`thinking_delta`) or text (`text_delta`) loops
// during streaming so stalled generations can be aborted before hitting output
// token limits.

/** Rolling window of counted units (lines / sentences) inspected per channel. */
export const LOOP_WINDOW = 256;
/** Maximum distinct units in the window that still qualifies as a loop. */
export const LOOP_DISTINCT = 16;
/** Maximum characters accumulated in one unit before checking for run-on loops. */
const UNIT_MOST = 4096;
/** Maximum characters kept per unit key for comparison. */
const UNIT_KEPT = 256;
/** Consecutive run-on units cut at UNIT_MOST required to trip a run-on loop. */
const RUN_ON_UNITS = 3;
/** Maximum distinct tokens allowed inside a run-on loop. */
const RUN_ON_DISTINCT = 8;

export interface LLMReplyLoopTrip {
	readonly reasoning: boolean;
	/** Most-frequent repeated units (or run-on tokens), truncated to 40 chars each. */
	readonly units: readonly string[];
	readonly window: number;
	/** True when the loop had no line/sentence breaks (character-window run-on). */
	readonly runOn: boolean;
}

/** Human-readable error message reported when a streaming loop is aborted. */
export function llmReplyLoopMessage(trip: LLMReplyLoopTrip): string {
	const what = trip.reasoning ? "reasoning" : "text";
	const quoted = trip.units.slice(0, 6).map((unit) => JSON.stringify(unit));
	if (trip.units.length > 6) quoted.push("…");
	return trip.runOn
		? `The reply was stopped: the model's ${what} was stuck in a loop, its last ${trip.window} characters `
			+ `the same few words over and over without a break (${quoted.join(" ")}), and would have run on to its output limit. Ask again.`
		: `The reply was stopped: the model's ${what} was stuck in a loop, its last ${trip.window} lines and `
			+ `sentences all among the same ${trip.units.length} (${quoted.join(" ")}), and would have run on to its output limit. Ask again.`;
}

/** Inspects one assistant reply stream; create or reset per assistant message attempt. */
export class LLMReplyLoopGuard {
	private readonly think = new UnitRun();
	private readonly text = new UnitRun();
	/** Whether the reply has emitted actionable text or tool-call content. */
	spoke = false;

	feed(event: AssistantMessageEvent): LLMReplyLoopTrip | undefined {
		if (event.type === "thinking_delta") {
			const trip = this.think.add(event.delta);
			return trip ? { ...trip, reasoning: true } : undefined;
		}
		if (event.type === "text_delta") {
			if (event.delta.trim().length > 0) this.spoke = true;
			return this.text.add(event.delta);
		}
		if (event.type === "toolcall_start" || event.type === "toolcall_delta") {
			this.spoke = true;
		}
		return undefined;
	}
}

interface UnitCount {
	n: number;
	readonly text: string;
	readonly at: number;
}

const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
const WORD_CHAR = /[\p{L}\p{Nd}_]/u;
const SPACE = /\s/u;
const LETTER_OR_DIGIT = /[\p{L}\p{Nd}]/u;
const VISIBLE = /\S/u;
const UNIT_TAIL = /[.!?。！？,，;；:：…\s]+$/u;
const TOKEN = /[\p{L}\p{Nd}_]+|\p{Extended_Pictographic}/gu;
const PICTOGRAPH = /\p{Extended_Pictographic}/u;

class UnitRun {
	private cur = "";
	private stop = false;
	private lettered = false;
	private readonly ring: string[] = new Array<string>(LOOP_WINDOW);
	private n = 0;
	private readonly counts = new Map<string, UnitCount>();
	private runOn = 0;

	add(s: string): (Omit<LLMReplyLoopTrip, "reasoning"> & { reasoning: false }) | undefined {
		for (const c of s) {
			if (c === "\n" || (this.stop && SPACE.test(c))) {
				const trip = this.end();
				if (trip) return trip;
				continue;
			}
			this.cur += c;
			if (c === "." || c === "!" || c === "?") {
				this.stop = this.lettered;
			} else if (c === "。" || c === "！" || c === "？") {
				const trip = this.end();
				if (trip) return trip;
				continue;
			} else {
				this.stop = false;
				this.lettered = this.lettered || LETTER.test(c);
			}
			if (this.cur.length >= UNIT_MOST) {
				const words = runOnWords(this.cur);
				if (words) {
					this.runOn += 1;
					if (this.runOn >= RUN_ON_UNITS) {
						return { reasoning: false, units: words, window: this.runOn * UNIT_MOST, runOn: true };
					}
				} else {
					this.runOn = 0;
				}
				const trip = this.end();
				if (trip) return trip;
			}
		}
		return undefined;
	}

	private end(): (Omit<LLMReplyLoopTrip, "reasoning"> & { reasoning: false }) | undefined {
		const raw = this.cur;
		if (raw.length < UNIT_MOST) {
			if (raw.length < UNIT_MOST / 8 || !runOnWords(raw)) this.runOn = 0;
		}
		this.cur = "";
		this.stop = false;
		this.lettered = false;
		const key = unitKey(raw);
		if (key === undefined) return undefined;
		const slot = this.n % LOOP_WINDOW;
		if (this.n >= LOOP_WINDOW) {
			const old = this.ring[slot];
			const count = old === undefined ? undefined : this.counts.get(old);
			if (count && old !== undefined) {
				count.n -= 1;
				if (count.n === 0) this.counts.delete(old);
			}
		}
		this.ring[slot] = key;
		let count = this.counts.get(key);
		if (!count) {
			const trimmed = raw.trim();
			const chars = Array.from(trimmed);
			count = {
				n: 0,
				text: chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : trimmed,
				at: this.n,
			};
			this.counts.set(key, count);
		}
		count.n += 1;
		this.n += 1;
		if (this.n < LOOP_WINDOW || this.counts.size > LOOP_DISTINCT) return undefined;
		const all = [...this.counts.values()].sort((a, b) => b.n - a.n || a.at - b.at);
		return {
			reasoning: false,
			units: all.map((entry) => entry.text),
			window: LOOP_WINDOW,
			runOn: false,
		};
	}
}

/**
 * Determine whether an unbroken run of text consists of the same few words,
 * emoji, or repeated punctuation marks.
 */
export function runOnWords(s: string): string[] | undefined {
	const worded = hasWordOrEmoji(s);
	if (!worded && (LETTER_OR_DIGIT.test(s) || !VISIBLE.test(s))) return undefined;
	for (let p = 1; p <= 64 && 4 * p <= s.length; p += 1) {
		let i = p;
		while (i < s.length && s[i] === s[i - p]) i += 1;
		if (i === s.length) return [s.slice(0, Math.min(3 * p, s.length)).trim()];
	}
	if (!worded) return undefined;
	const counts = new Map<string, number>();
	let words = 0;
	for (const [word] of s.toLowerCase().matchAll(TOKEN)) {
		words += 1;
		counts.set(word, (counts.get(word) ?? 0) + 1);
		if (counts.size > RUN_ON_DISTINCT) return undefined;
	}
	if (words * 32 < s.length) return undefined;
	return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([word]) => word);
}

function unitKey(raw: string): string | undefined {
	const s = raw.trim().replace(UNIT_TAIL, "");
	if (!hasWordOrEmoji(s)) return undefined;
	const lower = s.toLowerCase();
	return lower.length > UNIT_KEPT ? lower.slice(0, UNIT_KEPT) : lower;
}

function hasWordOrEmoji(s: string): boolean {
	return hasWord(s) || PICTOGRAPH.test(s);
}

function hasWord(s: string): boolean {
	let letters = false;
	let digits = false;
	for (const c of `${s} `) {
		if (WORD_CHAR.test(c)) {
			letters = letters || LETTER.test(c);
			digits = digits || DIGIT.test(c);
			continue;
		}
		if (letters && !digits) return true;
		letters = false;
		digits = false;
	}
	return false;
}
