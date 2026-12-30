import type { Field } from "#lib/core/form/fields.ts";
import { kindFromName, mediaKinds } from "#lib/core/form/media.ts";
import { wordsOf } from "#lib/core/form/names.ts";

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
