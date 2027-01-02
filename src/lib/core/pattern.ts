/** Longer patterns are not run, and longer texts are not matched against a pattern. */
const patternLimit = 300;
const patternTextLimit = 2_000;

/** One character of a pattern, as its source text. It `repeats` if it can match in several lengths. */
type Atom = { source: string; repeats: boolean; optional: boolean };

const variantLimit = 200;
const token = /\\.|\[(?:\\.|[^\]\\])*\]|\(\?:|[\s\S]/uy;
const quantifier = /(?:[*+?]|\{\d+(?:,\d*)?\})\??/uy;

/**
 * Whether a pattern from a provider can run without a risk of extreme running time. It refuses
 * repeated groups, look-around, back references, characters outside ASCII or named by a code, and two
 * repeats that can both match the same text.
 */
export const isSafePattern = (pattern: string) => compile(pattern) !== undefined;

/** A skipped check says nothing about whether the text fits. */
export function rejectsText(pattern: string, value: string) {
	return value.length <= patternTextLimit && compile(pattern)?.test(value) === false;
}

function compile(pattern: string): RegExp | undefined {
	if (pattern.length > patternLimit || /[^ -~]|\\[cpPux]/.test(pattern)) return;
	try {
		const expression = new RegExp(pattern, "u");
		if (expand(pattern).every(hasClearRepeats)) return expression;
	} catch {
		return;
	}
}

/** Every way through a pattern's alternatives. Throws on what is never allowed. */
function expand(pattern: string): Atom[][] {
	let at = 0;
	const next = (expression: RegExp) => {
		expression.lastIndex = at;
		const found = expression.exec(pattern)?.[0] ?? "";
		at += found.length;
		return found;
	};
	const alternatives = (): Atom[][] => {
		const finished: Atom[][] = [];
		let variants: Atom[][] = [[]];
		while (at < pattern.length && pattern[at] !== ")") {
			const part = next(token);
			if (part === "|") {
				finished.push(...variants);
				variants = [[]];
				continue;
			}
			const isGroup = part.startsWith("(");
			if ((part === "(" && pattern[at] === "?") || /^\\[1-9k]$/.test(part))
				throw new Error("Not allowed");
			const inner = isGroup ? alternatives() : [[]];
			if (isGroup) next(token);
			const count = next(quantifier);
			const repeats = count !== "" && !/^\{\d+\}/.test(count);
			const optional = /^(?:[*?]|\{0)/.test(count);
			if (isGroup && count && !/^\?/.test(count)) throw new Error("Not allowed");
			const isPosition = /^(?:[\^$]|\\[bB])$/.test(part);
			if (!isGroup && !isPosition) inner[0]?.push({ source: part, repeats, optional });
			if (isGroup && optional) inner.push([]);
			variants = variants.flatMap((before) => inner.map((after) => [...before, ...after]));
			if (variants.length + finished.length > variantLimit) throw new Error("Too many variants");
		}
		return [...finished, ...variants];
	};
	return alternatives();
}

/** Between two repeats that share a character there must be one that the first cannot match. */
function hasClearRepeats(atoms: Atom[]) {
	return atoms.every((atom, at) => {
		if (!atom.repeats) return true;
		for (const next of atoms.slice(at + 1)) {
			const shared = overlap(atom, next);
			if (next.repeats && shared) return false;
			if (!next.optional && !shared) return true;
		}
		return true;
	});
}

/**
 * Whether one character fits both. Trying the first 256 is enough: a pattern in plain ASCII cannot
 * tell any later character from the ones between 128 and 255.
 */
function overlap(a: Atom, b: Atom) {
	const [left, right] = [a, b].map(({ source }) => new RegExp(`^(?:${source})$`, "u"));
	for (let code = 0; code < 256; code++) {
		const character = String.fromCharCode(code);
		if (left?.test(character) && right?.test(character)) return true;
	}
	return false;
}
