import type { Field } from "../../core/form/fields";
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

export function textsIn(value: Json): string[] {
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
/** One Chinese or Japanese character says as much as a few letters. */
const weight = (word: string) =>
	/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(word) ? 2 : word.length;

/**
 * Words that everyone uses, providers included, so on their own they repeat nothing. Those that are
 * also names, such as "will", "may" and "max", are not among them.
 */
const ordinary = new Set(
	`a about above after again all also an and any are as at be been before below between both but by can
	cannot could did do does each either else for from get had has have he her here him his how if in into
	is it its just least less like me more most must my no not now of off on one only or other our out
	over own per same she should so some such than that the their them then there these they this those to
	too two under until up us use used very via was we were what when where which while who why with
	within without would yes yet you your account api aspect audio bad blocked change check code contain
	contains content credits description detected different duration error failed file files format found
	generate generated generation http id image images input invalid key length limit maximum message
	min minimum model models name names new number output photo picture please policy prompt provide
	provided quality ratio reference request resolution result safety second seconds sensitive set setting
	size style support supported system task text time timeout type unsupported upload url user valid value
	video videos violation word words wrong`.split(/\s+/),
);
const isTelling = (word: string) =>
	weight(word) >= 2 && !ordinary.has(word) && !/^\d{1,3}$/.test(word);

/** The shortest phrase of two words or more that starts at each word and has this many letters. */
function phrases(words: string[], letters: number) {
	return words.flatMap((_, start) => {
		let count = 0;
		for (let end = start; end < words.length; end++) {
			count += weight(words[end] ?? "");
			if (end === start || count < letters) continue;
			return [words.slice(start, end + 1)];
		}
		return [];
	});
}

/** This many characters in a row are a quote, also when they begin or end inside a word. */
const quoteLength = 12;
function sharesText(reply: string, original: string) {
	for (let at = 0; at + quoteLength <= reply.length; at++)
		if (original.includes(reply.slice(at, at + quoteLength))) return true;
	return false;
}

/**
 * Whether some of a private text is in `text`, in whatever case or punctuation. A `strict` check
 * rather finds too much: any two words in a row, a single word that says something, such as a name,
 * and one that was cut off.
 */
function quotes(text: string, secret: string, strict: boolean) {
	const [reply, original] = [` ${plain(text)} `, plain(secret)];
	// Only symbols, such as emoji.
	if (!original) return secret.trim() !== "" && text.includes(secret.trim());
	const words = original.split(" ");
	// Even ordinary words can make a name together.
	const parts = [original, ...phrases(words, strict ? 1 : 6).map((phrase) => phrase.join(" "))];
	if (strict) {
		parts.push(...words.filter(isTelling));
		const cut = [...text.toLowerCase().matchAll(/([\p{L}\p{N}]{3,})(?:…|\.{3})/gu)];
		if (cut.some(([, start = ""]) => words.some((word) => word.startsWith(start)))) return true;
	}
	return parts.some((part) => reply.includes(` ${part} `)) || sharesText(reply.trim(), original);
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
	const texts = textsIn(input);
	for (const value of safe) {
		// Only the option itself is safe. A prompt can hold the same words.
		const at = texts.findIndex((text) => text === value);
		if (at >= 0) texts.splice(at, 1);
	}
	const secrets = texts.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
	const clean = redact(text.slice(0, 4000), [key, ...secrets]);
	// The same letters can be encoded in several ways. Each comparison finds words the other misses.
	const same = (text: string) => text.normalize("NFKC");
	const repeats = secrets.some(
		(secret) => quotes(clean, secret, strict) || quotes(same(clean), same(secret), strict),
	);
	return repeats ? null : clean;
}
