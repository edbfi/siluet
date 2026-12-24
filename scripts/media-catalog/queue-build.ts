import { isDeepStrictEqual } from "node:util";
import {
	flux3TextBounds,
	flux3TextSources,
	flux3TextSpec,
} from "../../src/lib/server/providers/poyo/catalog/frames/flux3-text";
import {
	klingElementEvidence,
	klingSchema as klingImageSchema,
	klingSeriesInference,
} from "../../src/lib/server/providers/poyo/catalog/image/kling";
import { namedEvidenceFor } from "../../src/lib/server/providers/poyo/catalog/image/kling-named";
import { klingSubjectPins } from "../../src/lib/server/providers/poyo/catalog/video/kling30-subjects";
import { runwayReference } from "../../src/lib/shared/video-studio/runway";
import { frameAutoEvidence, withFrameAuto } from "./providers/poyo/frame-auto";
import { runwayEvidence, runwayReferenceReady } from "./providers/poyo/runway";
import { seedance26, standardTextEvidence, standardTextReady } from "./providers/poyo/seedance26";
import { c2AutoEvidence, guidesMatch, textAutoEvidence } from "./providers/poyo/text-auto";

// One derived row's Queue row for one operation, or the first static Queue condition it fails.
// The queue projections and the verified options share it; it imports no deriver at runtime, so
// the deriver's own imports stay acyclic.

import { c2Evidence } from "../../src/lib/server/providers/poyo/c2-evidence";
import {
	type C2Qualification,
	c2AutoSchemas,
	c2Key,
	c2Projection,
} from "../../src/lib/server/providers/poyo/c2-qualification";
import { kling25Evidence } from "../../src/lib/server/providers/poyo/catalog/frames/bounds";
import type {
	FrameBound,
	FrameRecords,
} from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { firstFrameFramingFor } from "../../src/lib/server/providers/poyo/catalog/frames/first-frame";
import { followingRecord } from "../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { standardTextBounds } from "../../src/lib/server/providers/poyo/catalog/frames/seedance2-text";
import { fluxOrMuseImage } from "../../src/lib/server/providers/poyo/catalog/image/flux-muse";
import {
	translator,
	translatorCatalogSchema,
} from "../../src/lib/server/providers/poyo/catalog/image/translator";
import {
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import { ideogramMaskEvidence } from "../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { hailuoHost, hailuoSpec } from "../../src/lib/server/providers/poyo/catalog/video/hailuo";
import { isPoyoKling4 } from "../../src/lib/server/providers/poyo/catalog/video/kling4";
import { kling25Text } from "../../src/lib/server/providers/poyo/catalog/video/kling25";
import {
	flf,
	r2v,
	veoImageModels,
} from "../../src/lib/server/providers/poyo/catalog/video/schemas";
import {
	exampleContainerCheckScope,
	exampleContainerStatement,
} from "../../src/lib/server/providers/poyo/example-containers";
import { seedanceFrameIssuanceDigests } from "../../src/lib/server/providers/poyo/seedance-frame-calibrations";
import { g14cTextFrameIssuers } from "../../src/lib/server/providers/poyo/text-frame-calibrations";
import { textFrameEvidence } from "../../src/lib/server/providers/poyo/text-frame-evidence";
import {
	historicalSeedanceAllowances,
	matchesTextFrameIssuer,
	seedance2TextSources,
	standardAutoDigest,
	type TextFrameAllowance,
	type TextFrameIssuer,
	type TextFrameModel,
	textFrameModel,
	textFrameProfiles,
	textFrameRoute,
} from "../../src/lib/server/providers/poyo/text-frame-qualification";
import {
	isKlingImageEdit,
	isKlingNamed,
	isKlingSet,
	klingSetKey,
} from "../../src/lib/shared/gallery/kling-image-set";
import { slotPlaceholder } from "../../src/lib/shared/image-studio/file-edit";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import {
	imageVerifiedOperations,
	missingKlingReferenceClass,
	namedSubjectsClass,
} from "../../src/lib/shared/media-catalog/derived-verified";
import {
	customSizeClass,
	manyReferencesClass,
	maskClass,
	optionClass,
	qualifiedClasses,
	secondRoleClass,
	unqualifiedClass,
	videoQualifiedClasses,
} from "../../src/lib/shared/media-catalog/eligibility";
import { followNotes } from "../../src/lib/shared/media-catalog/follow-notes";
import { offeredFormats } from "../../src/lib/shared/media-catalog/formats";
import { isFrameOperation } from "../../src/lib/shared/media-catalog/frame-roles";
import { imageCountFor, imagesField } from "../../src/lib/shared/media-catalog/image-counts";
import { multipleOutputsClass } from "../../src/lib/shared/media-catalog/image-verified";
import {
	largestOffered,
	type VerifiedTiers,
	verifiedCell,
} from "../../src/lib/shared/media-catalog/largest-output";
import {
	isHappyWanReference,
	isPoyoHappyWan,
} from "../../src/lib/shared/media-catalog/poyo-happywan";
import {
	type QueueCombination,
	type QueueField,
	type QueueKey,
	type QueueOperation,
	type QueuePrice,
	type QueueReferences,
	type QueueRow,
	type QueueSave,
	sameQueueKey,
	type VideoQueueRow,
} from "../../src/lib/shared/media-catalog/queue-row";
import { type Schema, validateBody } from "../../src/lib/shared/media-catalog/schema";
import type { OfferedCells } from "../../src/lib/shared/video-studio/cells";
import { frameFields } from "../../src/lib/shared/video-studio/frame-geometry";
import { klingReferences } from "../../src/lib/shared/video-studio/kling-references";
import { kling21StartTier } from "../../src/lib/shared/video-studio/kling21";
import {
	kling30Pair,
	klingO3PairTier,
	klingO3StartTier,
} from "../../src/lib/shared/video-studio/kling30-pair";
import { kling45Model } from "../../src/lib/shared/video-studio/kling45";
import { frameInput } from "../../src/lib/shared/video-studio/poyo-frames";
import { hailuo23Model } from "../../src/lib/shared/video-studio/poyo-hailuo";
import { videoPromptBytes } from "../../src/lib/shared/video-studio/prompt-limit";
import {
	formDims,
	type PriceForm,
	priceFormFor,
	rateKeyFor,
} from "../pricing/providers/poyo/forms";
import { unpricedFor } from "../pricing/providers/poyo/unpriced";
import type { DerivedOption, DerivedRow } from "./derive";
import {
	excludedOn,
	narrowedDomain,
	offeredDomain,
	operationOptions,
	verifiedTiers,
} from "./domains";
import {
	firstHold,
	holds,
	liftedExample,
	measuredSave,
	saveSeconds,
	videoCells,
	videoClass,
} from "./holds";
import { sha256 } from "./project";
import { hailuoInput, hailuoPage } from "./providers/poyo/hailuo";
import { happyWanEvidence, happyWanRowReady } from "./providers/poyo/happywan";
import { type GuidePage, guideBinds, referenceGuides } from "./providers/poyo/image-guides";
import { klingStartEvidence, klingStartReady } from "./providers/poyo/kling-start";
import { kling4Evidence, kling4RowReady, klingEvidenceFor } from "./providers/poyo/kling4";
import { kling25TextReady } from "./providers/poyo/kling25";
import { klingFrameReady, klingShotEvidence } from "./providers/poyo/kling30-pair";
import { kling45Evidence, kling45RowProblem } from "./providers/poyo/kling45";
import {
	fixedMaskSelector,
	localizedLinks,
	localizedMediaProbe,
	maskManualBinds,
} from "./providers/poyo/references";
import { guidePages, pinned } from "./providers/poyo/row-sources";
import { veoEvidence, veoImageReady } from "./providers/poyo/veo";
import pageReviews from "./sources/page-reviews.json";
import catalog from "./sources/poyo-51e1b35.json";
import openapi from "./sources/poyo-openapi-2026-12-22.json";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Siluet's prompt envelope where neither schema nor page states a limit (spec). */
export const imagePromptEnvelope = 5000;

/**
 * Whether an O1 or O3 operation may offer elements: the class is qualified, and each source is
 * still pinned at the digest its review read. A changed pin leaves the plain request as it was.
 */
function klingNamedReady(row: DerivedRow, key: QueueKey) {
	const pins = isKlingNamed(key) ? namedEvidenceFor(row.model) : undefined;
	return (
		!!pins &&
		imageVerifiedOperations.some(
			({ key, classes }) => isKlingImageEdit(key) && classes.includes("elements"),
		) &&
		row.inputs.includes("elements") &&
		// O3 text sends elements alone. The edits send them beside 1–10 images.
		(key.operation === "text-to-image" ||
			(row.references?.wire === "image_urls" &&
				row.references.min === 1 &&
				row.references.max === 10)) &&
		row.d4.d4 === "open-absent" &&
		row.catalog === pins.catalog &&
		row.rest === pins.rest &&
		row.basis === pins.basis &&
		row.spec === pins.spec &&
		openapi.manifest.some(({ path, sha256 }) => path === pins.spec && sha256 === pins.document) &&
		Object.entries(pins.pages).every(([url, digest]) =>
			pageReviews.pages.some((page) => page.url === url && page.sha256 === digest),
		)
	);
}

/** Whether a Kling 3.0 Standard pair may offer named subjects. A changed pin leaves the pair as it was. */
function klingSubjectsReady(row: DerivedRow, key: QueueKey, classes: readonly string[]) {
	const pins = klingSubjectPins;
	return (
		sameQueueKey(key, kling30Pair) &&
		classes.includes(namedSubjectsClass) &&
		row.inputs.includes("kling_elements") &&
		row.catalog === pins.schema &&
		row.rest === pins.schema &&
		row.spec === pins.spec &&
		openapi.manifest.some(({ path, sha256 }) => path === pins.spec && sha256 === pins.document) &&
		Object.entries(pins.pages).every(([url, digest]) =>
			pageReviews.pages.some((page) => page.url === url && page.sha256 === digest),
		) &&
		pageReviews.pages.some(
			(page) =>
				page.url === pins.guide.url &&
				page.sections?.some(({ sha256 }) => sha256 === pins.guide.section),
		)
	);
}

/** O3 text takes no ordinary image. */
const elementsAlone = {
	wire: "image_urls",
	min: 0,
	max: 0,
	documentedMax: 0,
	order: { caveat: true },
} as const;

const route = "POST /api/generate/submit";

/**
 * Edit and series reference bounds, `kling-4-0-image.md:49` (7231163a…, re-read 2026-12-11): "Each
 * image can be up to 30 MB, at least 300 pixels wide and high, with an aspect ratio (width / height)
 * between 0.4 and 2.5." Siluet checks prepared local files and states them for links.
 */
const klingReferenceFile = { maxBytes: 30_000_000, minSide: 300, maxAspect: 2.5 } as const;
const isSchema = (value: unknown): value is Schema =>
	!!value && typeof value === "object" && !Array.isArray(value);
const entries = new Map(catalog.entries.map((entry) => [entry.model_id, entry]));
const apiSchemas = openapi.schemas as Record<string, Schema>;

/**
 * A Queue row as the deriver builds it and its contract digest binds: the shipped row, plus the
 * schema digests the server's projection records and the order quote the deriver checked.
 */
export type BuiltQueueRow = Omit<QueueRow, "references"> & {
	readonly references?: Omit<QueueReferences, "order"> & {
		readonly order: { readonly promised: true; readonly quote: string } | { readonly caveat: true };
	};
	readonly schemas: { readonly catalog: string; readonly rest: string | null };
};

/**
 * The follow value a reviewed note quotes for one field of a row, while the row's catalog schema
 * keeps the digest the note is bound to (G15). A note naming a value the field does not offer, or
 * `omit` on a required field, fails the derivation.
 */
function followsOf(key: QueueKey, item: QueueField, catalog: string) {
	const note = followNotes.find(
		(entry) =>
			entry.model === key.model &&
			entry.operation === key.operation &&
			entry.field === item.wire &&
			entry.schemaSha256 === catalog,
	);
	if (!note) return undefined;
	if (note.follows === "omit" ? !item.optional : !item.values?.includes(note.follows))
		throw new Error(`${key.model} ${item.wire} does not offer ${note.follows}.`);
	return note.follows;
}

/**
 * The row the browser and the server read: without the fields only the deriver reads, and with
 * each tier field's verified cells (G16), each follow value (G15) and a video row's unknown-price
 * reason (G8b). C2 binds its projected tier settings in a second digest.
 */
export function shippedRow({ schemas, references, ...built }: BuiltQueueRow): QueueRow {
	const verified = verifiedTiers(built.key.model, built.key.operation, schemas.catalog);
	const unpriced = built.save && unpricedFor(built.key.model, built.key.operation)?.reason;
	const row = {
		...built,
		...(unpriced && { unpriced }),
		fields: built.fields.map((item) => {
			const follows = followsOf(built.key, item, schemas.catalog);
			return {
				...item,
				...(Object.hasOwn(verified, item.wire) && { verified: verified[item.wire] }),
				...(follows && { follows }),
			};
		}),
	};
	if (!references) return row;
	const order = "promised" in references.order ? { promised: true as const } : references.order;
	return { ...row, references: { ...references, order } };
}

/**
 * Starts a row's tier field on its largest eligible tier (G16): the first of `largestOffered`'s
 * candidates, over the row's own combinations, verified cells and, on a video row, its offered
 * cells, whose request `validates`. When none does, the preselects stay as they were.
 */
export function startLargest(
	fields: readonly QueueField[],
	combinations: readonly QueueCombination[],
	verified: Readonly<Record<string, VerifiedTiers>>,
	validates: () => boolean,
	cells?: OfferedCells,
) {
	// A video row ranks its offered cells, never a held one, over the fields it sends as options.
	const wires = cells?.fields.filter((wire) => fields.some((item) => item.wire === wire)) ?? [];
	const ranked = {
		fields: fields.map((item) =>
			Object.hasOwn(verified, item.wire) ? { ...item, verified: verified[item.wire] } : item,
		),
		combinations,
		...(cells && {
			cells: {
				fields: wires,
				offered: cells.offered.map(
					(cell) => Object.fromEntries(wires.map((wire) => [wire, cell[wire] as Json])) as Json,
				),
			},
		}),
	};
	const sent = fields.filter((item) => !item.optional && item.preselect !== undefined);
	const start = Object.fromEntries(sent.map((item) => [item.wire, item.preselect as Json]));
	const set = (options: Readonly<Record<string, Json>>) => {
		for (const item of sent) Object.assign(item, { preselect: options[item.wire] });
	};
	for (const candidate of largestOffered(ranked, start, (options) =>
		verifiedCell(ranked, options),
	)) {
		set(candidate);
		if (validates()) return;
	}
	set(start);
}

/** The schemas behind a row, by the SHA-256 the row records. */
export function rowSchemas(row: DerivedRow) {
	const entry = entries.get(row.model);
	if (!entry || !row.catalog) throw new Error(`${row.model} has no pinned catalog schema.`);
	return {
		catalog: { schema: entry.input_schema as Schema, sha256: row.catalog },
		rest: row.rest ? { schema: apiSchemas[row.rest], sha256: row.rest } : null,
	};
}

/** The prompt's shortest documented length in either schema, at least one code point. */
function promptMinLength(schemas: ReturnType<typeof rowSchemas>) {
	const lengths = [schemas.catalog.schema, schemas.rest?.schema].map((schema) => {
		const properties = schema && isSchema(schema.properties) ? schema.properties : {};
		const prompt = Object.hasOwn(properties, "prompt") ? properties.prompt : undefined;
		return isSchema(prompt) && typeof prompt.minLength === "number" ? prompt.minLength : 1;
	});
	return Math.max(1, ...lengths);
}

/** Whether no schema requires the prompt, so an empty one is omitted (background removal). */
function promptOptional(schemas: ReturnType<typeof rowSchemas>) {
	return [schemas.catalog.schema, schemas.rest?.schema].every(
		(schema) => !schema || !Array.isArray(schema.required) || !schema.required.includes("prompt"),
	);
}

/**
 * Whether the request leaves a field out when the creator leaves it empty: `seed` ("Omit to use a
 * random seed"), and each field a reviewed rule marks optional on this operation.
 */
const optionalOn = (option: DerivedOption, operation: QueueOperation) =>
	option.field === "seed" || !!option.optional?.includes(operation);

/** One sent option as a composer field, a fixed value, or why it cannot be offered. */
export function queueField(
	row: DerivedRow,
	option: DerivedOption,
	operation: QueueOperation,
): QueueField | { fixed: Json } | string {
	const resolved = option.default.state === "resolved" ? option.default.value : undefined;
	const optional = optionalOn(option, operation);
	if (option.kind === "color" && optional)
		return { wire: option.field, kind: "color", optional: true };
	const omitted = optional && option.omitted ? { omitted: option.omitted } : {};
	// Free text other than the prompt is optional and left out when empty; a silent page keeps the
	// video envelope (question 10).
	if (option.kind === "free-text")
		return {
			wire: option.field,
			kind: "free-text",
			maxBytes:
				option.domain.maxLength === undefined ? videoPromptBytes : 4 * option.domain.maxLength,
			optional: true,
		};
	if (option.kind === "boolean") {
		// A boolean narrowed to one documented value is sent as that value, never offered.
		const values = narrowedDomain(row, option, operation).values ?? [];
		if (values.length === 1) return { fixed: values[0] as Json };
		return {
			wire: option.field,
			kind: "boolean",
			preselect: typeof resolved === "boolean" ? resolved : false,
		};
	}
	// A construct-less rule's listed values project as an enum of those values.
	const offered = offeredDomain(row, option, operation);
	if (option.kind === "integer" && !offered.values) {
		const { minimum, maximum } = offered;
		return {
			wire: option.field,
			kind: "integer",
			...(minimum !== undefined && { min: minimum }),
			...(maximum !== undefined && { max: maximum }),
			// An optional integer is never sent empty, and starts empty.
			...(optional
				? { optional: true as const, ...omitted }
				: { preselect: (option.preselect ?? resolved ?? minimum ?? null) as Json }),
		};
	}
	let values = (offered.values ?? []) as Json[];
	// A video frame field offers one value per case-only alias (`1080P` is `1080p`), as its cells
	// count it; the first spelling is sent.
	if (row.media === "video" && (frameFields as readonly string[]).includes(option.field))
		values = values.filter(
			(value, index) =>
				values.findIndex((other) => String(other).toLowerCase() === String(value).toLowerCase()) ===
				index,
		);
	// A reviewed preselect names a documented value; otherwise the effective default, else the first.
	const start = option.preselect ?? resolved;
	let preselect = values.includes(start as Json) ? (start as Json) : values[0];
	// An image row's formats are Gallery's image types; a video row's output_format picks a container.
	if (option.field === "output_format" && row.media === "image") {
		const formats = offeredFormats({
			values: values as string[],
			...(typeof resolved === "string" && { default: resolved }),
		});
		if (formats.state !== "offered") return "Gallery saves none of its output formats";
		values = [...formats.values];
		preselect = formats.preselected;
	}
	if (!values.length) return `it offers no ${option.field} value Siluet can send`;
	// The size singleton stays visible to the billing rule. The other two selectors define the mode.
	if (
		fixedMaskSelector(
			{ provider: "poyo", model: row.model, route: row.route, operation },
			option.field,
		)
	)
		return values.length === 1 ? { fixed: values[0] } : "Ideogram mask evidence changed";
	// On a video row's frame operation (G8) or reference mode (G8b), a listed domain of one
	// value is sent fixed, never offered; text-to-video and image rows keep it as their one-value field.
	if (
		row.media === "video" &&
		(isFrameOperation(operation) || operation === "reference-to-video") &&
		values.length === 1 &&
		!optional
	)
		return { fixed: values[0] };
	// A documented custom range within Gallery's limit is offered once its class is qualified; one
	// that crosses the limit stays one envelope item, and an undocumented one is never offered.
	const range = option.custom;
	const custom =
		range?.range &&
		range.state === "pending" &&
		!range.envelope &&
		qualifiedClasses().includes(customSizeClass)
			? { custom: range.range }
			: {};
	// An optional enum starts on "Model default" and is left out until the creator picks a value.
	if (optional)
		return { wire: option.field, kind: "enum", values, optional: true, ...omitted, ...custom };
	return { wire: option.field, kind: "enum", values, preselect, ...custom };
}

/**
 * The offered cell a video composer starts on: the one matching most of the fields' preselects,
 * in the cells' own order on a tie.
 */
function startingCell(cells: OfferedCells, fields: readonly QueueField[]) {
	const score = (cell: OfferedCells["offered"][number]) =>
		cells.fields.filter(
			(name) => fields.find((item) => item.wire === name)?.preselect === cell[name],
		).length;
	return cells.offered.reduce((best, cell) => (score(cell) > score(best) ? cell : best));
}

/**
 * A video row's Save limit: the documented maximum duration and the words that state it, or a
 * reviewed measured limit and how it was measured where the row has no duration field.
 */
function saveLimit(row: DerivedRow, key: QueueKey): QueueSave | undefined {
	const { operation } = key;
	const seconds = saveSeconds(row, operation);
	if (seconds === null) {
		const measured = measuredSave(row, operation);
		return measured ? { ...measured, basis: "measured" } : undefined;
	}
	const typed = reviewedRules.find(
		(rule) =>
			rule.field === "duration" &&
			rule.schemaSha256 === row.catalog &&
			(rule.models ?? [rule.model]).includes(row.model) &&
			(!rule.operations || rule.operations.includes(operation)),
	);
	const declared = (rowSchemas(row).catalog.schema.properties as Record<string, Schema>).duration;
	const quote = isPoyoKling4(key)
		? kling4Evidence.manual.quotes[0]
		: (typed?.quote ?? (declared?.description as string | undefined) ?? "");
	return { seconds, basis: "provider" as const, quote };
}

/** What a price binding reads of a Queue row. */
type BindingRow = Pick<QueueRow, "key" | "fields" | "references" | "guides"> & {
	readonly fixed?: Readonly<Record<string, Json>>;
};

const boundKinds: readonly PriceForm["kind"][] = [
	"per-second",
	"per-request-table",
	"per-second-table",
	"per-second-frame-table",
	"per-request-maximum-table",
	"per-request-reference-table",
];

/**
 * A rate's binding (decision 4): the request fields its form's levels read, a per-second
 * rate's billed seconds, the reference arrays a per-reference charge counts, and a maximum's
 * reserve. The form must price the row's own operation; each level's field, a tier's size
 * included, must always be sent, preselected or fixed, as must every field its billed-tier rule
 * reads; and each counted array must be the row's references or one it never sends. Otherwise
 * this returns the reason, the row stays unbound and its price unknown, and `unpriced.test.ts`
 * fails on it.
 */
export function priceBinding(form: PriceForm, row: BindingRow): QueuePrice | string {
	const { operation } = row.key;
	if (
		form.operation === undefined
			? rateKeyFor(form.model, operation) !== form.model
			: form.operation !== operation
	)
		return "Its form prices another operation.";
	const fixed = row.fixed ?? {};
	const sent = (wire: string) =>
		Object.hasOwn(fixed, wire) || row.fields.some((item) => item.wire === wire && !item.optional);
	const dims = formDims(form);
	const wires = dims.map((dim) => (typeof dim === "string" ? dim : dim.tier));
	const unsent = [...wires, ...(form.seconds ? [form.seconds] : [])].find((wire) => !sent(wire));
	if (unsent) return `Its price reads ${unsent}, which the request may leave out.`;
	const tier = form.tier?.rule;
	if (tier) {
		const { auto } = tier;
		const resolution =
			tier.preset === "resolution" ||
			auto === "resolution" ||
			tier.custom.resolution === "higher" ||
			tier.disputed !== undefined;
		const read = [
			...(resolution ? ["resolution"] : []),
			...(typeof auto === "object" && auto.only ? [auto.only.field] : []),
		].find((wire) => !sent(wire));
		if (read) return `Its billed tier reads ${read}, which the request may leave out.`;
	}
	const own = row.references?.wire;
	const other = form.references?.wires.find(
		(wire) =>
			wire !== own &&
			(sent(wire) || row.fields.some((item) => item.wire === wire) || row.guides?.wire === wire),
	);
	if (other) return `Its price counts ${other}, which the row sends in another role.`;
	const count = imagesField(row) && countBinding(form.rule);
	return {
		dims,
		...(form.seconds && { seconds: form.seconds }),
		...(form.references && { references: form.references.wires }),
		...(form.kind === "per-request-maximum-table" && { maximum: "reserve" as const }),
		...(count && { count }),
	};
}

/**
 * A row's count binding, on a row that offers Images: only a formula that multiplies by `n` or
 * `number_of_images` quotes more than one image. Its `n` text states whether undelivered images
 * are refunded.
 */
function countBinding(rule: PriceForm["rule"]): QueuePrice["count"] | undefined {
	const { formula, parameters } = rule;
	if (typeof formula !== "string" || !/(^|[^\w])(n|number_of_images) \*/.test(formula)) return;
	const text =
		parameters && typeof parameters === "object" && "n" in parameters ? parameters.n : undefined;
	const refunded = typeof text === "string" && /undelivered images are refunded/.test(text);
	return refunded ? { refunded: true as const } : {};
}

/** The pinned billing formula of the shipped per-image tier, which reads `n`. */
const perImageTier = "n * resolution_credits[resolution]";

/**
 * The count-only binding of a row that offers Images without a reviewed form: only where its
 * pinned billing is exactly the shipped per-image tier, `n * resolution_credits[resolution]` per
 * image (multi-output image sets spec, "Price and Review": `flux-3-klein`, `-edit`).
 */
function shippedCount(row: BindingRow): QueuePrice | undefined {
	const billing = entries.get(row.key.model)?.billing as Record<string, unknown> | undefined;
	if (billing?.type !== "tiered" || billing.unit !== "image" || billing.formula !== perImageTier)
		return;
	const count = countBinding(billing as PriceForm["rule"]);
	return count && { dims: [], count };
}

/**
 * The Images field of an admitted operation (multi-output image sets spec, S1): `n` from the
 * admission's minimum (1, or the Kling series' 2) to its maximum, which must equal the documented
 * domain, on a row that sends that minimum today. Undefined for every other operation.
 */
function imagesOffer(
	row: DerivedRow,
	operation: QueueOperation,
	count: number | null,
): QueueField | string | undefined {
	const admission = imageCountFor({ provider: "poyo", model: row.model, route, operation });
	if (!admission) return undefined;
	const low = admission.min ?? 1;
	const option = row.options.find((item) => item.field === "n" && item.kind === "count");
	if (!option || count !== low) return `no count field sent as n: ${low}`;
	const domain = narrowedDomain(row, option, operation);
	// A listed domain counts as 1–N only when it lists exactly 1 through N, as GPT Image's enum
	// does (`gpt-4o-image.md:143–151`).
	const listed = domain.values?.toSorted((a, b) => Number(a) - Number(b));
	const whole = listed?.every((value, index) => value === index + 1);
	const minimum = listed ? (whole ? 1 : undefined) : domain.minimum;
	const maximum = listed ? (whole ? listed.length : undefined) : domain.maximum;
	// A reviewed rule may raise the schema's minimum on one operation (the series' 2), never lower it.
	if (minimum === undefined || minimum > low || maximum !== admission.max)
		return `the n domain ${listed ? listed.join(", ") : `${minimum ?? "…"}–${maximum ?? "…"}`} differs from the Images admission ${low}–${admission.max}`;
	return { wire: "n", kind: "integer", min: low, max: admission.max, preselect: low };
}

/**
 * The count-only binding of a row that offers Images on a per-image form: its formula multiplies
 * the shipped tier by `n` (`kling-4.0-image` text, "n * resolution_credits[resolution] + …").
 */
function perImageCount(form: PriceForm): QueuePrice | undefined {
	if (form.kind !== "per-image-by-resolution") return;
	const count = countBinding(form.rule);
	return count && { dims: [], count };
}

/**
 * The price binding of a row whose form reads a duration or a table. A shipped kind needs none,
 * except the count a per-image tier or form reads on a row that offers Images.
 */
function rowPrice(row: BindingRow) {
	const form = priceFormFor(row.key.model, row.key.operation);
	if (!form) return imagesField(row) ? shippedCount(row) : undefined;
	if (!boundKinds.includes(form.kind)) return imagesField(row) ? perImageCount(form) : undefined;
	const binding = priceBinding(form, row);
	return typeof binding === "string" ? undefined : binding;
}

/** The class a frame operation's inputs need: its slots' public frame URLs (G8). */
export const framesClass = "frames";
/** The class that lets a queued frame operation's slots take local JPEG or PNG files (G8c). */
export const localFramesClass = "local frames";
/** The class a reference operation's inputs need: 1–10 ordered public URLs in its wire (G8b). */
export const imageReferencesClass = "image references";

/**
 * Why a reference operation cannot queue, or null (G8b): a reference role no note quotes, an
 * unqualified input class, or no offered cell. A reference row has frame fields,
 * so unlike a frame row an empty offer alone refuses it. Other operations take none of these.
 */
export function referenceRefusal(
	row: DerivedRow,
	operation: QueueOperation,
	classes: readonly string[],
	records?: FrameRecords,
) {
	if (operation !== "reference-to-video") return null;
	if (!row.references) return "reference role not quoted";
	if (!classes.includes(imageReferencesClass)) return unqualifiedClass(imageReferencesClass);
	const key = { provider: "poyo", route: row.route, model: row.model, operation };
	if (isHappyWanReference(key)) {
		for (const name of [manyReferencesClass, "reference audio"])
			if (!classes.includes(name)) return unqualifiedClass(name);
	}
	if (klingReferences(key)) {
		const missing = missingKlingReferenceClass(classes);
		if (missing) return unqualifiedClass(missing);
	}
	if (!videoCells(row, operation, records).offered.length) return "no offered cell";
	return null;
}

/**
 * Why a frame operation cannot queue, before its references are read, or null (G8): a role its
 * notes do not quote, the `frames` class not yet qualified, or no offered cell. Text-to-video and
 * image operations take none of these.
 */
export function frameRefusal(
	row: DerivedRow,
	operation: QueueOperation,
	classes: readonly string[],
	records?: FrameRecords,
) {
	if (!isFrameOperation(operation)) return null;
	// Veo names a starting frame only beside an ending frame: its one image has no quoted role.
	if (!row.frames?.[operation])
		return operation === "first-frame-to-video" && row.frames?.["first-and-last-frame-to-video"]
			? "role not quoted: one image"
			: "role not quoted";
	if (!classes.includes(framesClass)) return unqualifiedClass(framesClass);
	if (!videoCells(row, operation, records).offered.length) return "no offered cell";
	return null;
}

const museGuide = "https://poyo.ai/models/muse-video-2";
const museSizes = {
	url: museGuide,
	sha256: "cb73b2bcc577beb6b77b00970e7e062c36be2f960495c8a1ecac076c8358f095",
};
const museForm = {
	url: museGuide,
	sha256: "d63a349c560f1902a88d4e271cca48aa035e880a6d2acd312bcea7b72c52d31a",
};
const museOpening = {
	url: museGuide,
	sha256: "1504797ee89a0f21453916f5b07d55fdfe327ba6bc5bce661499351a12d0052f",
};
const museReferences = [
	museForm,
	{ url: museGuide, sha256: "269cf3d3a6ce9080cbf2ce5118581be1a084d6b78194b7a390c7d16e08076f1c" },
];
const pixverseGuide = "https://poyo.ai/models/pixverse-v7";
const pixverseOutput = {
	url: pixverseGuide,
	sha256: "f6caa7416742785a6b63bf268a2222d5150aa7b4c7f7bdabd99f29ae4ed999a8",
};
const pixverseStart = {
	url: pixverseGuide,
	sha256: "70f77c29bc7c21a72374a7055642e00863d342c9aef7214935135a7ca07a6413",
};
const pixverseReferences = [
	{
		url: pixverseGuide,
		sha256: "2215b92883214fd1f6076e9553d64e8834aa5d0e7e3d6fddca73eb3e064021bf",
	},
	{
		url: pixverseGuide,
		sha256: "256ead9190e14e0c0f93c7f7068a5fa1cbadfeef09d4ce8fc0e5564ede1d170d",
	},
];
function videoGuideEvidence(model: string, operation: string) {
	if (model === "pixverse-v7") {
		if (operation === "text-to-video") return [pixverseOutput];
		if (operation === "first-frame-to-video") return [pixverseOutput, pixverseStart];
		if (operation === "reference-to-video") return [pixverseOutput, ...pixverseReferences];
	}
	if (model !== "muse-video-2") return;
	if (operation === "text-to-video") return [museSizes];
	if (operation === "first-frame-to-video") return [museSizes, museForm, museOpening];
	if (operation === "reference-to-video") return [museSizes, ...museReferences];
}

/** Derive both rows before C2 projection. Retain the fixed 720p control
 * even though Auto comes first in the provider's ratio list. */
export function c2AutoRow({
	row,
	pages = guidePages,
	bounds = c2AutoEvidence.bounds,
	classes = videoQualifiedClasses(),
	fixed,
}: {
	row: DerivedRow | undefined;
	pages?: readonly GuidePage[];
	bounds?: readonly FrameBound[];
	classes?: readonly string[];
	fixed?: BuiltQueueRow;
}) {
	if (
		!row?.textAuto ||
		row.model !== c2Key.model ||
		row.route !== c2Key.route ||
		!row.catalog ||
		!guidesMatch(c2AutoEvidence.guides, pages) ||
		!isDeepStrictEqual(bounds, c2AutoEvidence.bounds)
	)
		return;
	if (!c2AutoSchemas(rowSchemas(row))) return;
	const base = fixed ?? buildQueueRow(row, c2Key.operation, undefined, classes, true);
	const expanded = buildQueueRow(row, c2Key.operation, { bounds }, classes, true);
	if (typeof base === "string" || typeof expanded === "string") return;
	const { contract: _, ...descriptor } = expanded;
	const contract = { ...descriptor, fields: base.fields };
	return shippedRow({
		...contract,
		contract: sha256(canonicalJson({ contract, evidence: c2AutoEvidence })),
	}) as VideoQueueRow;
}

type QueueRowOptions = {
	readonly pages?: readonly GuidePage[];
	readonly qualification?: C2Qualification | null;
	readonly records?: FrameRecords;
	readonly classes?: readonly string[];
	readonly largest?: boolean;
	readonly seedanceDigests?: readonly string[];
	readonly textFrameIssuers?: readonly TextFrameIssuer[];
};

/**
 * The Queue row for one operation of a derived row, or the first static condition it fails. The
 * operation's own output evidence decides it, never another operation's. D4 is not checked here:
 * the projection admits only queueing states. `classes` are the media family's qualified classes;
 * tests pass their own to stand in for a registration, and build without `largest` to show what
 * G16's largest-output start changes.
 */
export function queueRow(
	row: DerivedRow,
	operation: QueueOperation = "text-to-image",
	{
		records,
		pages = guidePages,
		classes = row.media === "video" ? videoQualifiedClasses() : qualifiedClasses(),
		largest = true,
		seedanceDigests = seedanceFrameIssuanceDigests,
		textFrameIssuers = g14cTextFrameIssuers,
		qualification,
	}: QueueRowOptions = {},
): BuiltQueueRow | string {
	if (
		row.model === runwayReference.model &&
		operation === runwayReference.operation &&
		!runwayReferenceReady(row, pages, records)
	)
		return "Runway reference evidence changed";
	if (
		row.model === hailuo23Model &&
		(operation === "text-to-video" || operation === "first-frame-to-video") &&
		(row.route !== route ||
			row.catalog !== hailuoInput ||
			row.rest !== hailuoInput ||
			row.spec !== hailuoSpec.path ||
			row.d4.d4 !== "open-absent" ||
			!pages.some((p) => p.url === hailuoPage.url && p.sha256 === hailuoPage.sha256) ||
			(operation === "first-frame-to-video" &&
				!pages.some((p) => p.url === hailuoHost.url && p.sha256 === hailuoHost.sha256)))
	)
		return "video guide needs review";
	if (operation === "first-frame-to-video" && !klingStartReady(row, pages))
		return "video guide needs review";
	if (
		row.model === kling25Text.model &&
		operation === kling25Text.operation &&
		!kling25TextReady(row, pages, records)
	)
		return "video guide needs review";
	if (
		isFrameOperation(operation) &&
		!klingFrameReady(
			row,
			operation,
			pages,
			followingRecord(row.model, operation, records?.following),
		)
	)
		return "video guide needs review";
	if (
		row.model === "seedance-2.6" &&
		operation === "text-to-video" &&
		(row.route !== route || !standardTextReady(row, pages, records))
	)
		return "video guide needs review";
	const auto = textAutoEvidence(row.model, operation);
	// A pending row keeps its own reason below.
	if (auto && !row.pending.length) {
		if (!row.catalog || (row.rest && !Object.hasOwn(apiSchemas, row.rest)))
			return "video guide needs review";
		if (!guidesMatch(auto.guides, pages)) records = { ...records, bounds: [] };
	}
	records = withFrameAuto(row, operation, records, pages);
	if (row.model === kling45Model) {
		const problem = kling45RowProblem(row, operation, pages);
		if (problem) return problem;
	}
	for (const pin of videoGuideEvidence(row.model, operation) ?? []) {
		if (guideBinds(pages, pin)) continue;
		if (pin === museSizes) return "video sizes need review";
		if (row.model === "pixverse-v7" || operation === "first-frame-to-video")
			return "video guide needs review";
		return "reference guide needs review";
	}
	if (operation === ideogramMaskEvidence.operation && !maskManualBinds(pages))
		return "Ideogram mask evidence changed";
	const edit = operation === "reference-image-edit" && fluxOrMuseImage(row.model);
	if (edit && !referenceGuides[edit].every((pin) => guideBinds(pages, pin)))
		return "reference guide needs review";
	const model = textFrameModel({ provider: "poyo", model: row.model, route: row.route, operation });
	// Only the separately measured expansion may use Standard's text Auto bounds.
	const bounds = records?.bounds;
	if (row.model === "seedance-2" && operation === "text-to-video")
		records = { ...records, bounds: [] };
	if (model && textFrameIssuers.some((issuer) => issuer.model === model)) {
		const issued = (digest: string) =>
			textFrameIssuers.some((issuer) => matchesTextFrameIssuer(issuer, model, digest));
		const fixed = buildTextFrameCandidate(row, model, records, classes, largest, pages);
		if (fixed && issued(fixed.contract)) {
			if (model === "seedance-2" && issued(standardAutoDigest)) {
				const expanded = standardAutoCandidate(row, pages, bounds, { records, classes, largest });
				if (expanded?.contract === standardAutoDigest) return expanded;
			}
			return fixed;
		}
	}
	if (model === "seedance-2" && seedanceDigests.length) {
		const candidate = buildQueueRow(
			row,
			operation,
			records,
			classes,
			largest,
			historicalSeedanceAllowances,
		);
		if (
			typeof candidate !== "string" &&
			seedanceDigests.includes(candidate.contract) &&
			hasFrameSaveContract(candidate, model, ["4:3", "3:4"])
		)
			return candidate;
	}
	const c2 =
		row.model === c2Key.model && row.route === c2Key.route && operation === c2Key.operation;
	// Never let an Auto bound enter the original C2 control, even on withdrawal.
	const base = buildQueueRow(
		row,
		operation,
		c2 ? { ...records, bounds: [] } : records,
		classes,
		largest,
	);
	if (c2 && largest && qualification !== null && typeof base !== "string") {
		const manual = pages.find((page) => page.url === c2AutoEvidence.guides[0].url)?.sha256;
		if (!manual || (qualification && qualification.pins.provider !== manual)) return base;
		const evidence = qualification ?? c2Evidence(manual);
		const held = shippedRow(base) as VideoQueueRow;
		const fixed = c2Projection(held, evidence);
		if (fixed === held) return base;
		const expanded = c2AutoRow({ row, pages, classes, fixed: base, bounds: records?.bounds });
		const candidate = expanded && c2Projection(expanded, evidence);
		const projected = candidate && candidate !== expanded ? candidate : fixed;
		return {
			...base,
			fields: projected.fields,
			cells: projected.cells,
			contract: projected.contract,
		};
	}
	return base;
}

function hasFrameSaveContract(
	row: BuiltQueueRow,
	model: TextFrameModel,
	ratios: readonly string[],
) {
	return (
		row.save?.seconds === textFrameProfiles[model].seconds &&
		ratios.every((ratio) =>
			row.cells?.offered.some((cell) => cell.resolution === "1080p" && cell.aspect_ratio === ratio),
		)
	);
}

/** Preserve the G14b derivation and digest independently of the prospective G14c row. */
export function seedanceFrameCandidate(row: DerivedRow) {
	if (row.model !== "seedance-2") return undefined;
	const candidate = buildQueueRow(
		row,
		"text-to-video",
		undefined,
		videoQualifiedClasses(),
		true,
		historicalSeedanceAllowances,
	);
	return typeof candidate !== "string" && hasFrameSaveContract(candidate, row.model, ["4:3", "3:4"])
		? candidate.contract
		: undefined;
}

function buildTextFrameCandidate(
	row: DerivedRow,
	model: TextFrameModel,
	records: FrameRecords | undefined,
	classes: readonly string[],
	largest: boolean,
	pages: readonly GuidePage[],
) {
	const evidence = textFrameEvidence[model];
	if (!guidesMatch([evidence.poyo], pages)) return undefined;
	const { frames } = textFrameProfiles[model];
	const candidate = buildQueueRow(
		row,
		"text-to-video",
		records,
		classes,
		largest,
		Object.values(frames).map(({ id }) => id),
	);
	if (typeof candidate === "string" || !hasFrameSaveContract(candidate, model, Object.keys(frames)))
		return undefined;
	// Bind the reviewed sources and exact allowance mapping, without shipping them to the composer.
	return {
		...candidate,
		contract: sha256(canonicalJson({ contract: candidate.contract, frames, evidence })),
	};
}

export function textFrameCandidate(row: DerivedRow, records?: FrameRecords) {
	const model = textFrameModel({
		provider: "poyo",
		model: row.model,
		route: row.route,
		operation: "text-to-video",
	});
	if (!model) return;
	return buildTextFrameCandidate(
		row,
		model,
		model === "seedance-2" ? { ...records, bounds: [] } : records,
		videoQualifiedClasses(),
		true,
		guidePages,
	);
}

/** Bind the lower-tier evidence alongside all three 1080p allowances. */
export function standardAutoCandidate(
	row: DerivedRow,
	pages: readonly GuidePage[] = guidePages,
	bounds: readonly FrameBound[] = standardTextBounds,
	options: Pick<QueueRowOptions, "records" | "classes" | "largest"> = {},
) {
	return buildAutoCandidate(row, "seedance-2", pages, bounds, options);
}

/** Offline qualification only. No entry in the production issuers or projections. */
export function flux3AutoCandidate(
	row: DerivedRow,
	pages: readonly GuidePage[] = guidePages,
	bounds: readonly FrameBound[] = flux3TextBounds,
) {
	if (
		row.spec !== "/api-manual/video-series/flux-3.json" ||
		pinned.manifest?.[row.spec] !== flux3TextSpec
	)
		return;
	return buildAutoCandidate(row, "flux-3/text-to-video", pages, bounds, {});
}

function buildAutoCandidate(
	row: DerivedRow,
	model: TextFrameModel,
	pages: readonly GuidePage[],
	bounds: readonly FrameBound[],
	{
		records,
		classes = videoQualifiedClasses(),
		largest = true,
	}: Pick<QueueRowOptions, "records" | "classes" | "largest">,
) {
	const standard = model === "seedance-2";
	const { input, guides } = standard ? seedance2TextSources : flux3TextSources;
	if (
		row.model !== model ||
		row.route !== textFrameRoute ||
		row.catalog !== input ||
		row.rest !== input ||
		!guidesMatch(guides, pages) ||
		!isDeepStrictEqual(bounds, standard ? standardTextBounds : flux3TextBounds)
	)
		return;
	const { catalog, rest } = rowSchemas(row);
	if (
		!rest?.schema ||
		[catalog, rest].some(({ schema }) => sha256(canonicalJson(schema)) !== input)
	)
		return;
	const candidate = buildTextFrameCandidate(
		row,
		model,
		{ ...records, bounds },
		classes,
		largest,
		pages,
	);
	if (!candidate) return;
	return {
		...candidate,
		contract: sha256(
			canonicalJson({
				contract: candidate.contract,
				guides,
				bounds,
				...(!standard && { spec: flux3TextSpec }),
			}),
		),
	};
}

function buildQueueRow(
	row: DerivedRow,
	operation: QueueOperation,
	records: FrameRecords | undefined,
	classes: readonly string[],
	largest: boolean,
	allowances: readonly TextFrameAllowance[] = [],
): BuiltQueueRow | string {
	if (!row.operations.includes(operation)) return `no ${operation} operation`;
	const happy = isPoyoHappyWan({
		provider: "poyo",
		route: row.route,
		model: row.model,
		operation,
	});
	if (happy && !happyWanRowReady(row, operation)) return "HappyWan generation evidence is stale";
	const key: QueueKey = { provider: "poyo", model: row.model, route, operation };
	const kling = isPoyoKling4(key);
	if (kling && !kling4RowReady(row, operation)) return "Kling 4.0 generation evidence changed";
	const veo =
		(operation === flf || operation === r2v) && veoImageModels.includes(row.model)
			? veoEvidence(row.model, operation)
			: undefined;
	if (veo && !veoImageReady(row, veo)) return "Veo image evidence changed";
	const hailuo = row.model === hailuo23Model && operation === "text-to-video";
	const hailuoEvidence = hailuo
		? [hailuoSpec, hailuoPage]
		: row.model === hailuo23Model && operation === "first-frame-to-video"
			? [hailuoSpec, hailuoPage, hailuoHost]
			: undefined;
	const localized =
		operation === ideogramMaskEvidence.operation
			? localizedLinks(row, openapi.manifest.find(({ path }) => path === row.spec)?.sha256)
			: undefined;
	if (operation === ideogramMaskEvidence.operation && !localized)
		return "Ideogram mask evidence changed";
	if (localized) {
		const missing = [maskClass, secondRoleClass, multipleOutputsClass].find(
			(name) => !classes.includes(name),
		);
		if (missing) return unqualifiedClass(missing);
	}
	if (
		(klingO3PairTier(key) || klingO3StartTier(key) || kling21StartTier(key)) &&
		(!row.basis || row.basis !== priceFormFor(row.model, operation)?.basis)
	)
		return kling21StartTier(key)
			? "Kling 2.1 Standard billing needs review"
			: "Kling O3 Standard billing needs review";
	const shot = klingShotEvidence(key);
	const evidence = localized
		? ideogramMaskEvidence
		: (klingStartEvidence(row.model, operation) ??
			shot ??
			(sameQueueKey(key, kling25Text) ? kling25Evidence : undefined) ??
			(sameQueueKey(key, runwayReference) ? runwayEvidence : undefined) ??
			hailuoEvidence ??
			(row.model === "seedance-2.6" && operation === "text-to-video"
				? standardTextEvidence
				: undefined) ??
			(row.model === kling45Model
				? kling45Evidence(operation)
				: (textAutoEvidence(row.model, operation) ??
					frameAutoEvidence(row.model, operation) ??
					veo ??
					videoGuideEvidence(row.model, operation))));
	const orderedSet = operation === klingSetKey.operation;
	const klingEdit = isKlingImageEdit(key);
	if (
		(orderedSet || klingEdit) &&
		(row.model !== klingSetKey.model ||
			row.route !== klingSetKey.route ||
			row.catalog !== klingImageSchema ||
			row.rest !== klingImageSchema ||
			row.d4.d4 !== "closed-absent")
	)
		return orderedSet
			? "no evidence of the qualified PNG series"
			: "Kling image edit evidence changed";
	// Series with elements require both S9 and the independently qualified edit.
	// Keep ordinary series available if just the combination loses its evidence.
	const edit = orderedSet
		? buildQueueRow(row, "reference-image-edit", records, classes, largest)
		: undefined;
	const seriesEdit =
		edit &&
		typeof edit !== "string" &&
		edit.references?.elements &&
		imageVerifiedOperations.some(
			({ key, classes }) =>
				key.route === klingSetKey.route &&
				isKlingSet(key) &&
				classes.includes(multipleOutputsClass),
		)
			? edit.contract
			: undefined;
	const elements =
		(klingEdit || seriesEdit) &&
		row.d4.d4 === "closed-absent" &&
		row.d4.closedBy === "both" &&
		imageVerifiedOperations.some(
			({ key, classes }) => isKlingImageEdit(key) && classes.includes("elements"),
		) &&
		row.inputs.includes("image_urls") &&
		row.references?.wire === "image_urls" &&
		row.references.min === 1 &&
		row.references.max === 10 &&
		row.inputs.includes("kling_elements") &&
		row.basis === klingElementEvidence.basis &&
		row.spec === klingElementEvidence.spec &&
		openapi.manifest.some(
			(entry) => entry.path === row.spec && entry.sha256 === klingElementEvidence.openapi,
		) &&
		pageReviews.pages.some(
			(page) =>
				page.url === klingElementEvidence.manualUrl &&
				page.sha256 === klingElementEvidence.manual &&
				[
					klingElementEvidence.manualQuote,
					...(orderedSet ? klingSeriesInference.quotes : []),
				].every((quote) => page.constraints?.["kling-4.0-image"]?.kling_elements?.includes(quote)),
		) &&
		// The initial request omits elements, so it cannot detect a withdrawn nested-object rule.
		!validateBody(
			rowSchemas(row),
			{
				prompt: "@Element1 in @Image1",
				size: "1:1",
				resolution: "2K",
				n: orderedSet ? 2 : 1,
				enable_sequential: orderedSet,
				image_urls: [slotPlaceholder(1)],
				kling_elements: [{ element_input_urls: [slotPlaceholder(2), slotPlaceholder(3)] }],
			},
			reviewedRules,
			key,
		).length;
	if (row.pending.length) return row.pending[0];
	const own = row.operationPending?.[operation];
	if (own?.length) return own[0];
	// A limit reviewed against another schema no longer narrows, which would offer what it removed.
	if (
		[...reviewedOverrides, ...reviewedFieldExclusions].some(
			(limit) =>
				limit.model === row.model &&
				limit.operation === operation &&
				(limit.schemaSha256 !== row.catalog ||
					("paired" in limit && limit.schemaSha256 !== row.rest)),
		)
	)
		return "reviewed limits need a new schema review";
	if (seedance26(row.model) && row.outputPending?.[operation]) return row.outputPending[operation];
	// A frame or Save hold comes before the output reason and any class refusal.
	const hold = firstHold(holds(row, operation, records));
	if (hold) return hold;
	const output = row.outputPending?.[operation];
	if (output) return output;
	// The series sends at least its documented minimum, where Images starts (S9).
	const count = orderedSet
		? (imageCountFor({ provider: "poyo", model: row.model, route, operation })?.min ?? null)
		: row.counts?.[operation];
	if (count === undefined) return "no evidence of one output";
	const frame =
		frameRefusal(row, operation, classes, records) ??
		referenceRefusal(row, operation, classes, records);
	if (frame) return frame;
	// Text-to-image and text-to-video send no references, and a frame operation sends its frame
	// slots instead; any other operation sends its own references. A series takes none or 1 to its
	// documented maximum: "reference images" select image-to-image mode (`kling-4-0-image.md:49`).
	const text = operation === "text-to-image" || operation === "text-to-video";
	const slots = isFrameOperation(operation) ? row.frames?.[operation] : undefined;
	const sentReferences = text || slots ? undefined : (localized?.references ?? row.references);
	const family = fluxOrMuseImage(row.model);
	if (
		family &&
		sentReferences &&
		(family === "flux" ? !sentReferences.base : !("promised" in sentReferences.order))
	)
		return "reference roles need review";
	const references =
		sentReferences && family
			? {
					...sentReferences,
					// FLUX image_urls schema and Muse's watched input label. The upload cap is lower.
					file: { maxBytes: 20_000_000, ...(family === "flux" && { minSide: 256 }) },
				}
			: sentReferences && (orderedSet || klingEdit)
				? {
						...sentReferences,
						min: orderedSet ? 0 : sentReferences.min,
						file: klingReferenceFile,
						...(elements && { elements: true as const }),
					}
				: klingNamedReady(row, key)
					? { ...(sentReferences ?? elementsAlone), elements: "named" as const }
					: sentReferences;
	if (!text && !slots && !references) return "no reference input";
	// A second-role input, where a reviewed role note binds it, follows the references (G6b).
	const guides = operation === "reference-image-edit" ? row.guides : localized?.guides;
	const schemas = rowSchemas(row);
	const prompt = row.options.find((option) => option.field === "prompt");
	const translating = operation === translator.operation;
	if (
		translating &&
		(row.model !== translator.model ||
			row.route !== route ||
			row.catalog !== translatorCatalogSchema ||
			row.rest !== translator.input ||
			row.basis !== translator.basis ||
			row.d4.d4 !== "closed-absent" ||
			row.d4.closedBy !== "api")
	)
		return "no reviewed translation contract";
	if (!translating && prompt?.kind !== "free-text") return "no prompt field";
	// An unreviewed prompt limit keeps the row Review-only, rather than queueing on the envelope.
	if (prompt?.gap?.state === "pending") return prompt.gap.reason;
	// A format Siluet cannot offer refuses the row: dropping it would leave the type to Poyo.ai.
	const format = row.options.find((option) => option.field === "output_format")?.gap;
	if (format) return format.reason;
	// Other options with a gap have no covered path and are not sent; a fixed count is no option,
	// and neither is a field a reviewed exclusion removes from this operation.
	const excluded = excludedOn(row, operation);
	// A video row also sends free text whose page is silent (question 10) under the 4,000-byte
	// envelope, once its class is qualified.
	const enveloped = (option: DerivedOption) =>
		row.media === "video" && option.kind === "free-text" && option.gap?.question === 10;
	const sent = operationOptions(row, operation).filter(
		(option) =>
			option.field !== "prompt" &&
			option.kind !== "count" &&
			(!option.gap || enveloped(option)) &&
			!excluded.has(option.field),
	);
	const video = row.media === "video";
	const fixed: Record<string, Json> = happy
		? {
				output_format: "mp4",
				return_last_frame: false,
				reference_task_type: operation === "reference-to-video" ? "reference" : "auto",
			}
		: kling
			? { dynamic_range: "sdr" }
			: {};
	const configurable = sent.filter((option) => !Object.hasOwn(fixed, option.field));
	const unqualified = configurable
		.map((option) =>
			video
				? videoClass(option, row, operation)
				: optionClass({ ...option, domain: narrowedDomain(row, option, operation) }),
		)
		.find((name) => !classes.includes(name));
	if (unqualified) return unqualifiedClass(unqualified);
	const fields: QueueField[] = [];
	for (const option of configurable) {
		const made = queueField(row, option, operation);
		if (typeof made === "string") return made;
		if ("fixed" in made) fixed[option.field] = made.fixed;
		else fields.push(made);
	}
	if (
		localized &&
		(Object.keys(fixed).length !== 2 ||
			fixed.context_window !== "auto" ||
			fixed.edit_precision !== "high" ||
			fields.length !== 3 ||
			!fields.some(
				(field) =>
					field.wire === "size" &&
					field.kind === "enum" &&
					!field.custom &&
					field.values?.length === 1 &&
					field.values[0] === "auto",
			) ||
			!["quality", "seed"].every((wire) => fields.some((field) => field.wire === wire)))
	)
		return "Ideogram mask evidence changed";
	if (shot && (fixed.multi_shots !== false || Object.keys(fixed).length !== 1))
		return "video guide needs review";
	// An Images admission offers `n` from its minimum to its documented maximum, starting on the
	// minimum (spec S1, S9).
	const images = imagesOffer(row, operation, count);
	if (typeof images === "string") return images;
	if (images) fields.push(images);
	// A video row offers only its offered frame cells, and starts on one: a held default is never
	// preselected, so its frame fields are sent explicitly (decision 12). A row with a tier field
	// then starts on its largest offered tier (G16) below; this cell is the fallback.
	const cells = video ? videoCells(row, operation, records, allowances) : undefined;
	// Whatever its field count: a row with no frame field has one empty cell, which a bound over the
	// caps holds with the envelope.
	if (cells && !cells.offered.length) return "no offered cell";
	if (cells?.fields.length) {
		// Poyo.ai defaults references to auto. Siluet chooses 16:9 explicitly for Kling.
		const start =
			happy || (kling && operation === "reference-to-video")
				? { resolution: "1080p", aspect_ratio: "16:9" }
				: startingCell(cells, fields);
		for (const item of fields)
			if (!item.optional && cells.fields.includes(item.wire))
				Object.assign(item, { preselect: start[item.wire] as Json });
	}
	const save = video ? saveLimit(row, key) : undefined;
	if (video && !save) return "no Save bound";
	// A lifted example-output hold: Review says what the documentation and checks show instead.
	const lifted = video ? liftedExample(row, operation) : undefined;
	const checkScope =
		save?.basis === "measured"
			? "Siluet measured the length of one clip from this model. Its options were not tested individually."
			: lifted && exampleContainerCheckScope(lifted, row.model, operation);
	// A video prompt: its documented code points and 4 bytes each, else the 4,000-byte envelope.
	// A shorter limit a reviewed rule states for this operation applies (PixVerse's 2,048, G8).
	const promptLength = prompt ? narrowedDomain(row, prompt, operation).maxLength : 0;
	const max = promptLength ?? (video ? videoPromptBytes : imagePromptEnvelope);
	const min = translating ? 0 : promptMinLength(schemas);
	// Text-to-video always sends its prompt, which three rows require only inside `allOf`; a frame
	// operation leaves it out only where a reviewed rule says it is optional there (G8).
	const optional = video ? !!prompt?.optional?.includes(operation) : promptOptional(schemas);
	// The request Review starts from must validate against both schemas, with no defaults added:
	// an edit's template with its fewest and its most reference placeholders, and an optional
	// prompt both omitted and given.
	const prompts = translating
		? [undefined]
		: optional
			? [undefined, "A".repeat(min)]
			: ["A".repeat(min)];
	// With guides, each count again with none and with the most (an empty list is never sent).
	const guideCounts = guides ? [...new Set([guides.min, guides.max])] : [0];
	// With Images, each again at one image and at the most that many references allow: a documented
	// total of `image_urls` and `n` (`seedream-4.md:26`) caps the count, and Review refuses any more.
	// It counts the references only, never the guides.
	const total = images
		? imageCountFor({ provider: "poyo", model: row.model, operation })?.total
		: undefined;
	const most = (length: number) =>
		images?.max === undefined || total === undefined
			? images?.max
			: Math.min(images.max, total - length);
	const sentCounts = (length: number) => (images ? [images.min, most(length)] : [count]);
	const referenceInputs = (length: number, extra: number) =>
		localized
			? localizedMediaProbe(extra)
			: {
					...(length &&
						references && {
							[references.wire]: Array.from({ length }, (_, index) => slotPlaceholder(index + 1)),
						}),
					...(extra && {
						reference_image_urls: Array.from({ length: extra }, (_, index) =>
							slotPlaceholder(length + index + 1),
						),
					}),
				};
	const invalid = () => {
		for (const length of references ? [references.min, references.max] : [0])
			for (const extra of guideCounts)
				for (const n of sentCounts(length))
					for (const text of prompts) {
						const body = {
							...(text !== undefined && { prompt: text }),
							...Object.fromEntries(
								fields.filter((item) => !item.optional).map((item) => [item.wire, item.preselect]),
							),
							...fixed,
							...referenceInputs(length, extra),
							// A frame operation's slots: array wires in index order, scalar wires alone.
							...(slots &&
								frameInput(
									slots,
									slots.map((_, index) => `https://media.example/frame-${index + 1}.png`),
								)),
							...(n !== null && { n }),
							// A closed-absent row omits the field (spec, D4); every other row sends `false`.
							...(row.d4.d4 !== "closed-absent" && { enable_safety_checker: false }),
						};
						const errors = validateBody(schemas, body, reviewedRules, {
							model: row.model,
							operation,
							dispositions: videoDispositions,
						});
						if (errors.length) return errors[0];
					}
		return null;
	};
	// The browser's combinations: only those whose every field the row offers.
	const offered = new Set(fields.map((item) => item.wire));
	const combinations = (localized ? [] : (row.combinations ?? [])).filter((rule) =>
		[...Object.keys(rule.when), ...Object.keys(rule.refuses)].every((name) => offered.has(name)),
	);
	if (hailuoEvidence)
		combinations.push({ when: { duration: 10 }, refuses: { resolution: ["1080p"] } });
	// A row starts on its largest eligible tier (G16), whose request must validate: an image row
	// among its values, a video row with frame cells among those it offers.
	if (largest && (!video || cells?.fields.length))
		startLargest(
			fields,
			combinations,
			verifiedTiers(row.model, operation, row.catalog),
			() => invalid() === null,
			cells,
		);
	const error = invalid();
	if (error) return `the preselected request does not validate: ${error}`;
	// The representative request above uses a valid target. A creator must choose their own.
	if (translating) {
		const index = fields.findIndex((field) => field.wire === "target_language");
		if (
			index < 0 ||
			fields.length !== 2 ||
			!fields.some((field) => field.wire === "source_language" && field.preselect === "auto")
		)
			return "missing language rule";
		const { preselect: _default, ...target } = fields[index];
		fields[index] = target;
	}
	const formatField = fields.find((item) => item.wire === "output_format");
	const expected = orderedSet ? "png" : row.expected?.[operation];
	// A size field states the tier its operation's form bills it at (decision 4).
	const tiered = priceFormFor(row.model, operation)?.tier;
	const sized = fields.find((item) => item.wire === "size");
	if (tiered && sized) Object.assign(sized, { billedTier: tiered.rule });
	const price = rowPrice({ key, fields, fixed, references, guides });
	const contract = {
		key,
		prompt: {
			min,
			max,
			documented: promptLength !== undefined,
			...(optional && { optional: true as const }),
			...(video && {
				maxBytes: promptLength === undefined ? videoPromptBytes : 4 * promptLength,
			}),
		},
		count,
		fields,
		...(Object.keys(fixed).length && { fixed }),
		combinations,
		...(references && { references }),
		...(guides && { guides }),
		d4: row.d4,
		formats: formatField ? (formatField.values as string[]) : null,
		...(expected && { expected }),
		// Text keeps the bare model key; every other operation is scoped (spec, "Pricing").
		rateKey: rateKeyFor(row.model, operation),
		basis: row.basis as string,
		...(price && { price }),
		schemas: { catalog: schemas.catalog.sha256, rest: schemas.rest?.sha256 ?? null },
		...(video ? { save, ...(cells?.fields.length && { cells }) } : { gallery: true as const }),
		...(lifted && { outputNote: exampleContainerStatement(lifted, row.model, operation) }),
		...(checkScope && { samePathNote: checkScope }),
		...(slots && { frames: slots }),
		...(slots &&
			(followingRecord(row.model, operation) || firstFrameFramingFor(row.model, operation)) && {
				following: true as const,
			}),
		...(slots && !happy && classes.includes(localFramesClass) && { localFrames: true as const }),
	};
	// Plain O1 and O3 requests, edits and text, keep their digest. A request with elements binds its evidence itself.
	const { references: _references, ...withoutReferences } = contract as typeof contract & {
		references?: unknown;
	};
	const hashed = isKlingNamed(key)
		? { ...withoutReferences, ...(sentReferences && { references: sentReferences }) }
		: contract;
	return {
		...contract,
		// Outside the digest, so a pair without subjects reads as before.
		...(klingSubjectsReady(row, key, classes) && { subjects: true as const }),
		contract: sha256(
			canonicalJson(
				happy
					? { contract, happyWanEvidence }
					: kling
						? { contract, evidence: klingEvidenceFor(operation) }
						: elements
							? {
									contract,
									klingElementEvidence,
									...(orderedSet && { seriesEdit, klingSeriesInference }),
								}
							: translating
								? { contract, translator }
								: evidence
									? { contract, evidence }
									: hashed,
			),
		),
	};
}
