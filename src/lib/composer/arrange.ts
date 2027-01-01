import type { Field } from "#lib/core/form/fields.ts";
import { kindFromName, mediaKinds } from "#lib/core/form/media.ts";
import { wordsOf } from "#lib/core/form/names.ts";
import { inputKinds, operationChoices } from "./capabilities.ts";

const secondary = (name: string) =>
	wordsOf(name).some((word) => /^(?:masks?|last|end|final|tail)$/.test(word));

/**
 * How special a file field is. The plain ones come first, on screen and for a file dropped anywhere:
 * `image_urls` before `reference_image_urls`, and a mask or an end frame only after the rest.
 */
export function mediaRank({ name, required, control }: Field) {
	const words = wordsOf(name);
	const single = !(control.kind === "media" && control.many);
	const steps = [!required, secondary(name), !kindFromName(name), single];
	return steps.reduce((rank, step) => rank * 2 + Number(step), 0) * 10 + Math.min(words.length, 9);
}

const mediaOrder = (field: Field) =>
	field.control.kind === "media"
		? mediaKinds.indexOf(field.control.accepts[0] ?? "image") * 1000 + mediaRank(field)
		: Number.MAX_SAFE_INTEGER;

const commonNames = [
	/^(?:video )?(?:duration|seconds|length)$/,
	/^(?:(?:keep original|enable|generate|preserve) )?(?:sound|audio)(?: enable| enabled)?$/,
	/^(?:aspect )?ratio$/,
	/^(?:(?:image|video|output) )?(?:size|resolution|quality)$/,
	/^(?:n|count|(?:image|video) count)$/,
];
/** The option's text says when it is needed. "`other` is required when" is about another option. */
const neededAtTimes = ({ help = "" }: Field) =>
	/(?<!\b(?:is|are|not) \**)\brequired\** (?:when|if|unless|in|for)\b/i.test(help);
function commonRank(field: Field) {
	const name = wordsOf(field.name).join(" ");
	return commonNames.findIndex((pattern) => pattern.test(name));
}

/** Splits a form into what most requests need and the rest, which starts folded. */
export function arrange(fields: Field[]) {
	const primary = new Set(
		fields.flatMap((field) =>
			field.control.kind === "media" && !secondary(field.name) ? inputKinds(field) : [],
		),
	);
	const onlyInput = (field: Field) => inputKinds(field).some((kind) => !primary.has(kind));
	const {
		prompt = [],
		requiredMedia = [],
		required = [],
		media = [],
		settings = [],
		more = [],
	} = Object.groupBy(fields, (field) => {
		const { kind } = field.control;
		if (kind === "text" && field.name === "prompt") return "prompt";
		const needed = field.required || neededAtTimes(field);
		if (kind === "media" || kind === "task") {
			if (needed) return "requiredMedia";
			if (kind === "media" && secondary(field.name) && !onlyInput(field)) return "more";
			return "media";
		}
		if ((needed && field.fallback === undefined) || operationChoices(field).length)
			return "required";
		if (onlyInput(field)) return "media";
		return needed || commonRank(field) >= 0 ? "settings" : "more";
	});
	const byKind = (a: Field, b: Field) => mediaOrder(a) - mediaOrder(b);
	const common = [
		...prompt,
		...requiredMedia.sort(byKind),
		...required,
		...media.sort(byKind),
		...settings.sort((a, b) => commonRank(a) - commonRank(b)),
	];
	// Folding one or two options away would hide more than it saves.
	return more.length > 2 ? { common, more } : { common: [...common, ...more], more: [] };
}
