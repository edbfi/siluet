import type { Json } from "../../src/lib/core/json";
import type { JsonSchema, SchemaType } from "../../src/lib/core/schema";
import { type HtmlNode, hasClass, textOf } from "./html";

const isField = (node: HtmlNode) => hasClass(node, "docs-field");
const code = "`[^`\n]+`";
const separator = "(?:\\s*(?:,|/|·|、)\\s*(?:and |or )?|\\s+(?:and|or)\\s+)";
const codeRun = `${code}(?:${separator}${code})*`;

/** The text of a field with code in backticks and lists as `- ` lines. Nested fields are left out. */
export function prose(node: HtmlNode): string {
	return lines(node, 0)
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{2,}/g, "\n")
		.trim();
}

function lines(node: HtmlNode | string, depth: number): string {
	if (typeof node === "string") return node.replace(/\s+/g, " ");
	if (isField(node) || node.tag === "summary") return "";
	if (node.tag === "pre") return `\n${textOf(node).trim()}\n`;
	if (node.tag === "code") return `\`${textOf(node)}\``;
	const deeper = node.tag === "ul" || node.tag === "ol" ? depth + 1 : depth;
	const inner = node.children.map((child) => lines(child, deeper)).join("");
	if (node.tag === "li") return `\n${"  ".repeat(depth - 1)}- ${inner.trim()}`;
	if (node.tag === "td" || node.tag === "th") return `${inner.trim()} | `;
	if (node.tag === "tr") return `\n| ${inner.trim()}`;
	return ["p", "div", "ul", "ol", "table", "br"].includes(node.tag) ? `\n${inner}\n` : inner;
}

export const codes = (text: string) =>
	[...text.matchAll(/`([^`\n]+)`/g)].map(([, value = ""]) => value.replace(/^"(.*)"$/, "$1"));

/**
 * The part of a field's text that applies to one model. A list entry or sentence that starts with
 * model IDs applies only to those models, together with the entries below it.
 */
export function textFor(text: string, id: string, ids: string[]): { own: string; shared: string } {
	const own: string[] = [];
	const shared: string[] = [];
	const lead = new RegExp(`^(${codeRun})\\s*(?::|$|(?=[a-z(]))`);
	const namedIn = (part: string) => {
		const found = lead.exec(part);
		const named = codes(found?.[1] ?? "");
		return found && named.length && named.every((name) => ids.includes(name))
			? { applies: named.includes(id), rest: part.slice(found[0].length) }
			: undefined;
	};
	let scope: { indent: number; applies: boolean } | undefined;
	for (const line of text.split("\n")) {
		const [, spaces = "", item] = /^( *)- (.*)$/.exec(line) ?? [];
		if (item === undefined || (scope && spaces.length <= scope.indent)) scope = undefined;
		const named = item === undefined ? undefined : namedIn(item);
		if (named) {
			scope = { indent: spaces.length, applies: named.applies };
			if (named.applies) own.push(named.rest);
		} else if (scope) {
			if (scope.applies) own.push(line);
		} else if (item !== undefined) {
			if (!isRuledOut(line, id, ids)) shared.push(line);
		} else {
			const rest = line.split(/(?<=[.;])\s+/).filter((sentence) => {
				const about = namedIn(sentence);
				if (about?.applies) own.push(about.rest);
				return !about;
			});
			shared.push(rest.join(" "));
		}
	}
	return { own: own.join("\n"), shared: shared.join("\n") };
}

/** Whether a list entry says that this model lacks it, or that only another model has it. */
function isRuledOut(entry: string, id: string, ids: string[]) {
	const only = new RegExp(`(?:only (?:by|on|for|with)|(?=${code}[^.;]* only))[^.;]*`).exec(
		entry,
	)?.[0];
	const without = /not (?:supported|available) (?:by|on|for)[^.;]*/.exec(entry)?.[0];
	const named = codes(only ?? "").filter((name) => ids.includes(name));
	return (named.length > 0 && !named.includes(id)) || codes(without ?? "").includes(id);
}

const refusal =
	/not supported|unsupported|not support|reject|not accept|returns? (?:an? )?(?:HTTP )?`?400|cannot|not (?:available|allowed|applicable|used)|forbid|do not|don't|never|instead of|incompatible|disallow/i;
const alias = /\balias|compatib|also accept|(?:is|are) accepted/i;
const offer =
	/(?::|[(]|\b(?:values|options|ratios|formats|tiers|roles|levels|supported|supports?|accepts?|one of|either|use|only)\b[^`.;]{0,40})\s*$/i;

/** Values that a text offers, in order. They are suggestions, since prose is not a complete list. */
export function offeredValues(
	text: string,
	type: "string" | "integer",
	ignore: Set<string>,
): Json[] {
	const found = findValues(text);
	if (type === "integer") {
		const numbers = found.filter((value) => /^-?\d+$/.test(value)).map(Number);
		return [...new Set([...offeredRange(text), ...numbers])].sort((a, b) => a - b);
	}
	const values = [...new Set(found)].filter(
		(value) =>
			value.length <= 40 &&
			/^[\w-][\w:.+*/-]*(?: [\w.]+)?$/.test(value) &&
			!ignore.has(value) &&
			!/^(?:WIDTH|WxH|image_urls$|true$|false$|null$)/.test(value),
	);
	const named = values.filter((value) => !/^-?\d+$/.test(value));
	return named.length ? named : values;
}

/** Code values from the clearest place that has any: lists and offers, then explanations, then others. */
function findValues(text: string): string[] {
	const listed: string[] = [];
	const leads: string[] = [];
	const others: string[] = [];
	const entry = new RegExp(`^\\s*(?:- |\\| )(${codeRun})\\s*(?:[:,(|]|$)`);
	const noted = `${code}(?: \\([^)\`]*\\))?`;
	const run = new RegExp(`${noted}(?:${separator}${noted})+`, "g");
	for (const line of text.split("\n")) {
		const lead = entry.exec(line)?.[1];
		if (lead) {
			listed.push(...codes(lead));
			continue;
		}
		for (const sentence of line.replace(/^\s*- /, "").split(/(?<=[.;])\s+/)) {
			const plain = withoutAsides(sentence);
			if (refusal.test(plain)) continue;
			const start = new RegExp(`^${code}(?=[ :,]|$)`).exec(plain)?.[0];
			if (start) leads.push(...codes(start));
			for (const match of plain.matchAll(run)) {
				const values = codes(match[0]);
				const areNames = values.some((value) => /[a-z]_[a-z]|\w\.[a-z]/.test(value));
				if (areNames && alias.test(plain)) continue;
				const before = plain.slice(0, match.index);
				(offer.test(before) || !before ? listed : others).push(...values);
			}
			const explained = [...plain.matchAll(/`([^`]+)` (?:for|means|selects|uses|generates)\b/g)];
			if (explained.length > 1) listed.push(...explained.map(([, value = ""]) => value));
			const only = onlyValue.exec(plain) ?? /^`([^`]+)` only/.exec(plain);
			if (only) listed.push(...codes(`\`${only[1]}\``));
			if (/`"?auto"?`/.test(plain)) others.unshift("auto");
		}
	}
	if (!listed.length) return leads.length > 1 ? leads : others;
	return others.includes("auto") ? [...listed, "auto"] : listed;
}

const onlyValue =
	/(?:fixed(?: at| to| as)?|only|must be|always(?: uses?)?|supports?|supported(?: values?)?:?|set|use) `([^`]+)`/i;

/** Drops notes about defaults, exceptions and a fixed value, and turns "(or `b`)" into one more value. */
function withoutAsides(sentence: string) {
	return sentence
		.replace(/ \(or ((?:`[^`]+`[, ]*)+)\)/g, ", $1")
		.replace(/ \(default[^)]*\)/g, "")
		.replace(/(\bfixed (?:at|to|as) `[^`]+`) \([^)]*\)/gi, "$1")
		.replace(/\([^)]*\)/g, (aside) => (refusal.test(aside) || alias.test(aside) ? "" : aside))
		.replace(new RegExp(`between ${code} and ${code}`, "g"), "")
		.trim();
}

/** Whole numbers in the first stated range, when they are few enough to choose from. */
function offeredRange(text: string): number[] {
	const plain = text.replaceAll("`", "");
	const range =
		/(?<![\d.:/x*-])(-?\d+)\s?(?:-|–|~|to|through)\s?(\d+)(?!\.?\d|[:/x*%]|\s?(?:px|MB|frames?|clips?|characters|reference))/i.exec(
			plain,
		) ?? /\[(\d+), ?(\d+)\]/.exec(plain);
	const from = Number(range?.[1]);
	const to = Number(range?.[2]);
	if (!range || from < 0 || to <= from || to - from > 60) return /`-1`/.test(text) ? [-1] : [];
	const values = Array.from({ length: to - from + 1 }, (_, at) => from + at);
	return /`-1`/.test(text) ? [-1, ...values] : values;
}

/** The value that a text marks as its default. */
export function markedDefault(text: string): string | undefined {
	return (/default(?:s to)?:? `([^`]+)`/.exec(text) ?? /`([^`]+)` \(default/.exec(text))?.[1];
}

/** The one value that a text marks as its default, wherever it applies. */
export function onlyMark(text: string): string | undefined {
	const marks = text.matchAll(/`([^`]+)` \(default(?:[,;)]|:)|\(default `([^`]+)`\)/g);
	const values = new Set([...marks].map(([, before, inside]) => before ?? inside));
	return values.size === 1 ? [...values][0] : undefined;
}

/**
 * Names and suggested values of the keys in a list of objects that a text only describes, such as
 * "Each item contains `url` and `role`".
 */
export function describedKeys(
	name: string,
	text: string,
	samples: Json[],
): Record<string, JsonSchema> {
	const keys: Record<string, JsonSchema> = {};
	const add = (name: string, values: Json[] = []) => {
		if (!/^[a-z]\w*$/i.test(name)) return;
		keys[name] ??= { type: "string" };
		const known = keys[name]["x-suggestions"] ?? [];
		const all = [...new Set([...known, ...values])].filter((value) => value !== name);
		if (all.length) keys[name]["x-suggestions"] = all;
	};
	for (const sample of samples)
		if (typeof sample === "object" && sample && !Array.isArray(sample))
			for (const [name, value] of Object.entries(sample)) {
				add(name, /^(?:type|role|mode)$/.test(name) ? [value] : []);
				if (keys[name] && typeof value !== "string" && value !== null)
					keys[name] = { type: Array.isArray(value) ? "array" : (typeof value as SchemaType) };
			}
	const intro =
		/each (?:item|object|element|entry)[^.\n]*?(?:contains?|has|uses?|extracts|must contain)([^\n]*)/i.exec(
			text,
		);
	if (intro) {
		const typed = (intro[1] ?? "").matchAll(/`(\w+)` \((integer|number|boolean)\b/g);
		for (const [, name = "", type] of typed) keys[name] = { type: type as SchemaType };
		const sentence =
			(intro[1] ?? "").replace(/\([^)]*\)/g, "").split(/\.\s|, for example/)[0] ?? "";
		for (const [, lead, name = ""] of sentence.matchAll(/(\brole )?`([^`]+)`/g))
			if (lead) add("role", [name]);
			else add(name);
		for (const [, name = "", rest = ""] of text.matchAll(/^\s*- `([a-z_]+)`:(.*)$/gm)) {
			const values = /role/.test(name) ? codes(rest) : [];
			if (!/_(?:frame|image|video|audio)$|^reference$|^keyframe$/.test(name)) add(name, values);
		}
	}
	const listed = /supported keys include (.*)/i.exec(text)?.[1]?.replace(/\([^)]*\)/g, "");
	for (const key of codes(listed?.split(/\.\s/)[0] ?? "")) keys[key] ??= {};
	// The provider writes every such list the same way, even where a page leaves that out.
	if (name.endsWith("_with_roles")) for (const key of ["url", "role"]) add(key);
	const role = keys.role;
	if (role) {
		const roles = codes(text).filter((value) =>
			/^(?:first|last|middle|end)_frame$|^(?:reference|base|feature)(?:_(?:image|video|audio))?$|^keyframe$/.test(
				value,
			),
		);
		const values = [...new Set([...(role["x-suggestions"] ?? []), ...roles])];
		if (values.length) role["x-suggestions"] = values;
	}
	return keys;
}
