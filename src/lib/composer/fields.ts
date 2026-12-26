import { settingsFields } from "#lib/core/driver.ts";
import { isObject, type Json } from "#lib/core/json.ts";
import type { JsonSchema, SchemaType } from "#lib/core/schema.ts";
import { isTaskField, kindFromName, type MediaKind, mediaField, mediaKinds } from "./media.ts";
import { readableName, singular, wordsOf } from "./names.ts";

/** What the user operates, chosen from the schema alone. */
export type Control =
	| { kind: "choice"; options: Json[] }
	| { kind: "text"; long: boolean; suggestions: string[] }
	| { kind: "number"; whole: boolean; min?: number; max?: number; suggestions: number[] }
	| { kind: "switch" }
	/** `max` is 1 for a single address and for a list that takes one entry. */
	| { kind: "media"; accepts: MediaKind[]; many: boolean; max: number }
	| { kind: "task" }
	| { kind: "list"; item: Field; max: number }
	| { kind: "group"; fields: Field[] }
	| { kind: "forms"; forms: Field[] }
	/** A shape without a control of its own. */
	| { kind: "json" };

export type Field = {
	name: string;
	label: string;
	help?: string;
	required: boolean;
	/** The documented default. */
	fallback?: Json;
	schema: JsonSchema;
	control: Control;
};
export type FieldOf<Kind extends Control["kind"]> = Field & { control: { kind: Kind } };

type Scope = {
	/** Names of the lists and groups around a field, nearest first. */
	around: string[];
	/** Fields that Siluet sets itself. */
	reserved: string[];
};

/** Every option of a model. `reserved` names are left out here and anywhere inside `settingsFields`. */
export function readForm(schema: JsonSchema, reserved: string[]): Field[] {
	return readProperties(schema, { around: [], reserved });
}

function readProperties(schema: JsonSchema, scope: Scope): Field[] {
	const hides = !scope.around.length || scope.around.some((name) => settingsFields.includes(name));
	const fields: Field[] = [];
	for (const [name, { schema: property, required }] of collectProperties(schema))
		if (!(hides && scope.reserved.includes(name)))
			fields.push(readField(name, property, required, scope));
	return fields;
}

/**
 * The properties of an object and of every form or condition inside it, so a condition never hides an
 * option. Conditions on a property that is already described add nothing here.
 */
function collectProperties(schema: JsonSchema) {
	const found = new Map<string, { schema: JsonSchema; required: boolean }>();
	const add = (part: JsonSchema, applies: boolean) => {
		for (const [name, property] of Object.entries(part.properties ?? {}))
			if (!found.has(name))
				found.set(name, {
					schema: property,
					required: applies && !!part.required?.includes(name),
				});
	};
	add(schema, true);
	for (const part of schema.allOf ?? []) {
		for (const [name, entry] of collectProperties(part))
			if (!found.has(name)) found.set(name, entry);
		for (const name of part.required ?? []) {
			const entry = found.get(name);
			if (entry) entry.required = true;
		}
	}
	for (const forms of [schema.oneOf, schema.anyOf]) {
		const parts = (forms ?? []).map(collectProperties);
		for (const name of new Set(parts.flatMap((part) => [...part.keys()]))) {
			if (found.has(name)) continue;
			const entries = parts.flatMap((part) => part.get(name) ?? []);
			found.set(name, {
				schema: entries.length === 1 && entries[0] ? entries[0].schema : combine(entries),
				required: entries.length === parts.length && entries.every((entry) => entry.required),
			});
		}
	}
	for (const part of [schema.then, schema.else])
		for (const [name, entry] of part ? collectProperties(part) : [])
			if (!found.has(name)) found.set(name, { ...entry, required: false });
	return found;
}

function combine(entries: { schema: JsonSchema }[]): JsonSchema {
	const { title, description } = entries[0]?.schema ?? {};
	return { title, description, anyOf: entries.map((entry) => entry.schema) };
}

function readField(name: string, schema: JsonSchema, required: boolean, scope: Scope): Field {
	const help = schema.description ?? schema.items?.description;
	const control = readControl(name, schema, scope);
	const kind = control.kind === "media" && control.accepts.length === 1 && control.accepts[0];
	return {
		name,
		// A bare `url` inside a list entry says less than what it points to.
		label: schema.title ?? readableName(/^ur[li]$/i.test(name) && kind ? kind : name),
		...(help && { help }),
		required,
		...(schema.default != null && { fallback: schema.default }),
		schema,
		control,
	};
}

function readControl(name: string, schema: JsonSchema, scope: Scope): Control {
	const inside = { ...scope, around: [name, ...scope.around] };
	if (schema.const !== undefined) return { kind: "choice", options: [schema.const] };
	if (schema.enum)
		return { kind: "choice", options: schema.enum.filter((option) => option !== null) };

	const forms = readForms(schema);
	if (forms) {
		const fields = forms.map((form) => readField(name, form, false, scope));
		return mergeForms(fields.map((field) => ({ ...field, label: formLabel(field) })));
	}

	const type = [schema.type ?? guessType(schema)].flat().find((type) => type !== "null");
	const suggestions = schema["x-suggestions"] ?? [];
	switch (type) {
		case "boolean":
			return { kind: "switch" };
		case "integer":
		case "number":
			return {
				kind: "number",
				whole: type === "integer",
				min: schema.minimum,
				max: schema.maximum,
				suggestions: suggestions.filter((value) => typeof value === "number"),
			};
		case "string": {
			if (isTaskField(name, schema.description)) return { kind: "task" };
			const accepts = mediaField([name, ...scope.around], schema, schema.description);
			if (accepts) return { kind: "media", accepts, many: false, max: 1 };
			return {
				kind: "text",
				long: isLong(name, schema),
				suggestions: suggestions.filter((value) => typeof value === "string"),
			};
		}
		case "array": {
			if (!schema.items) return { kind: "json" };
			const max = schema.maxItems ?? Number.POSITIVE_INFINITY;
			const described = { ...schema.items };
			described.description ??= schema.description;
			const item = readField(name, described, true, scope);
			if (item.control.kind === "media" && !item.control.many)
				return { ...item.control, many: true, max };
			// The list itself already shows the help.
			delete item.help;
			item.label = singular(schema.title ?? item.label);
			return { kind: "list", item, max };
		}
		case "object": {
			const fields = readProperties(schema, inside);
			return fields.length ? { kind: "group", fields } : { kind: "json" };
		}
		default:
			return { kind: "json" };
	}
}

function guessType(schema: JsonSchema): SchemaType | undefined {
	if (schema.properties) return "object";
	if (schema.items) return "array";
	const value = schema.default ?? schema["x-suggestions"]?.[0];
	if (schema.pattern || schema.format || schema.maxLength || typeof value === "string")
		return "string";
	if (typeof value === "number") return "number";
	if (typeof value === "boolean") return "boolean";
}

/** The shapes a value may take, or nothing when `oneOf` and `anyOf` only add conditions. */
function readForms(schema: JsonSchema): JsonSchema[] | undefined {
	const { oneOf, anyOf, default: _, title: __, properties, ...shared } = schema;
	const types = [schema.type ?? []].flat().filter((type) => type !== "null");
	const listed = oneOf ?? anyOf;
	if (!properties && listed) {
		const forms = listed
			.filter((form) => form.type !== "null")
			.map((form) => ({ ...shared, ...form }));
		if (
			forms.every(
				(form) =>
					form.type || form.enum || form.const !== undefined || guessType(form) !== undefined,
			)
		)
			return forms;
	}
	if (types.length > 1) return types.map((type) => ({ ...schema, type }));
}

const isLong = (name: string, schema: JsonSchema) =>
	(schema.maxLength ?? 0) > 200 ||
	wordsOf(name).some((word) => /^(?:prompts?|text|lyrics|script|caption|description)$/.test(word));

/** Joins forms that one control can show, so a preset list beside free text is a single field. */
function mergeForms(forms: Field[]): Control {
	const controls = forms.map((form) => form.control);
	const choices = controls.filter((control) => control.kind === "choice");
	if (choices.length === controls.length)
		return {
			kind: "choice",
			options: unique(choices.flatMap((choice) => choice.options)),
		};

	const joined = joinScalar(joinScalar(forms, "text", "string"), "number", "number");
	const distinct = joined.filter(
		(form, at) =>
			joined.findIndex(
				({ control }) => JSON.stringify(control) === JSON.stringify(form.control),
			) === at,
	);
	const [only] = distinct;
	return only && distinct.length === 1 ? only.control : { kind: "forms", forms: distinct };
}

function joinScalar(forms: Field[], kind: "text" | "number", type: "string" | "number") {
	const base = forms.find((form) => form.control.kind === kind);
	if (!base) return forms;
	const presets: Json[] = [];
	const others = forms.filter(({ control }) => {
		if (control.kind === "choice" && control.options.every((option) => typeof option === type))
			presets.push(...control.options);
		else return control.kind !== kind || control === base.control;
		return false;
	});
	return others.map((form) =>
		form === base
			? ({
					...form,
					control: {
						...form.control,
						suggestions: unique([
							...presets,
							...("suggestions" in form.control ? form.control.suggestions : []),
						]),
					},
				} as Field)
			: form,
	);
}

/** Some providers list a number both as `1` and as `"1"`. The first spelling is enough. */
const unique = (values: Json[]) =>
	values.filter((value, at) => values.findIndex((other) => String(other) === String(value)) === at);

function formLabel({ schema, control }: Field): string {
	if (schema.title) return schema.title;
	switch (control.kind) {
		case "group":
			return control.fields.length > 3
				? "Options"
				: control.fields.map((field) => field.label).join(", ");
		case "media":
			return control.many ? "Several files" : "One file";
		default:
			return formNames[control.kind];
	}
}
const formNames: Record<Exclude<Control["kind"], "group" | "media">, string> = {
	choice: "A listed value",
	text: "Text",
	number: "Number",
	switch: "On or off",
	task: "Task ID",
	list: "List",
	forms: "Other",
	json: "JSON",
};

/**
 * How special a file field is. The plain ones come first, on screen and for a file dropped anywhere:
 * `image_urls` before `reference_image_urls`, and a mask or an end frame only after the rest.
 */
export function mediaRank({ name, required, control }: Field) {
	const words = wordsOf(name);
	const secondary = words.some((word) => /^(?:masks?|last|end|final|tail)$/.test(word));
	const single = !(control.kind === "media" && control.many);
	const steps = [!required, secondary, !kindFromName(name), single];
	return steps.reduce((rank, step) => rank * 2 + Number(step), 0) * 10 + Math.min(words.length, 9);
}

const mediaOrder = (field: Field) =>
	field.control.kind === "media"
		? mediaKinds.indexOf(field.control.accepts[0] ?? "image") * 1000 + mediaRank(field)
		: Number.POSITIVE_INFINITY;

const commonWords = ["ratio", "size", "resolution", "quality", "duration", "n", "count"];
/** The option's text says when it is needed. "`other` is required when" is about another option. */
const neededAtTimes = ({ help = "" }: Field) =>
	/(?<!\b(?:is|are|not) \**)\brequired\** (?:when|if|unless|in|for)\b/i.test(help);
const commonRank = (field: Field) =>
	commonWords.findIndex((word) => wordsOf(field.name).includes(word));

/** Splits a form into what most requests need and the rest, which starts folded. */
export function arrange(fields: Field[]) {
	const place = (field: Field) => {
		const { kind } = field.control;
		if (kind === "text" && field.name === "prompt") return 0;
		if (kind === "media" || kind === "task") return 1;
		if (field.required || neededAtTimes(field)) return 2;
		return commonRank(field) < 0 ? undefined : 3;
	};
	const common = fields.filter((field) => place(field) !== undefined);
	const rest = fields.filter((field) => place(field) === undefined);
	const order = (field: Field) => (place(field) === 1 ? mediaOrder(field) : commonRank(field));
	common.sort((a, b) => {
		const [left, right] = [order(a), order(b)];
		return (place(a) ?? 0) - (place(b) ?? 0) || (left === right ? 0 : left - right);
	});
	// Folding one or two options away would hide more than it saves.
	return rest.length > 2 ? { common, more: rest } : { common: [...common, ...rest], more: [] };
}

/** Whether the field's control can display this value as it is. */
export function shows({ control }: Field, value: unknown): boolean {
	switch (control.kind) {
		case "choice":
			return ["string", "number", "boolean"].includes(typeof value);
		case "text":
		case "task":
			return typeof value === "string";
		case "number":
			return typeof value === "number";
		case "switch":
			return typeof value === "boolean";
		case "media":
			return control.many
				? Array.isArray(value) && value.every((entry) => typeof entry === "string")
				: typeof value === "string";
		case "list":
			return Array.isArray(value);
		case "group":
			return isObject(value);
		case "forms":
			return control.forms.some((form) => shows(form, value));
		case "json":
			return true;
	}
}

/** Whether a value holds text or a link that the user entered, not only choices. */
export function hasText({ control }: Field, value: unknown): boolean {
	if (typeof value === "string")
		switch (control.kind) {
			case "text":
				return value.trim() !== "" && !control.suggestions.includes(value);
			case "forms":
				return control.forms.every((form) => !shows(form, value) || hasText(form, value));
			default:
				return control.kind !== "choice";
		}
	if (Array.isArray(value))
		return value.some((entry) =>
			control.kind === "list" ? hasText(control.item, entry) : typeof entry === "string",
		);
	if (!isObject(value)) return false;
	const fields = fieldsIn(control);
	return Object.entries(value).some(([name, entry]) => {
		const field = fields.find((field) => field.name === name);
		return field ? hasText(field, entry) : entry !== undefined;
	});
}

/** The readable place of a problem, such as `Shots 2 › Prompt`. Empty for the request itself. */
export function labelAt(fields: Field[], path: (string | number)[]) {
	const labels: string[] = [];
	let control: Control | undefined = { kind: "group", fields };
	for (const step of path) {
		if (typeof step === "number") {
			labels.push(`${labels.pop() ?? "Entry"} ${step + 1}`);
			control = control?.kind === "list" ? control.item.control : undefined;
			continue;
		}
		const field: Field | undefined = fieldsIn(control).find((entry) => entry.name === step);
		labels.push(field?.label ?? step);
		control = field?.control;
	}
	return labels.join(" › ");
}

function fieldsIn(control: Control | undefined): Field[] {
	if (control?.kind === "group") return control.fields;
	return control?.kind === "forms" ? control.forms.flatMap((form) => fieldsIn(form.control)) : [];
}
