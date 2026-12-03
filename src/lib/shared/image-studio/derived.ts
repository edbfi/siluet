// The composer draft and wire request of a Queue-eligible derived Poyo.ai image row
// (poyo-queue.json): text-to-image, or an edit with ordered references. The browser and the
// server validate the same draft against the same row: strict keys, offered values only, the
// row's combinations, its prompt limits and its reference range. The server then re-validates
// the serialized body against both pinned schemas.
import { combinationApplies, matchLabel, refusedBy } from "../media-catalog/combination";
import { canonicalSize, customSizeError, isCustomSizeMatch } from "../media-catalog/custom-size";
import { nearestTier, tierField, tierRank, verifiedRatio } from "../media-catalog/largest-output";
import type {
	ImageQueueOperation,
	ImageQueueRow,
	QueueField,
	ValueMatch,
} from "../media-catalog/queue-row";
import {
	closestValue,
	knownRatio,
	linkShapeLine,
	type RatioInput,
	type Shape,
} from "../media-catalog/ratio-match";
import { filePlaceholder, slotPlaceholder } from "./file-edit";
import {
	capitalised,
	localReferenceCap,
	parseReferenceUrl,
	publicReferenceUrlError,
	repeatMessage,
	slotLabel,
	uploadLimitMessage,
} from "./references";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** One ordered reference: a public URL, or a local file staged and uploaded before the edit. */
export type DerivedReference = { kind: "url"; url: string } | { kind: "file" };

export type DerivedDraft = {
	model: string;
	operation: ImageQueueOperation;
	prompt: string;
	/** One value per field the row sends; an empty optional field is left out. */
	options: Record<string, Json>;
	/** The ordered references, on a row that sends them. */
	references?: DerivedReference[];
	/**
	 * The second-role references (Ideogram's `reference_image_urls`), on a row that takes them.
	 * Their positions run on from the references'. An empty list is never sent, so a draft may leave
	 * it out.
	 */
	guides?: DerivedReference[];
};

type Errors = Partial<Record<string, string>>;
export type DerivedValidation = { ok: true; draft: DerivedDraft } | { ok: false; errors: Errors };

const submitUrl = "https://api.poyo.ai/api/generate/submit";
const draftKeys = ["model", "operation", "prompt", "options"];
const placeholderHost = new URL(filePlaceholder).hostname;

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** A field's wire name as Review and errors say it: `output_format` is "output format". */
export const fieldLabel = (wire: string) => wire.replaceAll("_", " ");

/** A new draft on the row's preselected values, with an empty prompt. */
export function createDerivedDraft(row: ImageQueueRow, prompt = ""): DerivedDraft {
	return {
		model: row.key.model,
		operation: row.key.operation,
		prompt,
		options: Object.fromEntries(
			row.fields
				.filter((field) => !field.optional)
				.map((field) => [field.wire, field.preselect as Json]),
		),
		...(row.references && { references: [] }),
		...(row.guides && { guides: [] }),
	};
}

type Checked =
	| { ok: true; references: DerivedReference[]; guides?: DerivedReference[] }
	| { ok: false; errors: Errors };

/**
 * The draft's references and any guides, checked against the row's ranges, or the errors Review
 * shows: at most 10 local files across both (S:59), each slot a public URL or a file, and no URL
 * in two slots of either role. With guides, each slot is named by its role.
 */
function referencesOf(row: ImageQueueRow, value: unknown, extra: unknown): Checked {
	const range = row.references as NonNullable<ImageQueueRow["references"]>;
	const guides = row.guides;
	const count = guides
		? range.min === 1 && range.max === 1
			? "Add the source image."
			: `Add ${range.min}–${range.max} source images.`
		: range.min === range.max
			? `Add ${range.min} reference ${range.min === 1 ? "image" : "images"}.`
			: `Add ${range.min}–${range.max} reference images.`;
	if (!Array.isArray(value) || value.length < range.min || value.length > range.max)
		return { ok: false, errors: { references: count } };
	const second = extra === undefined ? [] : extra;
	if (
		guides &&
		(!Array.isArray(second) || second.length < guides.min || second.length > guides.max)
	)
		return { ok: false, errors: { guides: `Add at most ${guides.max} reference images.` } };
	const extras = Array.isArray(second) ? (second as unknown[]) : [];
	const slots: unknown[] = [...value, ...extras];
	// Poyo.ai uploads at most 10 files for one request; the rest must be public URLs (S:59).
	const files = slots.filter((reference) => plain(reference) && reference.kind === "file").length;
	if (files > localReferenceCap)
		return { ok: false, errors: { references: uploadLimitMessage(files - localReferenceCap) } };
	const sources = guides ? { references: value.length, guides: extras.length } : undefined;
	const group = (position: number) => (position > value.length ? "guides" : "references");
	const checked: DerivedReference[] = [];
	const seen = new Map<string, number>();
	for (const [index, reference] of slots.entries()) {
		const position = index + 1;
		const label = capitalised(slotLabel(position, sources, "reference image"));
		const invalid = {
			ok: false as const,
			errors: { [group(position)]: `${label}. ${publicReferenceUrlError}` },
		};
		if (!plain(reference)) return invalid;
		if (reference.kind === "file" && Object.keys(reference).length === 1) {
			checked.push({ kind: "file" });
			continue;
		}
		if (
			reference.kind !== "url" ||
			Object.keys(reference).length !== 2 ||
			typeof reference.url !== "string"
		)
			return invalid;
		const parsed = parseReferenceUrl(reference.url);
		if (!parsed || parsed.hostname === placeholderHost) return invalid;
		const first = seen.get(parsed.url);
		if (first !== undefined)
			return {
				ok: false,
				errors: { [group(position)]: repeatMessage(first, position, sources, "reference image") },
			};
		seen.set(parsed.url, position);
		checked.push({ kind: "url", url: parsed.url });
	}
	return {
		ok: true,
		references: checked.slice(0, value.length),
		...(extra !== undefined && { guides: checked.slice(value.length) }),
	};
}

/** Why one field's value is refused, or null. */
function fieldError(field: QueueField, value: unknown) {
	const label = fieldLabel(field.wire);
	if (field.kind === "enum") {
		if (field.values?.some((offered) => offered === value)) return null;
		// A custom WIDTHxHEIGHT is offered only on a field whose custom range is qualified.
		if (field.custom && canonicalSize(value))
			return customSizeError(field.custom, value)
				? `Use a listed ${label} or a WIDTHxHEIGHT within this model's documented range.`
				: null;
		return field.custom
			? `Choose a listed ${label}, or type WIDTHxHEIGHT as two whole numbers.`
			: `Choose a ${label} this model offers.`;
	}
	if (field.kind === "boolean")
		return typeof value === "boolean" ? null : `Choose on or off for ${label}.`;
	const whole =
		typeof value === "number" &&
		Number.isSafeInteger(value) &&
		(field.min === undefined || value >= field.min) &&
		(field.max === undefined || value <= field.max);
	if (whole) return null;
	return field.wire === "seed"
		? "Use a whole number seed, or leave it empty."
		: `Use a whole number from ${field.min ?? "any"} to ${field.max ?? "any"} for ${label}.`;
}

/** Validates a draft for one queue row, in the browser and on the server alike. */
export function validateDerivedDraft(row: ImageQueueRow, value: unknown): DerivedValidation {
	const keys = row.references ? [...draftKeys, "references"] : draftKeys;
	// Only a row with a second-role input takes guides, and a draft there may leave them out.
	const allowed = row.guides ? [...keys, "guides"] : keys;
	if (
		!plain(value) ||
		keys.some((key) => !Object.hasOwn(value, key)) ||
		Object.keys(value).some((key) => !allowed.includes(key)) ||
		value.model !== row.key.model ||
		value.operation !== row.key.operation ||
		typeof value.prompt !== "string" ||
		!plain(value.options)
	)
		return { ok: false, errors: { draft: "Choose an image model and its options again." } };
	const options = value.options;
	const wires = row.fields.map((field) => field.wire);
	if (Object.keys(options).some((key) => !wires.includes(key)))
		return { ok: false, errors: { options: "Use only this model's options." } };
	const errors: Errors = {};
	const prompt = value.prompt.trim();
	const length = Array.from(prompt).length;
	const { min, max, optional } = row.prompt;
	if (optional && length > max)
		errors.prompt = `Use up to ${max.toLocaleString("en-US")} characters for this model, or leave the prompt empty.`;
	else if (!optional && (!prompt || length < min || length > max))
		errors.prompt = `Use ${min.toLocaleString("en-US")}–${max.toLocaleString("en-US")} characters for this model.`;
	let references: DerivedReference[] | undefined;
	let guides: DerivedReference[] | undefined;
	if (row.references) {
		const checked = referencesOf(row, value.references, value.guides);
		if (checked.ok) ({ references, guides } = checked);
		else Object.assign(errors, checked.errors);
	}
	const chosen: Record<string, Json> = {};
	for (const field of row.fields) {
		if (!Object.hasOwn(options, field.wire)) {
			if (!field.optional) errors[field.wire] = fieldError(field, undefined) as string;
			continue;
		}
		const error = fieldError(field, options[field.wire]);
		if (error) errors[field.wire] = error;
		else chosen[field.wire] = options[field.wire] as Json;
	}
	for (const combination of row.combinations) {
		if (!combinationApplies(combination, chosen)) continue;
		for (const [wire, values] of Object.entries(combination.refuses))
			if (refusedBy(values, chosen[wire]) && !errors[wire]) {
				const [whenWire] = Object.keys(combination.when);
				// A field refused whatever its value is named; a refused value is named itself.
				const anyValue = values.some((value) => matchLabel(value) === "any value");
				const refused = anyValue ? fieldLabel(wire) : String(chosen[wire]);
				errors[wire] =
					`This model does not offer ${refused} with a ${String(chosen[whenWire])} ${fieldLabel(whenWire)}.`;
			}
	}
	if (Object.keys(errors).length) return { ok: false, errors };
	return {
		ok: true,
		draft: {
			model: row.key.model,
			operation: row.key.operation,
			prompt,
			options: chosen,
			...(references && { references }),
			...(guides && { guides }),
		},
	};
}

type DerivedInput = {
	enable_safety_checker?: false;
	prompt?: string;
	image_urls?: string[];
	reference_image_urls?: string[];
} & Record<string, Json>;

/**
 * The exact request template a validated draft sends: the prompt (omitted when optional and
 * empty), its options in field order (an empty optional field is left out), the row's fixed values,
 * `image_urls` in slot order with `slotPlaceholder(n)` for each local file, then any guides in
 * `reference_image_urls` by their global positions (left out when empty), `n: 1` where the row
 * has a count field, and the D4 field as `false` unless the row is closed-absent. No defaults are
 * added.
 */
export function buildDerivedTemplate(row: ImageQueueRow, draft: DerivedDraft) {
	const options = Object.fromEntries(
		row.fields
			.filter((field) => Object.hasOwn(draft.options, field.wire))
			.map((field) => [field.wire, draft.options[field.wire]]),
	);
	const references = draft.references?.map((reference, index) =>
		reference.kind === "url" ? reference.url : slotPlaceholder(index + 1),
	);
	const offset = references?.length ?? 0;
	const guides = draft.guides?.map((reference, index) =>
		reference.kind === "url" ? reference.url : slotPlaceholder(offset + index + 1),
	);
	return {
		method: "POST",
		url: submitUrl,
		body: {
			model: row.key.model,
			input: {
				...((draft.prompt || !row.prompt.optional) && { prompt: draft.prompt }),
				...options,
				...row.fixed,
				...(references && { image_urls: references }),
				...(guides?.length && { reference_image_urls: guides }),
				...(row.count === 1 && { n: 1 }),
				// A closed-absent row omits the field after its acknowledgement (spec, D4).
				...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
			} as DerivedInput,
		},
	} as const;
}

export type DerivedRequest = ReturnType<typeof buildDerivedTemplate>;

/** The exact request of a draft whose references are all public URLs. */
export function buildDerivedRequest(row: ImageQueueRow, draft: DerivedDraft): DerivedRequest {
	if ([...(draft.references ?? []), ...(draft.guides ?? [])].some(({ kind }) => kind === "file"))
		throw new Error("A local reference needs its upload before the request can be built.");
	return buildDerivedTemplate(row, draft);
}

/**
 * The template with each file slot's placeholder replaced by its upload's hosted URL, by 1-based
 * global slot position across `image_urls` and then `reference_image_urls`, or null when any slot
 * has no URL. The template itself is left unchanged.
 */
export function fillTemplate(
	template: DerivedRequest,
	uploads: Readonly<Record<number, string>>,
): DerivedRequest | null {
	const { image_urls: urls, reference_image_urls: guides } = template.body.input;
	if (!urls) return template;
	const fill = (list: readonly string[], offset: number) => {
		const filled: string[] = [];
		for (const [index, url] of list.entries()) {
			const position = offset + index + 1;
			if (url !== slotPlaceholder(position)) {
				filled.push(url);
				continue;
			}
			const hosted = uploads[position];
			if (typeof hosted !== "string") return null;
			filled.push(hosted);
		}
		return filled;
	};
	const image_urls = fill(urls, 0);
	const reference_image_urls = guides && fill(guides, urls.length);
	if (!image_urls || reference_image_urls === null) return null;
	return {
		...template,
		body: {
			...template.body,
			input: {
				...template.body.input,
				image_urls,
				...(reference_image_urls && { reference_image_urls }),
			},
		},
	};
}

/** One field a new choice moved off a value the row's combinations now refuse. */
export type ResetChange = {
	readonly wire: string;
	readonly from: Json;
	/** The field's first value not refused, or undefined when an optional field was left out. */
	readonly to?: Json;
	/** The choice that refused it. */
	readonly because: { readonly wire: string; readonly value: Json };
};

/**
 * A shape field the creator did not choose, and the shape it follows (G15): null while unknown,
 * when only a tier's verified ratio applies.
 */
export type RatioMatch = { readonly wire: string; readonly shape: Shape | null };

/**
 * Options after one choice, with every other field the choice refuses moved to its first value
 * that no applying combination refuses, or left out when it is optional. Poyo.ai's own page does
 * this: picking size auto resets a prior 2K to 1K. A tier field moves to its nearest allowed tier
 * instead, a tie going up (G16): 1:1 moves 4K to 2K. A reset can refuse a further field in turn
 * (transparent moves jpeg to png, and png leaves out compression), so resets cascade from every
 * field changed so far, never back onto the field just chosen. With `match`, a matched shape
 * field is then matched again to the new options (G15), and any change to it is one entry.
 */
export function chooseOption(
	row: ImageQueueRow,
	options: Readonly<Record<string, Json>>,
	wire: string,
	value: Json,
	match?: RatioMatch,
) {
	const next: Record<string, Json> = { ...options, [wire]: value };
	const changes: ResetChange[] = [];
	const changed = [wire];
	// Each pass resets at least one field, so a pass per field bounds the cascade.
	for (let pass = 0; pass <= row.fields.length; pass++) {
		const reset = nextReset(row, next, changed, wire);
		if (!reset) break;
		const { target, field, because } = reset;
		const current = next[target];
		const refused = row.combinations
			.filter((combination) => combinationApplies(combination, next))
			.flatMap((combination) => combination.refuses[target] ?? []);
		const allows = (candidate: Json) => !refusedBy(refused, candidate);
		const allowed =
			(tierField(row.fields) === field ? nearestTier(field, current, allows) : undefined) ??
			(field.values ?? []).find(allows);
		if (field.optional || allowed === undefined) delete next[target];
		else next[target] = allowed;
		changes.push({
			wire: target,
			from: current as Json,
			...(next[target] !== undefined && { to: next[target] }),
			because: { wire: because, value: next[because] as Json },
		});
		if (!changed.includes(target)) changed.push(target);
	}
	if (!match || match.wire === wire) return { options: next, changes };
	const target = ratioFor(row, next, match.shape);
	if (target?.value === undefined && target) delete next[match.wire];
	else if (target) next[match.wire] = target.value as Json;
	return { options: next, changes: oneChange(changes, options, next, match.wire, wire) };
}

/** The changes with every move of `field` folded into one, from its original value; none if equal. */
function oneChange(
	changes: readonly ResetChange[],
	options: Readonly<Record<string, Json>>,
	next: Readonly<Record<string, Json>>,
	field: string,
	because: string,
): ResetChange[] {
	const from = options[field];
	const to = next[field];
	const at = changes.findIndex((change) => change.wire === field);
	const rest = changes.filter((change) => change.wire !== field);
	if (from === to) return rest;
	const entry = {
		wire: field,
		from,
		...(to !== undefined && { to }),
		because: { wire: because, value: next[because] },
	};
	rest.splice(at < 0 ? rest.length : at, 0, entry);
	return rest;
}

/** The field the matcher sets on an edit: `aspect_ratio`, otherwise `size` (G15). */
export function shapeField(row: ImageQueueRow) {
	if (!row.references) return undefined;
	const enums = row.fields.filter((field) => field.kind === "enum");
	return (
		enums.find((field) => field.wire === "aspect_ratio") ??
		enums.find((field) => field.wire === "size")
	);
}

/**
 * Whether the shape field can take a value with nothing else moving: no applying combination
 * refuses it, and choosing it refuses no other field, so the tier never changes (G15).
 */
function ratioPasses(
	row: ImageQueueRow,
	options: Readonly<Record<string, Json>>,
	wire: string,
	value: Json,
) {
	// The values of `wire` an applying combination refuses beside the others, as Review disables them.
	const refused = row.combinations
		.filter((combination) => combinationApplies(combination, options))
		.flatMap((combination) => combination.refuses[wire] ?? []);
	if (refusedBy(refused, value)) return false;
	return chooseOption(row, options, wire, value).changes.length === 0;
}

/** What the shape field follows: a value, or `undefined` to leave an optional field out. */
export type RatioTarget = {
	readonly wire: string;
	readonly value: Json | undefined;
	/** False where matching is skipped and the value returns to the tier's verified ratio. */
	readonly matched: boolean;
};

/**
 * The value an edit's shape field takes for reference 1's shape (G15): its documented follow value,
 * else the closest offered ratio that passes the filter. Matching is skipped while the field holds
 * a ranked tier (Seedream 4.5's `4K`), and at a tier with a verified entry, whose verified ratio it
 * returns instead. Null when nothing applies: no shape field, an unknown shape or no candidate.
 */
export function ratioFor(
	row: ImageQueueRow,
	options: Readonly<Record<string, Json>>,
	shape: Shape | null | undefined,
): RatioTarget | null {
	const field = shapeField(row);
	if (!field || tierRank(options[field.wire])?.kind === "label") return null;
	const verified = verifiedRatio(row.fields, options, field.wire);
	if (verified)
		return verified.value === undefined
			? null
			: { wire: field.wire, value: verified.value, matched: false };
	if (knownRatio(shape) === null) return null;
	if (field.follows === "omit") return { wire: field.wire, value: undefined, matched: true };
	const passes = (value: Json) => ratioPasses(row, options, field.wire, value);
	if (field.follows && passes(field.follows))
		return { wire: field.wire, value: field.follows, matched: true };
	const value = closestValue(field.values ?? [], shape, field.preselect, passes);
	return value === undefined ? null : { wire: field.wire, value, matched: true };
}

/**
 * The status line on a closest-ratio edit whose reference 1 is a link (G15), or "": never on a
 * follow row, and not while matching is skipped (the size holds a tier, or the tier has a
 * verified entry).
 */
export function linkLineFor(
	row: ImageQueueRow,
	options: Readonly<Record<string, Json>>,
	input: RatioInput,
) {
	const field = shapeField(row);
	if (!field || field.follows || input.kind !== "link") return "";
	if (tierRank(options[field.wire])?.kind === "label") return "";
	if (verifiedRatio(row.fields, options, field.wire)) return "";
	return linkShapeLine("reference 1", fieldLabel(field.wire));
}

/**
 * Whether a custom size still being typed (empty after Custom, or not yet WIDTHxHEIGHT) falls under
 * a refusal of every custom size. A narrowed refusal (above some pixels) cannot judge it yet.
 */
const typingRefused = (field: QueueField, refused: readonly ValueMatch[], current: Json) =>
	!!field.custom &&
	typeof current === "string" &&
	!field.values?.includes(current) &&
	!canonicalSize(current) &&
	refused.some((match) => isCustomSizeMatch(match) && Object.keys(match).length === 1);

/** The first field a combination triggered by a changed field refuses, if any. */
function nextReset(
	row: ImageQueueRow,
	options: Readonly<Record<string, Json>>,
	changed: readonly string[],
	chosen: string,
) {
	for (const combination of row.combinations) {
		const because = changed.find((wire) => Object.hasOwn(combination.when, wire));
		if (because === undefined || !combinationApplies(combination, options)) continue;
		for (const [target, refused] of Object.entries(combination.refuses)) {
			const current = options[target];
			if (target === chosen || current === undefined) continue;
			const field = row.fields.find((candidate) => candidate.wire === target);
			if (field && (refusedBy(refused, current) || typingRefused(field, refused, current)))
				return { target, field, because };
		}
	}
	return undefined;
}

/** The status line a reset announces, for example "Resolution changed to 1K: auto uses 1K". */
export function resetAnnouncement({ wire, to, because }: ResetChange) {
	const label = fieldLabel(wire).replace(/^./, (first) => first.toUpperCase());
	return to === undefined
		? `${label} left out: this model does not offer it with a ${String(because.value)} ${fieldLabel(because.wire)}.`
		: `${label} changed to ${String(to)}: ${String(because.value)} uses ${String(to)}.`;
}

/** The help under an optional field: what leaving it empty does. */
export function optionalHelp(field: QueueField) {
	if (field.wire === "seed") return "Leave it empty for a random seed.";
	return field.omitted
		? `Leave it empty for the model default: ${field.omitted}.`
		: "Leave it empty for the model default.";
}
