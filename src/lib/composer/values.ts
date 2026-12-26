import { settingsFields } from "#lib/core/driver.ts";
import { isObject, type Json, type JsonObject } from "#lib/core/json.ts";
import { isAttachmentId } from "./attachments.ts";
import { type Field, mediaRank, shows } from "./fields.ts";
import type { MediaKind } from "./media.ts";

/**
 * What the form holds: the request itself, except that an entry the user has not filled in yet is
 * `undefined`. Values are never changed in place, so a sent copy stays as it was.
 */
export type Value =
	undefined | null | boolean | number | string | Value[] | { [name: string]: Value };
export type Values = { [name: string]: Value };
export type Path = (string | number)[];

/** A fresh copy of the request, without the entries that are not set. */
export function buildRequest(values: Values): JsonObject {
	return copy(values) as JsonObject;
}

function copy(value: Value): Json | undefined {
	if (Array.isArray(value)) return value.map(copy).filter((entry) => entry !== undefined);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).flatMap(([name, entry]) => {
			const kept = copy(entry);
			return kept === undefined ? [] : [[name, kept]];
		}),
	);
}

/** The value a field starts with. Only required fields have one, so nothing else is sent unasked. */
export function startValue(field: Field): Value {
	if (!field.required) return;
	const { control, fallback } = field;
	if (fallback !== undefined) return fallback;
	if (control.kind === "choice" && control.options.length === 1) return control.options[0];
	if (control.kind === "group") return startValues(control.fields);
}

export function startValues(fields: Field[]): Values {
	return Object.fromEntries(
		fields.flatMap((field) => {
			const value = startValue(field);
			return value === undefined ? [] : [[field.name, value]];
		}),
	);
}

/** A copy of the group with one entry replaced, or removed when `next` is not set. */
export function withEntry(values: Values, name: string, next: Value): Values {
	if (next !== undefined) return { ...values, [name]: next };
	return Object.fromEntries(Object.entries(values).filter(([key]) => key !== name));
}

/** Names in the values that no field stands for. */
export const unlistedIn = (values: Values, fields: Field[]) =>
	Object.keys(values).filter(
		(name) => values[name] !== undefined && !fields.some((field) => field.name === name),
	);

export function withPath(value: Value, path: Path, next: Value): Value {
	const [step, ...rest] = path;
	if (step === undefined) return next;
	if (typeof step === "number") {
		const entries = Array.isArray(value) ? [...value] : [];
		entries[step] = withPath(entries[step], rest, next);
		return entries;
	}
	const group = isObject(value) ? (value as Values) : {};
	return withEntry(group, step, withPath(group[step], rest, next));
}

/** Every text in a value that stands for an attached file. */
export function attachmentIds(value: Value): string[] {
	if (isAttachmentId(value)) return [value];
	if (typeof value !== "object" || value === null) return [];
	return Object.values(value).flatMap(attachmentIds);
}

/** Whether a value says nothing beyond which files it holds, if any. */
export const isOnlyFiles = (value: Value): boolean =>
	value === undefined ||
	isAttachmentId(value) ||
	(typeof value === "object" && value !== null && Object.values(value).every(isOnlyFiles));

/** The request as it will look with links in place of attached files, for checking only. */
export function withLinks(value: Json): Json {
	if (isAttachmentId(value)) return "https://files.invalid/attachment";
	if (Array.isArray(value)) return value.map(withLinks);
	if (!isObject(value)) return value;
	return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, withLinks(entry)]));
}

type Slot = { path: Path; accepts: MediaKind[]; free: boolean; rank: number };

/** Puts a file into the first slot that takes its kind and has room. */
export function place(fields: Field[], values: Values, address: string, kind: MediaKind) {
	const [slot] = slotsIn(fields, values, [])
		.filter((slot) => slot.free && slot.accepts.includes(kind))
		.sort((a, b) => a.rank - b.rank);
	return slot && (withPath(values, slot.path, address) as Values);
}

function slotsIn(fields: Field[], values: Values, around: Path): Slot[] {
	return fields.flatMap((field): Slot[] => {
		const value = values[field.name];
		const path = [...around, field.name];
		const { control } = field;
		if (control.kind === "group")
			return slotsIn(control.fields, isObject(value) ? (value as Values) : {}, path);
		if (control.kind === "media") {
			const count = Array.isArray(value) ? value.length : 0;
			return [
				{
					path: control.many ? [...path, count] : path,
					accepts: control.accepts,
					free: control.many ? count < control.max : value === undefined,
					rank: mediaRank(field),
				},
			];
		}
		const media = control.kind === "list" && mediaEntry(control.item);
		if (!media) return [];
		const count = Array.isArray(value) ? value.length : 0;
		return [
			{
				path: [...path, count, media.name],
				accepts: media.accepts,
				free: count < control.max,
				rank: mediaRank(field),
			},
		];
	});
}

/** The single media field of a list entry such as `{ url, role }`. */
export function mediaEntry({ control }: Field) {
	const media = control.kind === "group" ? control.fields.flatMap(asSingleMedia) : [];
	return media.length === 1 ? media[0] : undefined;
}
const asSingleMedia = ({ name, control }: Field) =>
	control.kind === "media" && !control.many ? [{ name, accepts: control.accepts }] : [];

/** The values that differ from what the form started with, so the user chose them. */
export function touched(fields: Field[], values: Values): Values {
	const start = startValues(fields);
	return Object.fromEntries(
		Object.entries(values).filter(
			([name, value]) => !(name in start) || JSON.stringify(value) !== JSON.stringify(start[name]),
		),
	);
}

/**
 * Fills another model's form. A value is used when the model has the field and accepts it, and
 * `leftOut` names the others. Files that have no such field go to another slot that takes them.
 */
export function carry(
	values: Values,
	files: string[],
	fields: Field[],
	accepts: (field: Field, value: Value) => boolean,
	kindOf: (address: string) => MediaKind | undefined,
) {
	let next = startValues(fields);
	const leftOut = new Set(Object.keys(values).filter((name) => values[name] !== undefined));
	for (const field of fields) {
		const value = values[field.name];
		if (value === undefined || !shows(field, value) || !accepts(field, value)) continue;
		next = withEntry(next, field.name, value);
		leftOut.delete(field.name);
	}
	const placed = new Set(attachmentIds(next));
	for (const id of files) {
		const kind = placed.has(id) ? undefined : kindOf(id);
		next = (kind && place(fields, next, id, kind)) || next;
		placed.add(id);
	}
	return { values: next, leftOut: [...leftOut] };
}

/**
 * Gives each attached file another ID, or takes it out when `replace` answers nothing. A list that held
 * nothing else is not set after that.
 */
export function replaceFiles(value: Value, replace: (id: string) => string | undefined): Value {
	if (isAttachmentId(value)) return replace(value);
	if (Array.isArray(value)) {
		const kept = value
			.map((entry) => replaceFiles(entry, replace))
			.filter((entry) => entry !== undefined);
		return kept.length || !value.length ? kept : undefined;
	}
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([name, entry]) => [name, replaceFiles(entry, replace)]),
	);
}

/** The first reserved field in a request, at the top or anywhere inside `settingsFields`. */
export function findReserved(
	input: Value,
	reserved: string[],
	everywhere = false,
): string | undefined {
	if (Array.isArray(input)) {
		for (const entry of input) {
			const found = everywhere ? findReserved(entry, reserved, true) : undefined;
			if (found) return found;
		}
		return;
	}
	if (typeof input !== "object" || input === null) return;
	for (const [name, entry] of Object.entries(input)) {
		if (reserved.includes(name)) return name;
		const found =
			everywhere || settingsFields.includes(name) ? findReserved(entry, reserved, true) : undefined;
		if (found) return found;
	}
}
