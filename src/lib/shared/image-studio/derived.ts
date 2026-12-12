// The composer draft and wire request of a Queue-eligible derived Poyo.ai image row
// (poyo-queue.json): text-to-image, or an edit with ordered references. The browser and the
// server validate the same draft against the same row: strict keys, offered values only, the
// row's combinations, its prompt limits and its reference range. The server then re-validates
// the serialized body against both pinned schemas.

import {
	combinationApplies,
	matchesValue,
	matchLabel,
	refusedBy,
} from "../media-catalog/combination";
import {
	canonicalSize,
	customSizeError,
	isCustomSizeMatch,
	typedRatioError,
} from "../media-catalog/custom-size";
import { imageCountFor, imagesField } from "../media-catalog/image-counts";
import { nearestTier, tierField, tierRank, verifiedRatio } from "../media-catalog/largest-output";
import { promptOptimizationWire } from "../media-catalog/prompt-optimization";
import type {
	ComposerRow,
	ImageQueueOperation,
	ImageQueueRow,
	QueueField,
	QueueReferences,
	ValueMatch,
} from "../media-catalog/queue-row";
import {
	closestValue,
	knownRatio,
	linkShapeLine,
	type RatioInput,
	type Shape,
} from "../media-catalog/ratio-match";
import type { StageShape } from "../media-staging/descriptor";
import { fileByteLimit, filePlaceholder, slotPlaceholder } from "./file-edit";
import {
	capitalised,
	localReferenceLimit,
	parseReferenceUrl,
	publicReferenceUrlError,
	repeatMessage,
	slotLabel,
	uploadLimitMessageFor,
} from "./references";
import { buildToapisDerivedTemplate } from "./toapis-derived";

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

/** The effective prompt cap in code points, including a reference-count rule. */
export function derivedPromptLimit(row: ComposerRow, referenceCount: number) {
	const rule = row.references?.prompt;
	return rule && referenceCount >= rule.from
		? Math.min(row.prompt.max, rule.maxCodePoints)
		: row.prompt.max;
}

/** A prepared file has to fit both the upload route and the model. */
export function referenceFileByteLimit(provider: "poyo" | "toapis", references?: QueueReferences) {
	return Math.min(fileByteLimit[provider], references?.file?.maxBytes ?? Infinity);
}

/** Why a prepared local reference's oriented shape is out of the model's range. */
export function referenceFileShapeError(
	references: QueueReferences | undefined,
	shape: StageShape,
) {
	const limits = references?.file;
	return limits ? customSizeError(limits, `${shape.width}x${shape.height}`) : null;
}

const submitUrl = "https://api.poyo.ai/api/generate/submit";
const draftKeys = ["model", "operation", "prompt", "options"];
const placeholderHost = new URL(filePlaceholder).hostname;

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * A field's wire name as Review and errors say it: `output_format` is "output format", a ToAPIs
 * `metadata.resolution` is "resolution", and the count `n` is "images".
 */
export function fieldLabel(wire: string) {
	if (wire === "n") return "images";
	if (wire === "max_images") return "maximum images";
	if (wire === "text_recognition") return "recognize text";
	if (wire === promptOptimizationWire) return "prompt optimization";
	if (wire === "metadata.systemInstruction") return "system instruction";
	if (wire === "metadata.personGeneration") return "person generation";
	return wire.replace(/^metadata\./, "").replaceAll("_", " ");
}

/** Whether a field is refused whatever its value: `{any: true}` among a list of matchers. */
const refusesAny = (matches: readonly ValueMatch[] | undefined) =>
	!!matches?.some((match) => matchLabel(match) === "any value");

/**
 * A new draft on the row's preselected values, with an empty prompt. A field the start leaves out
 * by mode is omitted: a non-optional field an applying combination refuses outright (G10a D15),
 * until nothing changes.
 */
export function createDerivedDraft(row: ComposerRow, prompt = ""): DerivedDraft {
	const options: Record<string, Json> = Object.fromEntries(
		row.fields
			.filter((field) => !field.optional)
			.map((field) => [field.wire, field.preselect as Json]),
	);
	for (let pass = 0; pass <= row.fields.length; pass++) {
		const omitted = row.fields.find(
			(field) =>
				Object.hasOwn(options, field.wire) &&
				row.combinations.some(
					(combination) =>
						combinationApplies(combination, options) && refusesAny(combination.refuses[field.wire]),
				),
		);
		if (!omitted) break;
		delete options[omitted.wire];
	}
	return {
		model: row.key.model,
		operation: row.key.operation,
		prompt,
		options,
		...(row.references && { references: [] }),
		...(row.guides && { guides: [] }),
	};
}

/**
 * The options with a missing `n` on an Images key at the admission's minimum: one image, or two
 * on a series or sequential set (multi-output image sets spec, S1b, S9, T3). Validation and Review
 * both read it, so Review states the count the request sends. An explicit count stays as typed.
 */
export function withImages<Options extends Readonly<Record<string, unknown>>>(
	row: Parameters<typeof imagesField>[0] & { readonly key: Parameters<typeof imageCountFor>[0] },
	options: Options,
): Options {
	const admission = imageCountFor(row.key);
	const images = admission && imagesField(row);
	return images && !Object.hasOwn(options, images.wire)
		? { ...options, [images.wire]: admission.min ?? 1 }
		: options;
}

type Checked =
	| { ok: true; references: DerivedReference[]; guides?: DerivedReference[] }
	| { ok: false; errors: Errors };

/**
 * The draft's references and any guides, checked against the row's ranges, or the errors Review
 * shows: at most 10 local files across both (S:59), each slot a public URL or a file, and no URL
 * in two slots of either role. With guides, each slot is named by its role.
 */
function referencesOf(row: ComposerRow, value: unknown, extra: unknown): Checked {
	const range = row.references as NonNullable<ComposerRow["references"]>;
	const guides = row.guides;
	const count = guides
		? range.min === 1 && range.max === 1
			? "Add the source image."
			: `Add ${range.min}–${range.max} source images.`
		: range.min === range.max
			? `Add ${range.min} reference ${range.min === 1 ? "image" : "images"}.`
			: range.min === 0
				? `Add at most ${range.max} reference images.`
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
	const localLimit = localReferenceLimit(row.key.provider, range.localMax);
	if (files > localLimit)
		return {
			ok: false,
			errors: {
				references: uploadLimitMessageFor(row.key.provider, files - localLimit, localLimit),
			},
		};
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
		// A typed W:H ratio is offered only on a field whose page types one (ToAPIs H3).
		if (field.ratio)
			return typedRatioError(field.ratio, value)
				? `Choose a listed ${label}, or type W:H with whole numbers from 1 to ${field.ratio.maxComponent}, at most ${field.ratio.maxAspect}:1.`
				: null;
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
	if (field.kind === "free-text" && field.maxLength !== undefined)
		return typeof value === "string" && [...value].length <= field.maxLength
			? null
			: `Use up to ${field.maxLength} characters for ${label}.`;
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
export function validateDerivedDraft(row: ComposerRow, value: unknown): DerivedValidation {
	// A row whose references may be left out (the Kling series, S9) takes a draft without them.
	const unreferenced = row.references?.min === 0;
	const keys = row.references && !unreferenced ? [...draftKeys, "references"] : draftKeys;
	// Only a row with a second-role input takes guides, and a draft there may leave them out.
	const allowed = [
		...keys,
		...(unreferenced ? ["references"] : []),
		...(row.guides ? ["guides"] : []),
	];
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
	const admission = imageCountFor(row.key);
	const images = admission && imagesField(row);
	const options = withImages(row, value.options);
	const wires = row.fields.map((field) => field.wire);
	if (Object.keys(options).some((key) => !wires.includes(key)))
		return { ok: false, errors: { options: "Use only this model's options." } };
	const errors: Errors = {};
	const prompt = value.prompt.trim();
	const length = Array.from(prompt).length;
	const { min, optional } = row.prompt;
	const max = derivedPromptLimit(
		row,
		Array.isArray(value.references) ? value.references.length : 0,
	);
	if (optional && length > max)
		errors.prompt = `Use up to ${max.toLocaleString("en-US")} characters for this model, or leave the prompt empty.`;
	else if (!optional && (!prompt || length < min || length > max))
		errors.prompt = `Use ${min.toLocaleString("en-US")}–${max.toLocaleString("en-US")} characters for this model.`;
	let references: DerivedReference[] | undefined;
	let guides: DerivedReference[] | undefined;
	if (row.references && (!unreferenced || Object.hasOwn(value, "references"))) {
		const checked = referencesOf(row, value.references, value.guides);
		if (checked.ok) ({ references, guides } = checked);
		else Object.assign(errors, checked.errors);
	}
	const chosen: Record<string, Json> = {};
	const missing: QueueField[] = [];
	for (const field of row.fields) {
		if (!Object.hasOwn(options, field.wire)) {
			if (!field.optional) missing.push(field);
			continue;
		}
		const value = options[field.wire];
		if (field.kind === "free-text" && field.optional && typeof value === "string" && !value.trim())
			continue;
		const error = fieldError(field, value);
		if (error) errors[field.wire] = error;
		else chosen[field.wire] = value as Json;
	}
	// A non-optional field may be missing only where the complete draft leaves it out by mode: a
	// combination that applies refuses it outright. A custom size still being typed counts as
	// custom here, so its own error is the draft's only one (G10a D15, final revision 1).
	for (const field of missing)
		if (!leftOut(row, options as Record<string, Json>, field.wire))
			errors[field.wire] = fieldError(field, undefined) as string;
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
	// A documented bound on references and images together (`seedream-4.md:26`) caps Images.
	const total = admission?.total;
	const n = images && chosen[images.wire];
	if (
		images &&
		total !== undefined &&
		references &&
		typeof n === "number" &&
		references.length + n > total
	) {
		const sources = `${references.length} reference ${references.length === 1 ? "image" : "images"}`;
		errors[images.wire] =
			`Use at most ${total - references.length} images with ${sources}. This model takes at most ${total} references and images together.`;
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
export function buildDerivedTemplate(row: ComposerRow, draft: DerivedDraft) {
	// Images is the count, so it is sent where the count goes (multi-output image sets spec).
	const images = imagesField(row);
	const options = Object.fromEntries(
		row.fields
			.filter((field) => field !== images && Object.hasOwn(draft.options, field.wire))
			.map((field) => [field.wire, draft.options[field.wire]]),
	);
	const count = images ? draft.options[images.wire] : row.count;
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
				// A series without references leaves `image_urls` out: text-to-image mode.
				...(references?.length && { image_urls: references }),
				...(guides?.length && { reference_image_urls: guides }),
				...(count !== null && count !== undefined && { n: count }),
				// A closed-absent row omits the field after its acknowledgement (spec, D4).
				...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
			} as DerivedInput,
		},
	} as const;
}

export type DerivedRequest = ReturnType<typeof buildDerivedTemplate>;
export type ToapisDerivedRequest = ReturnType<typeof buildToapisDerivedTemplate>;

export function derivedPricedInput(
	request: DerivedRequest | ToapisDerivedRequest,
): Readonly<Record<string, unknown>> {
	if (request.url === "https://api.poyo.ai/api/generate/submit") return request.body.input;
	const { model: _model, ...options } = request.body;
	return options;
}
export function buildDerivedFor(
	row: ComposerRow,
	draft: DerivedDraft,
): DerivedRequest | ToapisDerivedRequest {
	if (row.key.provider === "toapis") return buildToapisDerivedTemplate(row, draft);
	return buildDerivedTemplate(row, draft);
}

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
): DerivedRequest | null;
export function fillTemplate(
	template: ToapisDerivedRequest,
	uploads: Readonly<Record<number, string>>,
): ToapisDerivedRequest | null;
export function fillTemplate(
	template: DerivedRequest | ToapisDerivedRequest,
	uploads: Readonly<Record<number, string>>,
): DerivedRequest | ToapisDerivedRequest | null;
export function fillTemplate(
	template: DerivedRequest | ToapisDerivedRequest,
	uploads: Readonly<Record<number, string>>,
): DerivedRequest | ToapisDerivedRequest | null {
	const fill = (list: readonly string[], offset: number) => {
		const filled: string[] = [];
		for (const [index, url] of list.entries()) {
			const position = offset + index + 1;
			const hosted = url === slotPlaceholder(position) ? uploads[position] : url;
			if (typeof hosted !== "string") return null;
			filled.push(hosted);
		}
		return filled;
	};
	if (template.url !== submitUrl) {
		if (!template.body.image_urls) return template;
		const image_urls = fill(template.body.image_urls, 0);
		return image_urls && { ...template, body: Object.assign({}, template.body, { image_urls }) };
	}
	const { image_urls: urls, reference_image_urls: guides } = template.body.input;
	if (!urls) return template;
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

/**
 * One field a new choice moved: off a value the row's combinations now refuse, or back from being
 * left out by mode (G10a D15), when it has no `from`.
 */
export type ResetChange = {
	readonly wire: string;
	/** The value it held, or undefined when the field returns after being left out. */
	readonly from?: Json;
	/** The field's first value not refused, or undefined when an optional field was left out. */
	readonly to?: Json;
	/** The choice that refused it: undefined when a field was cleared to its model default. */
	readonly because: { readonly wire: string; readonly value: Json | undefined };
};

/**
 * A shape field the creator did not choose, and the shape it follows (G15): null while unknown,
 * when only a tier's verified ratio applies.
 */
export type RatioMatch = { readonly wire: string; readonly shape: Shape | null };

/** A field's values to move to: an enum's listed values, a boolean's preselect then the other. */
function candidates(field: QueueField): Json[] {
	if (field.kind === "boolean") {
		const start = field.preselect === true;
		return [start, !start];
	}
	return [...(field.values ?? [])];
}

/** The values an applying combination refuses on `wire`, a custom size being typed included. */
const refusalsOf = (row: ComposerRow, options: Readonly<Record<string, Json>>, wire: string) =>
	row.combinations
		.filter((combination) => appliesWhileTyping(row, combination, options))
		.flatMap((combination) => combination.refuses[wire] ?? []);

/** Whether the options leave a field out by mode: an applying combination refuses it outright. */
const leftOut = (row: ComposerRow, options: Readonly<Record<string, Json>>, wire: string) =>
	refusesAny(refusalsOf(row, options, wire));

/**
 * Options after one choice, with every other field the choice refuses moved to its first value
 * that no applying combination refuses, or left out when it is optional. Poyo.ai's own page does
 * this: picking size auto resets a prior 2K to 1K. A tier field moves to its nearest allowed tier
 * instead, a tie going up (G16): 1:1 moves 4K to 2K. A reset can refuse a further field in turn
 * (transparent moves jpeg to png, and png leaves out compression), so resets cascade from every
 * field changed so far, never back onto the field just chosen. A non-optional field a refusal
 * left out returns once nothing refuses it outright (G10a D15): at its preselect, else its nearest
 * allowed tier, else its first allowed value, and the cascade continues from it. `undefined`
 * clears an optional field to its model default; a non-optional field is left out only by a
 * refusal. With `match`, a matched shape field is then matched again to the new options (G15), and
 * any change to it is one entry.
 */
export function chooseOption(
	row: ComposerRow,
	options: Readonly<Record<string, Json>>,
	wire: string,
	value: Json | undefined,
	match?: RatioMatch,
) {
	const chosenField = row.fields.find((field) => field.wire === wire);
	if (value === undefined && !chosenField?.optional)
		throw new Error(`${wire} is not optional, so it cannot be cleared.`);
	const next: Record<string, Json> = { ...options };
	if (value === undefined) delete next[wire];
	else next[wire] = value;
	const changes: ResetChange[] = [];
	const changed = [wire];
	// A non-optional field that a refusal left out before this choice, or that its cascade leaves out.
	const removed = new Set(
		row.fields
			.filter(
				(field) =>
					!field.optional &&
					!Object.hasOwn(options, field.wire) &&
					leftOut(row, options, field.wire),
			)
			.map((field) => field.wire),
	);
	// Each pass resets or restores at least one field, so two passes per field bound the cascade.
	for (let pass = 0; pass <= 2 * row.fields.length; pass++) {
		const reset = nextReset(row, next, changed, wire);
		if (reset) {
			const { target, field, because } = reset;
			const current = next[target];
			const refused = row.combinations
				.filter((combination) => combinationApplies(combination, next))
				.flatMap((combination) => combination.refuses[target] ?? []);
			const allows = (candidate: Json) => !refusedBy(refused, candidate);
			const allowed =
				(tierField(row.fields) === field ? nearestTier(field, current, allows) : undefined) ??
				candidates(field).find(allows);
			if (field.optional || allowed === undefined) delete next[target];
			else next[target] = allowed;
			if (!field.optional && allowed === undefined) removed.add(target);
			changes.push({
				wire: target,
				from: current as Json,
				...(next[target] !== undefined && { to: next[target] }),
				because: { wire: because, value: next[because] },
			});
			if (!changed.includes(target)) changed.push(target);
			continue;
		}
		const restore = row.fields.find(
			(field) =>
				removed.has(field.wire) &&
				!Object.hasOwn(next, field.wire) &&
				field.wire !== wire &&
				!leftOut(row, next, field.wire),
		);
		if (!restore) break;
		const refused = refusalsOf(row, next, restore.wire);
		const allows = (candidate: Json) => !refusedBy(refused, candidate);
		const back =
			(restore.preselect !== undefined && allows(restore.preselect)
				? restore.preselect
				: undefined) ??
			(tierField(row.fields) === restore
				? nearestTier(restore, restore.preselect, allows)
				: undefined) ??
			candidates(restore).find(allows);
		removed.delete(restore.wire);
		if (back === undefined) continue;
		next[restore.wire] = back;
		changes.push({ wire: restore.wire, to: back, because: { wire, value } });
		if (!changed.includes(restore.wire)) changed.push(restore.wire);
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
		...(from !== undefined && { from }),
		...(to !== undefined && { to }),
		because: { wire: because, value: next[because] },
	};
	rest.splice(at < 0 ? rest.length : at, 0, entry);
	return rest;
}

/** The field the matcher sets on an edit: `aspect_ratio`, otherwise `size` (G15). */
export function shapeField(row: ComposerRow) {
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
	row: ComposerRow,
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
	row: ComposerRow,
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
	row: ComposerRow,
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

/**
 * Whether a `when` entry applies to a custom size still being typed: only an un-narrowed custom
 * matcher judges one (G10a D15 step 8), as in `typingRefused`.
 */
const typingApplies = (field: QueueField | undefined, match: ValueMatch, value: unknown) =>
	!!field?.custom &&
	typeof value === "string" &&
	!field.values?.includes(value) &&
	!canonicalSize(value) &&
	isCustomSizeMatch(match) &&
	Object.keys(match).length === 1;

/** Whether a combination applies, counting a custom size still being typed as custom. */
function appliesWhileTyping(
	row: ComposerRow,
	combination: ComposerRow["combinations"][number],
	options: Readonly<Record<string, unknown>>,
) {
	return Object.entries(combination.when).every(
		([wire, match]) =>
			matchesValue(match, options[wire]) ||
			typingApplies(
				row.fields.find((field) => field.wire === wire),
				match,
				options[wire],
			),
	);
}

/**
 * The static line a field left out by mode shows in place of its control, or "": "Left out with a
 * custom size", or the refusing value and its field ("Left out with a png output format"). A custom
 * size still being typed counts as custom.
 */
export function leftOutLine(
	row: ComposerRow,
	options: Readonly<Record<string, Json>>,
	wire: string,
) {
	const field = row.fields.find((candidate) => candidate.wire === wire);
	if (!field || field.optional || Object.hasOwn(options, wire)) return "";
	const refusing = row.combinations.find(
		(combination) =>
			appliesWhileTyping(row, combination, options) && refusesAny(combination.refuses[wire]),
	);
	if (!refusing) return "";
	const [[whenWire, match]] = Object.entries(refusing.when);
	return isCustomSizeMatch(match)
		? "Left out with a custom size"
		: `Left out with a ${String(options[whenWire])} ${fieldLabel(whenWire)}`;
}

/** The first field a combination triggered by a changed field refuses, if any. */
function nextReset(
	row: ComposerRow,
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

/**
 * The status line a change announces: "Resolution changed to 1K: auto uses 1K", "Resolution
 * restored to 4K.", a boolean "turned off", or a field left out. A cleared field's value is named
 * "Model default", never "undefined".
 */
export function resetAnnouncement({ wire, from, to, because }: ResetChange) {
	const label = fieldLabel(wire).replace(/^./, (first) => first.toUpperCase());
	const value = because.value === undefined ? "Model default" : String(because.value);
	const offered = `this model does not offer it with a ${value} ${fieldLabel(because.wire)}`;
	if (from === undefined) return `${label} restored to ${String(to)}.`;
	if (to === undefined) return `${label} left out: ${offered}.`;
	if (typeof to === "boolean") return `${label} turned ${to ? "on" : "off"}: ${offered}.`;
	return `${label} changed to ${String(to)}: ${value} uses ${String(to)}.`;
}

/** The help under an optional field: what leaving it empty does. */
export function optionalHelp(field: QueueField) {
	if (field.wire === promptOptimizationWire)
		return "Model default leaves this option out. ToAPIs does not document the default.";
	if (field.wire === "metadata.systemInstruction")
		return `Guide the style or content. Siluet accepts up to ${field.maxLength?.toLocaleString("en-US")} characters.`;
	if (field.kind === "free-text")
		return `Describe what to avoid in up to ${field.maxLength} characters.`;
	if (field.wire === "seed") return "Leave it empty for a random seed.";
	return field.omitted
		? `Leave it empty for the model default: ${field.omitted}.`
		: "Leave it empty for the model default.";
}
