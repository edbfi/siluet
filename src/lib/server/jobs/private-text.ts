import type { Field } from "../../composer/fields";
import { isObject, type Json, type JsonObject } from "../../core/json";
import type { JsonSchema } from "../../core/schema";
import { redact } from "../redact";

/** `16:9`, `1024x1024` and the like. */
const size = /^\d{1,5}(?:\.\d{1,3})?\s?[:x×*]\s?\d{1,5}(?:\.\d{1,3})?$/;

function listedIn(schema: JsonSchema): Json[] {
	const { const: only, enum: choices = [], "x-suggestions": suggestions = [] } = schema;
	const parts = [schema.items ?? [], schema.oneOf ?? [], schema.anyOf ?? [], schema.allOf ?? []];
	const own = only === undefined ? [] : [only];
	return [...own, ...choices, ...suggestions, ...parts.flat().flatMap(listedIn)];
}

function isSafe(value: Json, listed: Json[]): boolean {
	if (typeof value === "number" || typeof value === "boolean") return true;
	if (typeof value === "string") return size.test(value) || listed.includes(value);
	return Array.isArray(value) && value.length > 0 && value.every((entry) => isSafe(entry, listed));
}

/** The options that say nothing private: numbers, switches, sizes and choices the provider lists. */
export function safeOptions(
	fields: Field[],
	input: JsonObject,
	around = "",
): { label: string; value: Json }[] {
	return fields.flatMap(({ name, label, schema, control }) => {
		if (!Object.hasOwn(input, name)) return [];
		const value = input[name] as Json;
		const place = around + label;
		if (control.kind === "group" && isObject(value))
			return safeOptions(control.fields, value, `${place} › `);
		return isSafe(value, listedIn(schema)) ? [{ label: place, value }] : [];
	});
}

function textsIn(value: Json): string[] {
	if (typeof value === "string") return size.test(value) ? [] : [value];
	if (typeof value !== "object" || value === null) return [];
	return Object.values(value).flatMap(textsIn);
}

/** Lower-case words with one space between them. */
const plain = (text: string) =>
	text
		.toLowerCase()
		// Chinese and Japanese have no spaces between words, so each character counts as one.
		.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " $& ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
/** This many characters in a row are a quote and not a coincidence. */
const quoteLength = 20;

/** Whether some of a private text is in `text`, in whatever case or punctuation. */
function quotes(text: string, secret: string) {
	const [reply, original] = [plain(text), plain(secret)];
	// Only symbols, such as emoji.
	if (!original) return secret.trim() !== "" && text.includes(secret.trim());
	if (original.length <= quoteLength) return ` ${reply} `.includes(` ${original} `);
	for (let at = 0; at + quoteLength <= reply.length; at++)
		if (original.includes(reply.slice(at, at + quoteLength))) return true;
	return false;
}

/**
 * A provider's text without anything from the request, apart from its `safe` options. Null when it may
 * still repeat some of it, or when the request is gone and there is nothing to compare with.
 */
export function withoutRequest(
	text: string,
	input: JsonObject | null,
	{ key = "", safe = [] }: { key?: string; safe?: Json[] } = {},
) {
	if (!input) return null;
	const secrets = textsIn(input)
		.filter((value) => !safe.includes(value))
		.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
	const clean = redact(text.slice(0, 4000), [key, ...secrets]);
	return secrets.some((secret) => quotes(clean, secret)) ? null : clean;
}
