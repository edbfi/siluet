import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { ModelSpec } from "../../src/lib/core/model";
import type { Price, PriceRule } from "../../src/lib/core/price";
import type { JsonSchema } from "../../src/lib/core/schema";
import { asObject, type Media, mediaPaths, options } from "../schema";
import type { DocPagesSource, Get, Note } from "../source";
import { findOption, unlessSet } from "./formula";

type PriceList = {
	notes: Note[];
	/**
	 * Adds the price of a model and reports where the list and its page differ. The list has one
	 * price for each ID, so an ID with several operations gets no total.
	 */
	apply(spec: ModelSpec, hasOneOperation: boolean, notes: Note[]): void;
};

const pageLimit = 30;

/** Both lists are optional. A build without them only lacks prices. */
export async function readPriceList(
	{ account, public: open }: DocPagesSource["prices"],
	get: Get,
	readAt: string,
	token?: string,
): Promise<PriceList> {
	const notes: Note[] = [];
	const attempt = async <T>(url: string, work: () => Promise<T>) =>
		work().catch((error: Error) => {
			notes.push({ about: "price", subject: url, text: error.message, urgent: true });
			return undefined;
		});
	const full = token ? await attempt(account, () => readAccount(account, get, token)) : undefined;
	const examples = await attempt(open, () => readPublic(open, get));
	return {
		notes,
		apply(spec, hasOneOperation, found) {
			const listed = examples?.get(spec.id);
			const rows = full?.prices.get(spec.id);
			const price =
				(rows && accountPrice(rows, spec.input, readAt, full?.region ?? "")) ??
				(listed && examplePrice(listed, spec.input, readAt));
			if (price) {
				if (!hasOneOperation) delete price.rule;
				spec.price = price;
			}
			if (listed) compareOptions(listed, spec, found);
		},
	};
}

async function readAccount(url: string, get: Get, token: string) {
	const prices = new Map<string, JsonObject[]>();
	let region = "";
	let cursor: string | undefined;
	for (let page = 0; page < pageLimit; page++) {
		const address = new URL(url);
		if (cursor) address.searchParams.set("cursor", cursor);
		const { data } = asObject(JSON.parse(await get(address.href, { token })));
		const { items, meta, next_cursor } = asObject(data);
		const { currency, region: named } = asObject(meta);
		if (!Array.isArray(items) || currency !== "USD")
			throw new Error("The price list has a different layout.");
		region = String(named);
		for (const item of items.filter(isObject))
			if (typeof item.id === "string" && Array.isArray(item.prices))
				prices.set(item.id, item.prices.filter(isObject));
		if (typeof next_cursor !== "string" || !next_cursor) return { prices, region };
		cursor = next_cursor;
	}
	throw new Error("The price list has too many pages.");
}

/** Keys of a price that are understood. Any other set key means no total. */
const known = ["group", "conditions", "charge_type", "price_basis", "unit", "unit_price"];
const extras = [
	"input_unit_price",
	"input_image_unit_price",
	"free_input_image_count",
	"minimum_charge_usd",
];

/** Builds a rule from full price tables. Each price holds under conditions on the request. */
export function accountPrice(
	all: JsonObject[],
	schema: JsonSchema,
	readAt: string,
	region: string,
): Price | undefined {
	const group = "default";
	const prices = all.filter((price) => price.group === group);
	if (!prices.length) return;
	const text = [
		`List price for region ${region}, price group ${group}:`,
		...prices.map((price) => {
			const when = Object.entries(asObject(price.conditions)).map(
				([name, value]) => `${name} ${value}`,
			);
			return `$${price.unit_price} per ${price.unit}${when.length ? ` with ${when.join(", ")}` : ""}`;
		}),
	].join("\n");
	const base: Price = { currency: "USD", basis: "list", text: text.slice(0, 3_000), readAt };
	const rows = prices.map((price) => {
		const total = accountTotal(price, schema);
		const when = Object.entries(asObject(price.conditions)).map(([name, value]) =>
			condition(name, value, schema),
		);
		// Seconds of attached clips have a rate of their own, whose rounding is not stated.
		const clips = price.input_unit_price
			? [...mediaPaths(schema, "video"), ...mediaPaths(schema, "audio")]
			: [];
		return total && { when, price: unlessSet([...clips, ...mediaPaths(schema, "unclear")], total) };
	});
	// One price that is not understood could be the one that applies.
	return rows.every((row) => row !== undefined) ? { ...base, rule: { kind: "table", rows } } : base;
}

function accountTotal(price: JsonObject, schema: JsonSchema): PriceRule | undefined {
	for (const [name, value] of Object.entries(price))
		if (
			value !== null &&
			value !== 0 &&
			value !== "0" &&
			!known.includes(name) &&
			!extras.includes(name)
		)
			return;
	const unit = amount(price.unit_price);
	if (unit === undefined) return;
	const basis = `${price.charge_type} ${price.price_basis} ${price.unit}`;
	const times = (name: string, fallback?: Json): PriceRule => ({
		kind: "product",
		of: [{ kind: "number", value: unit }, field([name], fallback)],
	});
	const length = ["duration", "seconds"].find((name) => findOption(schema, [name]));
	let total: PriceRule | undefined;
	if (basis === "per_request request request") total = { kind: "number", value: unit };
	if (basis === "per_image results image")
		total = findOption(schema, ["n"]) ? times("n", 1) : { kind: "number", value: unit };
	if (basis === "per_second output_seconds second" && length) total = times(length);
	const perInput = amount(price.input_image_unit_price ?? 0);
	const free = amount(price.free_input_image_count ?? 0);
	const least = amount(price.minimum_charge_usd ?? 0);
	if (!total || perInput === undefined || free === undefined || least === undefined) return;
	if (perInput) {
		const count: PriceRule = {
			kind: "quantity",
			name: "count",
			paths: mediaPaths(schema, "image"),
		};
		const paid: PriceRule = {
			kind: "max",
			of: [
				{ kind: "number", value: 0 },
				{ kind: "difference", left: count, right: { kind: "number", value: free } },
			],
		};
		total = {
			kind: "sum",
			of: [total, { kind: "product", of: [paid, { kind: "number", value: perInput }] }],
		};
	}
	return least ? { kind: "max", of: [total, { kind: "number", value: least }] } : total;
}

function amount(value: Json | undefined) {
	const number = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof number === "number" && Number.isFinite(number) && number >= 0 ? number : undefined;
}

const field = (path: string[], fallback?: Json): PriceRule => ({
	kind: "field",
	path,
	...(fallback === undefined ? {} : { fallback }),
});

type Condition = { on: PriceRule; equals: Json };

/** A condition on the option of that name. One that names no option can never be known to hold. */
function condition(name: string, value: Json, schema: JsonSchema): Condition {
	const attached = /^has_(image|video|audio)_input$/.exec(name)?.[1] as Media | undefined;
	if (attached && typeof value === "boolean")
		return {
			on: { kind: "quantity", name: "present", paths: mediaPaths(schema, attached) },
			equals: value,
		};
	const counted = /^input_(image|video|audio)_count$/.exec(name)?.[1] as Media | undefined;
	if (counted && typeof value === "number")
		return {
			on: { kind: "quantity", name: "count", paths: mediaPaths(schema, counted) },
			equals: value,
		};
	const wanted = name === "duration" && !findOption(schema, [name]) ? "seconds" : name;
	const [path, option] = options(schema).find(([at]) => at.at(-1) === wanted && at.length <= 2) ?? [
		[name],
	];
	return { on: field(path), equals: option ? asOffered(value, option) : value };
}

/** Writes a value from the price list the way the page writes it, such as `5s` as 5. */
function asOffered(value: Json, option: JsonSchema): Json {
	if (option.type === "integer" || option.type === "number") {
		const number = typeof value === "string" ? Number(value.replace(/s$/, "")) : value;
		return typeof number === "number" && Number.isFinite(number) ? number : value;
	}
	const offered = [
		...(option.enum ?? []),
		...(option["x-suggestions"] ?? []),
		option.default ?? value,
	];
	return (
		offered.find((choice) => String(choice).toLowerCase() === String(value).toLowerCase()) ?? value
	);
}

async function readPublic(url: string, get: Get) {
	const { data } = asObject(JSON.parse(await get(url)));
	if (!Array.isArray(data)) throw new Error("The public price list has a different layout.");
	return new Map(data.filter(isObject).map((entry) => [String(entry.model_name), entry]));
}

/** The list's one example price, which holds only for exactly the options it was quoted for. */
export function examplePrice(
	entry: JsonObject,
	schema: JsonSchema,
	readAt: string,
): Price | undefined {
	const { params, quote: raw } = asObject(entry.default_quote);
	const quote = asObject(raw);
	const { charge_type, estimated_price, display_price } = quote;
	if (typeof display_price !== "string") return;
	const quoted = asObject(params);
	const settings = Object.entries(quoted).map(([name, value]) => `${name} ${value}`);
	const price: Price = {
		currency: "USD",
		basis: "list",
		text: `List price for region ${entry.region}, price group default: ${display_price}${
			settings.length ? ` with ${settings.join(", ")}` : ""
		}`,
		readAt,
	};
	const total = amount(estimated_price);
	const isPlain = ["per_request", "per_image", "per_second"].includes(String(charge_type));
	const hasAddons = Array.isArray(entry.addons) && entry.addons.length > 0;
	if (!total || !isPlain || hasAddons || !isObject(entry.param_schema)) return price;
	// Without a length, the example is the price of one second.
	if (charge_type === "per_second" && !["duration", "seconds"].some((name) => name in quoted))
		return price;
	const when: Condition[] = [];
	for (const [name, details] of Object.entries(asObject(entry.param_schema))) {
		const { affects, default: usual } = asObject(details);
		if (!Array.isArray(affects) || !affects.includes("pricing")) continue;
		if (Object.hasOwn(quoted, name)) when.push(condition(name, quoted[name] ?? null, schema));
		else {
			const option = options(schema).find(([path]) => path.at(-1) === name)?.[0];
			// The quote is for a request without this option.
			if (usual !== null || !option) return price;
			when.push({ on: { kind: "quantity", name: "present", paths: [option] }, equals: false });
		}
	}
	const { n } = schema.properties ?? {};
	if (n && !when.some(({ on }) => on.kind === "field" && on.path[0] === "n"))
		when.push({ on: field(["n"], 1), equals: 1 });
	// The quote is for a request without files, which have rates of their own on some models.
	const kinds: (Media | "unclear")[] = ["unclear"];
	for (const kind of ["video", "audio"] as const)
		if (!Object.hasOwn(quoted, `has_${kind}_input`)) kinds.push(kind);
	if (entry.input_image_price || quote.input_image_unit_price) kinds.push("image");
	const files = kinds.flatMap((kind) => mediaPaths(schema, kind));
	return {
		...price,
		rule: {
			kind: "table",
			rows: [{ when, price: unlessSet(files, { kind: "number", value: total }) }],
		},
	};
}

/** Reports values that only one of the page and the price list offers. */
function compareOptions(entry: JsonObject, spec: ModelSpec, notes: Note[]) {
	for (const [name, details] of Object.entries(asObject(entry.param_schema))) {
		const { values } = asObject(details);
		const option = options(spec.input).find(([path]) => path.at(-1) === name)?.[1];
		const offered = option?.enum ?? option?.["x-suggestions"];
		if (!Array.isArray(values) || !option || !offered) continue;
		const missing = values.filter((value) => {
			const written = asOffered(value, option);
			return !offered.some((choice) => String(choice) === String(written));
		});
		if (missing.length)
			notes.push({
				about: "option",
				subject: spec.id,
				text: `Only the price list offers ${name} ${missing.join(", ")}.`,
			});
	}
}
