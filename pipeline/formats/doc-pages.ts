import { isObject, type Json, type JsonObject } from "../../src/lib/core/json";
import type { ModelKey, ModelSpec, OutputKind } from "../../src/lib/core/model";
import type { Price } from "../../src/lib/core/price";
import type { JsonSchema, SchemaType } from "../../src/lib/core/schema";
import { validate } from "../../src/lib/core/validate";
import { readPrices } from "../prices/price-list";
import type { Draft, Reading } from "../read";
import { cleanSchema, mergeSchemas, onlyInExample } from "../schema";
import type { Corrections, DocPagesSource, Get, Note, Source } from "../source";
import { type Field, type Page, readPage } from "./doc-page";
import { links, tableCodes } from "./markdown";
import { codes, describedKeys, markedDefault, offeredValues, onlyMark, textFor } from "./prose";

type Context = { source: Source & DocPagesSource; corrections: Corrections; readAt: string };
type AddNote = (about: Note["about"], subject: string, text: string, urgent?: true) => void;

/** Reads every reference page in the provider's index and builds one model per operation and ID. */
export async function readDocPages(
	source: Source & DocPagesSource,
	corrections: Corrections,
	get: Get,
	readAt: string,
	described: Set<string>,
): Promise<Reading> {
	const context = { source, corrections, readAt };
	const notes: Note[] = [];
	const outputs = await readModelList(source, get);

	const documented = new Set<string>();
	const unread: string[] = [];
	const found = new Map<string, Draft>();
	const free = new Set<string>();
	const addresses = links(await get(source.index))
		.map(({ url }) => url.replace(/\.md$/, ""))
		.filter((url) => source.pages.some((part) => url.includes(part)));
	if (!addresses.length) throw new Error(`${source.index} lists no pages`);
	for (const url of new Set(addresses)) {
		const note: AddNote = (about, subject, text, urgent) =>
			notes.push({ about, subject, text, ...(urgent && { urgent }) });
		let page: Page | undefined;
		try {
			page = readPage(url, await get(url));
		} catch (error) {
			note("page", url, (error as Error).message, true);
			unread.push(url);
			continue;
		}
		const ids = page ? modelIds(page, outputs) : [];
		const operations = page ? pageOperations(page, context, note) : [];
		const isLeftOut = page?.routes.every((route) => isExcluded(route, corrections));
		// Such as a page that says the site is being worked on.
		if (described.has(url) && !isLeftOut && !(ids.length && operations.length)) {
			note("page", url, "It described models before and now describes none.", true);
			unread.push(url);
		}
		if (!page) continue;
		if (page.unreadExamples)
			note("example", url, `${page.unreadExamples} of its examples could not be read.`);
		for (const { operation, route } of operations) {
			if (!ids.length) note("page", url, "It names no known model.");
			const words = corrections.free?.[operation];
			if (words && page.text.includes(words)) free.add(operation);
			for (const id of ids) {
				documented.add(id);
				const key = { provider: source.provider, operation, id };
				const draft = readModel(page, key, route, ids, outputs, context, note);
				const name = `${operation} ${id}`;
				const known = found.get(name);
				found.set(name, known ? merge(known, draft, note) : draft);
			}
		}
	}
	for (const [operation, { from, fields }] of Object.entries(corrections.copyFields ?? {}))
		for (const draft of found.values())
			if (draft.key.operation === operation)
				copyFields(draft, found.get(`${from} ${draft.key.id}`), fields);
	const operations = Map.groupBy(found.values(), ({ key }) => key.id);
	const prices = await readPrices(source.prices, operations.keys(), corrections, get, readAt);
	notes.push(...prices.notes);
	for (const draft of found.values()) {
		const { key, spec } = draft;
		if (!spec) continue;
		const state = prices.apply(spec, operations.get(key.id)?.length === 1, notes);
		const words = corrections.free?.[key.operation];
		if (words && free.has(key.operation)) spec.price = freePrice(words, readAt);
		else if (state === "unread") draft.isPriceUnread = true;
		else if (state === "none") draft.hasNoPrice = true;
		if (words && !free.has(key.operation))
			notes.push({
				about: "price",
				subject: `${key.operation} ${key.id}`,
				text: `Its page does not say "${words}"`,
				urgent: true,
			});
	}
	for (const id of outputs.keys())
		if (!documented.has(id))
			notes.push({ about: "model", subject: id, text: "It is listed but no page describes it." });
	return {
		drafts: [...found.values()],
		notes,
		listings: [new Set(outputs.keys()), documented],
		unread,
	};
}

const freePrice = (text: string, readAt: string): Price => ({
	currency: "USD",
	basis: "exact",
	rule: { kind: "number", value: 0 },
	text,
	readAt,
});

async function readModelList({ models }: DocPagesSource, get: Get) {
	const page = await get(models.url);
	const outputs = new Map<string, OutputKind>();
	for (const output of ["image", "video"] as const) {
		const ids = tableCodes(page, models.headings[output]);
		if (!ids.length) throw new Error(`${models.url} has no table of ${output} models`);
		for (const id of ids) outputs.set(id, output);
	}
	return outputs;
}

/** Model IDs that the page's `model` field accepts. */
function modelIds(page: Page, outputs: Map<string, OutputKind>) {
	const field = page.fields.find(({ name, location }) => name === "model" && location === "body");
	const shown = page.examples.map(({ body }) => String(body.model)).filter((id) => outputs.has(id));
	if (!field) return [...new Set(shown)];
	const named = [
		...codes(field.text),
		String(field.default ?? ""),
		...(field.enum ?? []).map(String),
	];
	const listed = named.filter((name) => outputs.has(name));
	const families = new Set(listed.map((name) => name.split("-")[0]));
	return [
		...new Set(
			named.filter(
				(name) =>
					outputs.has(name) ||
					// A model that only its page still names.
					(/^[\w.-]+-[\w.-]*\d[\w.-]*$/.test(name) && families.has(name.split("-")[0])),
			),
		),
	];
}

/** The kind of a sample value and of what it holds. One sample cannot show limits or what is required. */
function shapeOf(value: Json): JsonSchema {
	const type = typeOf(value);
	if (!type) return {};
	if (isObject(value)) {
		const inner = Object.entries(value).map(([name, item]) => [name, shapeOf(item)]);
		return { type, ...(inner.length ? { properties: Object.fromEntries(inner) } : {}) };
	}
	if (!Array.isArray(value) || value[0] === undefined) return { type };
	const kinds = new Set(value.map(typeOf));
	return { type, ...(kinds.size === 1 ? { items: shapeOf(value[0]) } : {}) };
}

export const isExcluded = (route: string, { exclude = {} }: Corrections) =>
	Object.hasOwn(exclude, `POST ${route}`);

/** The operations a page describes, by the routes printed on it. */
function pageOperations(page: Page, { source, corrections }: Context, note: AddNote) {
	const found = new Map<string, string>();
	const ownRoute = page.routes[0] ?? "";
	for (const route of page.routes) {
		if (isExcluded(route, corrections)) continue;
		const operation = matchOperation(source.operations, route);
		// Another address for the same plain request adds nothing.
		const isAlias = route !== ownRoute && !ownRoute.includes("{") && !operation?.isTemplate;
		if (operation && !isAlias) found.set(operation.name, route);
		if (!operation && !route.includes("{action}"))
			note("route", `POST ${route}`, `Unknown route on ${page.url}`);
	}
	return [...found].map(([operation, route]) => ({ operation, route }));
}

export function matchOperation(operations: Source["operations"], route: string) {
	for (const [name, { route: pattern, output }] of Object.entries(operations)) {
		// A placeholder in the operation's name stands for any action. Others are printed as they are.
		const placeholder = /\{(\w+)\}/.exec(name)?.[0];
		const [before = "", after = ""] = pattern.replace("POST ", "").split(placeholder ?? "\n");
		if (!placeholder) {
			if (before === route) return { name, output, isTemplate: false };
			continue;
		}
		const action = route.slice(before.length, after ? -after.length : undefined);
		if (route.startsWith(before) && route.endsWith(after) && /^[a-z-]{1,40}$/.test(action))
			return { name: name.replace(placeholder, action), output, isTemplate: true };
	}
}

function readModel(
	page: Page,
	key: ModelKey,
	route: string,
	ids: string[],
	outputs: Map<string, OutputKind>,
	{ source, readAt }: Context,
	note: AddNote,
): Draft {
	const from = { url: page.url, readAt, hash: page.hash };
	const evidence: Draft["evidence"] = [{ model: key, path: [], ...from, quote: page.title }];
	const draft: Draft = { key, evidence, spec: undefined };
	try {
		const bodies = page.examples.flatMap((example) => {
			const inPath = pathValues(route, example.route);
			const { model, ...body } = example.body;
			return inPath && model === key.id ? [{ ...inPath, ...body }] : [];
		});
		const fields = page.fields.filter(
			({ name, location }) =>
				name !== "model" &&
				(location === "body" || (location === "path" && route.includes(`{${name}}`))),
		);
		const names = new Set([...allNames(page.fields), ...ids, ...outputs.keys()]);
		const describe = (list: Field[], samples: Json[], path: string[]): JsonSchema => {
			const properties: Record<string, JsonSchema> = {};
			for (const field of list) {
				const at = [...path, field.name];
				const inner = samples.flatMap((sample) =>
					isObject(sample) && Object.hasOwn(sample, field.name) ? [sample[field.name] as Json] : [],
				);
				properties[field.name] = fieldSchema(field, inner, key.id, ids, names, (children, found) =>
					describe(children, found, at),
				);
				evidence.push({ model: key, path: at, ...from, quote: quote(field) });
			}
			// Options that only an example shows.
			for (const sample of samples)
				if (isObject(sample))
					for (const [name, value] of Object.entries(sample))
						if (!Object.hasOwn(properties, name)) {
							properties[name] = { description: onlyInExample, ...shapeOf(value) };
							note("option", key.id, `${[...path, name].join(".")} appears only in an example.`);
						}
			const required = list.filter((field) => field.required).map(({ name }) => name);
			return { type: "object", properties, ...(required.length ? { required } : {}) };
		};
		const input = cleanSchema(describe(fields, bodies, []) as Json, (path, text) =>
			note("option", key.id, `${path.join(".")}: ${text}`),
		);
		const spec: ModelSpec = {
			...key,
			title: page.title,
			...(page.summary ? { description: page.summary } : {}),
			output: matchOperation(source.operations, route)?.output ?? outputs.get(key.id) ?? "image",
			input,
			examples: bodies,
			source: from,
		};
		if (input.properties?.[source.referenceField]) spec.referenceField = source.referenceField;
		if (!outputs.has(key.id)) spec.possiblyWithdrawn = true;
		draft.spec = spec;
	} catch (error) {
		note("model", `${key.operation} ${key.id}`, (error as Error).message, true);
	}
	return draft;
}

const allNames = (fields: Field[]): string[] =>
	fields.flatMap(({ name, children }) => [name, ...allNames(children)]);

const quote = ({ name, type, required, text }: Field) =>
	`${name} (${type}${required ? ", required" : ""}): ${text.replace(/\s+/g, " ")}`.slice(0, 240);

/** Values that an example puts into its address, or undefined when it is for another route. */
function pathValues(route: string, address: string): JsonObject | undefined {
	const names = route.split("/");
	const parts = address.split("/");
	if (names.length !== parts.length) return;
	const values: JsonObject = {};
	for (const [at, name] of names.entries()) {
		const placeholder = /^\{(\w+)\}$/.exec(name)?.[1];
		if (placeholder) values[placeholder] = parts[at] ?? "";
		else if (name !== parts[at]) return;
	}
	return values;
}

function typeOf(value: Json): SchemaType | undefined {
	if (value === null) return;
	if (Array.isArray(value)) return "array";
	return typeof value as SchemaType;
}

const media =
	/urls?$|^(?:images?|videos?|audios?|input_reference|reference_(?:image|video|audio)s?|(?:first|last)_frame(?:_image)?)$/;
const freeText = /(?:^|_)prompt$|(?:^|_)id$|^callback|webhook|^user$|^seed$/;

function fieldSchema(
	field: Field,
	samples: Json[],
	id: string,
	ids: string[],
	names: Set<string>,
	describe: (children: Field[], samples: Json[]) => JsonSchema,
): JsonSchema {
	const { own, shared } = textFor(field.text, id, ids);
	const [first = "", second] = field.type.split("|").map((part) => part.trim());
	const isList = first.endsWith("[]") || first === "array";
	const inner = first.replace("[]", "");
	const type = (isList ? "array" : first) as SchemaType;
	const schema: JsonSchema = {
		type: second ? [type, second as SchemaType] : type,
		...(field.text ? { description: field.text } : {}),
	};
	const written = [
		...codes(field.text),
		...[...field.text.matchAll(/^\s*([[{][\s\S]*?[\]}])\s*$/gm)].map(([, text = ""]) => text),
	];
	const snippets = written.flatMap((text) => {
		try {
			// Dots stand for values that the text explains elsewhere.
			return /^[[{]/.test(text) && !text.includes('"..."') ? [JSON.parse(text) as Json] : [];
		} catch {
			return [];
		}
	});
	const entries = isList ? [...samples, ...snippets].flat() : [...samples, ...snippets];
	if (field.children.length) {
		const group = describe(field.children, entries);
		if (isList) schema.items = group;
		else Object.assign(schema, group);
	} else if (isList) {
		const keys = inner === "string" ? {} : describedKeys(field.name, field.text, entries);
		if (inner === "string") schema.items = { type: "string" };
		else if (entries.some((entry) => typeof entry === "string"))
			schema.items = { type: ["string", "object"], properties: keys };
		else
			schema.items = { type: "object", ...(Object.keys(keys).length ? { properties: keys } : {}) };
	} else if (first === "object") {
		const properties = describedKeys(field.name, field.text, entries);
		if (Object.keys(properties).length) schema.properties = properties;
	}

	if (field.enum) schema.enum = field.enum;
	const offers =
		(type === "string" || type === "integer") &&
		!media.test(field.name) &&
		!freeText.test(field.name);
	if (offers && !field.enum) {
		const values = offeredValues(own, type, names);
		const all = values.length ? values : offeredValues(shared, type, names);
		if (all.length) schema["x-suggestions"] = all;
	}
	const marked = own && offers ? markedDefault(own) : undefined;
	const text = marked ?? (field.default === undefined && offers ? onlyMark(shared) : undefined);
	const stated = text === undefined ? field.default : type === "integer" ? Number(text) : text;
	if (stated !== undefined && !validate({ type: schema.type }, stated).length) {
		const scoped = own ? schema["x-suggestions"] : undefined;
		// The page's one default may belong to another of its models.
		if (!scoped || scoped.includes(stated)) schema.default = stated;
	}
	return schema;
}

function merge(a: Draft, b: Draft, note: AddNote): Draft {
	const evidence = [...a.evidence, ...b.evidence];
	if (!a.spec || !b.spec) return { ...a, evidence, spec: undefined };
	try {
		const input = mergeSchemas(a.spec.input, b.spec.input);
		const examples = [...a.spec.examples, ...b.spec.examples];
		return { ...a, evidence, spec: { ...a.spec, input, examples } };
	} catch (error) {
		note("model", `${a.key.operation} ${a.key.id}`, (error as Error).message, true);
		return { ...a, evidence, spec: undefined };
	}
}

function copyFields(draft: Draft, from: Draft | undefined, fields: string[]) {
	const properties = from?.spec?.input.properties;
	if (!draft.spec || !properties) return;
	const copied = fields.flatMap((name) => (properties[name] ? [[name, properties[name]]] : []));
	draft.spec.input.properties = { ...Object.fromEntries(copied), ...draft.spec.input.properties };
	for (const entry of from?.evidence ?? [])
		if (entry.path.length === 1 && fields.includes(entry.path[0] ?? ""))
			draft.evidence.push({ ...entry, model: draft.key });
}
