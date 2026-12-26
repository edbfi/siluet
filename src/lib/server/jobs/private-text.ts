import type { Field } from "../../composer/fields";
import { isObject, type Json, type JsonObject } from "../../core/json";
import type { JsonSchema } from "../../core/schema";
import { redact } from "../redact";

/** `16:9`, `1024x1024` and the like, which a prompt could be as well. */
const sizeName = /size|ratio|resolution|dimension/i;
const size = /^\d{1,5}(?:\.\d{1,3})?\s?[:x×*]\s?\d{1,5}(?:\.\d{1,3})?$/;

function listedIn(schema: JsonSchema): Json[] {
	const { const: only, enum: choices = [], "x-suggestions": suggestions = [] } = schema;
	const parts = [schema.items ?? [], schema.oneOf ?? [], schema.anyOf ?? [], schema.allOf ?? []];
	const own = only === undefined ? [] : [only];
	return [...own, ...choices, ...suggestions, ...parts.flat().flatMap(listedIn)];
}

function isSafe(value: Json, listed: Json[], isSize: boolean): boolean {
	if (typeof value === "number" || typeof value === "boolean") return true;
	if (typeof value === "string") return (isSize && size.test(value)) || listed.includes(value);
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.every((entry) => isSafe(entry, listed, isSize))
	);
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
		return isSafe(value, listedIn(schema), sizeName.test(name)) ? [{ label: place, value }] : [];
	});
}

function textsIn(value: Json): string[] {
	if (typeof value === "string") return [value];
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
/** A phrase of two words or more, with this many letters, is a quote and not a coincidence. */
const phraseLength = 6;
/** One Chinese or Japanese character says as much as a few letters. */
const weight = (word: string) =>
	/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(word) ? 2 : word.length;

/** The shortest telling phrase that starts at each word. */
function phrases(words: string[]) {
	return words.flatMap((_, start) => {
		let letters = 0;
		for (let end = start; end < words.length; end++) {
			letters += weight(words[end] ?? "");
			if (end > start && letters >= phraseLength) return words.slice(start, end + 1).join(" ");
		}
		return [];
	});
}

/** Words that providers use themselves, so one of them alone repeats nothing. */
const ordinary = new Set(
	`about above after again also been before below between both cannot could does each either else from
	have here into just least less like more most must only other over same should some such than that
	their them then there these they this those under until very were what when where which while will
	with within without would your account aspect audio change check contain contains content credits
	description detected different duration error failed file files format found generate generated
	generation input image images invalid length limit maximum message minimum model models number
	output photo picture please policy prompt provide provided quality ratio reference request
	resolution result safety second seconds setting size style support supported system task text
	time timeout type unsupported upload user valid value video videos violation words wrong`.split(
		/\s+/,
	),
);

/**
 * Whether some of a private text is in `text`, in whatever case or punctuation. A `strict` check also
 * finds a single telling word, such as a name.
 */
function quotes(text: string, secret: string, strict: boolean) {
	const [reply, original] = [` ${plain(text)} `, plain(secret)];
	// Only symbols, such as emoji.
	if (!original) return secret.trim() !== "" && text.includes(secret.trim());
	const words = original.split(" ");
	const telling = strict ? words.filter((word) => word.length >= 4 && !ordinary.has(word)) : [];
	return [original, ...phrases(words), ...telling].some((part) => reply.includes(` ${part} `));
}

/**
 * A provider's text without anything from the request, apart from its `safe` options. Null when it may
 * still repeat some of it, or when the request is gone and there is nothing to compare with.
 */
export function withoutRequest(
	text: string,
	input: JsonObject | null,
	{ key = "", safe = [], strict = false }: { key?: string; safe?: Json[]; strict?: boolean } = {},
) {
	if (!input) return null;
	const secrets = textsIn(input)
		.filter((value) => !safe.includes(value))
		.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
	const clean = redact(text.slice(0, 4000), [key, ...secrets]);
	return secrets.some((secret) => quotes(clean, secret, strict)) ? null : clean;
}
