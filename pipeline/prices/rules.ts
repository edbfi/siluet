import type { Json } from "../../src/lib/core/json";
import type { PriceRule } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { findOption } from "../schema";
import type { Corrections } from "../source";

export type Condition = { on: PriceRule; equals: Json };

/** A rule that gives no price once any of these options is set. */
export function unlessSet(paths: string[][], price: PriceRule): PriceRule {
	if (!paths.length) return price;
	const on: PriceRule = { kind: "quantity", name: "present", paths };
	return { kind: "table", rows: [{ when: [{ on, equals: false }], price }] };
}

/** A rule that gives no price once an option is set to anything but this value. */
export function onlyWith(
	path: string[],
	option: JsonSchema,
	value: Json,
	price: PriceRule,
): PriceRule {
	const isValue = { on: { kind: "field", path } as PriceRule, equals: value };
	const given: PriceRule = { kind: "table", rows: [{ when: [isValue], price }] };
	if (option.default !== undefined) return given;
	const on: PriceRule = { kind: "quantity", name: "present", paths: [path] };
	return {
		kind: "table",
		rows: [
			{ when: [{ on, equals: false }], price },
			{ when: [{ on, equals: true }], price: given },
		],
	};
}

/** Whether the prompt of a model can hold flags, by its description or a reviewed statement. */
export const acceptsFlags = (
	{ id, operation, input }: { id: string; operation?: string; input: JsonSchema },
	{ promptFlags = {} }: Corrections,
) =>
	[id, operation ?? ""].some((name) => Object.hasOwn(promptFlags, name)) ||
	/\bflags?\b/i.test(findOption(input, ["prompt"])?.description ?? "");

/** Flags that make a request run several times. */
const repeats = ["repeat", "r"];

/**
 * A prompt flag can repeat the work or change a priced option. A speed that the request states
 * overrules a speed flag only where the provider says so.
 */
export function unlessFlagged(
	price: PriceRule,
	used: Set<string>,
	schema: JsonSchema,
	isFlagged: boolean,
	unpricedFlags: string[] = [],
): PriceRule {
	if (!isFlagged && !unpricedFlags.length) return price;
	const { enum: listed = [], "x-suggestions": suggested = [] } = used.has("speed")
		? (findOption(schema, ["speed"]) ?? {})
		: {};
	const speeds = [...listed, ...suggested].map((value) => String(value).toLowerCase());
	const always = [...repeats, ...unpricedFlags.map((flag) => flag.toLowerCase())];
	const without = (flags: string[]) => ({
		on: { kind: "flagged", paths: [["prompt"]], flags: [...new Set(flags)] } as PriceRule,
		equals: false,
	});
	const all = { when: [without([...speeds, ...always])], price };
	const { description = "" } = findOption(schema, ["prompt"]) ?? {};
	if (!speeds.length || !/\bfields? takes? precedence\b/i.test(description))
		return { kind: "table", rows: [all] };
	const states = (equals: boolean) => ({
		on: { kind: "quantity", name: "present", paths: [["speed"]] } as PriceRule,
		equals,
	});
	return {
		kind: "table",
		rows: [
			{ when: [states(true), without(always)], price },
			{ when: [states(false), ...all.when], price },
		],
	};
}
