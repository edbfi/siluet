import { isAttachmentId } from "#lib/core/attachment.ts";
import { type Field, shows } from "#lib/core/form/fields.ts";
import type { MediaKind } from "#lib/core/form/media.ts";
import {
	attachmentIds,
	type Path,
	startValues,
	type Value,
	type Values,
} from "#lib/core/form/request.ts";
import { isObject, type Json } from "#lib/core/json.ts";
import { mediaRank } from "./arrange.ts";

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
		// Edited JSON can hold another kind of value, which a file must not replace.
		if (value !== undefined && !shows(field, value)) return [];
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
		const entries: Value[] = Array.isArray(value) ? value : [];
		// An entry that still lacks its file comes before a new one.
		const open = entries.findIndex((entry) => isObject(entry) && entry[media.name] === undefined);
		return [
			{
				path: [...path, open < 0 ? entries.length : open, media.name],
				accepts: media.accepts,
				free: open >= 0 || entries.length < control.max,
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
