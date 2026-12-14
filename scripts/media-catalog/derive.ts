// bun run catalog:derive: turns both Poyo.ai projections, the ledger and the reviewed rules
// into src/lib/shared/media-catalog/poyo-rows.json. Derived rows are data: nothing here makes a
// row Queue-eligible. Verified representatives keep their reviewed descriptors; the deriver
// only cross-checks them and fails on any disagreement.
import { writeFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import {
	documentedTiers,
	heldTiers,
} from "../../src/lib/server/providers/poyo/catalog/image/tiers";
import {
	type OutputNote,
	outputNotes,
	outputQuestions,
} from "../../src/lib/server/providers/poyo/catalog/outputs";
import {
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../src/lib/server/providers/poyo/catalog/overrides";
import {
	type QualifierDisposition,
	qualifierDispositions,
} from "../../src/lib/server/providers/poyo/catalog/qualifiers";
import {
	type ReferenceNote,
	type RoleNote,
	reviewedReferenceNotes,
	reviewedRoleNotes,
} from "../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { retiredPoyoVideoPages } from "../../src/lib/server/providers/poyo/retired-video";
import { wanGuidancePins } from "../../src/lib/server/providers/poyo/wan-guidance";
import { maxReferenceSlots, referenceCap } from "../../src/lib/shared/image-studio/references";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import type { CustomRange } from "../../src/lib/shared/media-catalog/custom-size";
import {
	type DerivedVerifiedOperation,
	derivedVerifiedOperations,
} from "../../src/lib/shared/media-catalog/derived-verified";
import { queueingD4 } from "../../src/lib/shared/media-catalog/eligibility";
import {
	type CatalogSide,
	d4Cell,
	type FilteringEvidence,
	type RestSide,
} from "../../src/lib/shared/media-catalog/filtering";
import { offeredFormats } from "../../src/lib/shared/media-catalog/formats";
import { frameRoleNotes } from "../../src/lib/shared/media-catalog/frame-role-notes";
import {
	type FrameRoleNote,
	type FrameSlot,
	isFrameOperation,
	slotsFor,
} from "../../src/lib/shared/media-catalog/frame-roles";
import type { StatedType, ValueMatch } from "../../src/lib/shared/media-catalog/queue-row";
import { releasedOperations } from "../../src/lib/shared/media-catalog/registry";
import {
	bindsTarget,
	boundRules,
	type Construct,
	type ConstructDisposition,
	type DisputedCombination,
	effectiveDefault,
	type ReviewedRule,
	type Schema,
	uncovered,
	validateBody,
} from "../../src/lib/shared/media-catalog/schema";

export {
	excludedOn,
	narrowedDomain,
	offeredDomain,
	sizeScopedTiers,
	undocumentedTierValues,
} from "./domains";

import type {
	ExplicitRatio,
	InputFollowing,
} from "../../src/lib/server/providers/poyo/catalog/frames/evidence";
import { explicitRatios } from "../../src/lib/server/providers/poyo/catalog/frames/explicit-ratios";
import { inputFollowing } from "../../src/lib/server/providers/poyo/catalog/frames/input-following";
import { sameCell } from "../../src/lib/shared/video-studio/cells";
import {
	hintToken,
	type ReferenceHint,
	referenceOperations,
} from "../../src/lib/shared/video-studio/poyo-references";
import { excludedOn, narrowedDomain } from "./domains";
import { firstFrameEvidenceProblems } from "./first-frame-evidence";
import { sha256 } from "./project";
import pageReviews from "./sources/page-reviews.json";
import catalog from "./sources/poyo-ecfa180.json";
import openapi from "./sources/poyo-openapi-2026-12-13.json";
import record from "./sources/sources.json";
import { verifiedOptions } from "./verified";

const d4Field = "enable_safety_checker";
const freeText = new Set(["prompt", "negative_prompt", "text", "author", "domain_name"]);
/**
 * The output-count convention: `n` whose description begins with one of these (spec, "family
 * conventions"). Any other count needs a reviewed note that quotes the provider.
 */
const countConvention = ["Number of output images", "Number of images to generate"];
export const countNotes: Record<string, string> = {
	"ideogram-vector-1.0/text-to-vector n": "Output count, from 1 to 8. Defaults to 1.",
	"kling-4.0-image n":
		"Number of images. When enable_sequential is false: 1–9, default 1. When enable_sequential is true: 2–10, default 4.",
};
// Question 10 is assigned only after the model's page was read and found silent.
const silentPages = new Set(
	pageReviews.pages.flatMap((page) =>
		Object.entries(page.silent).flatMap(([model, fields]) =>
			(fields as string[]).map((field) => `${model} ${field}`),
		),
	),
);

/**
 * String options whose domain is only prose (inventory "Prose-only domains"). Each is offered
 * only through a reviewed typing rule; until then it has no covered path. Unlisted ones are
 * unknown with question 11.
 */
const proseDomains: Record<string, string> = {
	"midjourney size": "Phase 3 Midjourney actions",
	"midjourney-edit size": "Phase 3 Midjourney actions",
	"midjourney-inpaint task_id": "Phase 3 prerequisites",
	"midjourney-pan task_id": "Phase 3 prerequisites",
	"midjourney-remix task_id": "Phase 3 prerequisites",
	"midjourney-reroll task_id": "Phase 3 prerequisites",
	"midjourney-upscale task_id": "Phase 3 prerequisites",
	"midjourney-variation task_id": "Phase 3 prerequisites",
	"midjourney-video task_id": "Phase 3 prerequisites",
	"midjourney-zoom task_id": "Phase 3 prerequisites",
	"poyo-ai/image-translator source_language": "question 6",
	"poyo-ai/image-translator target_language": "question 6",
	"wan2.7-edit-video audio_setting": "Phase 3 source-video work",
	"poyo-ai/video-translator source_language": "Phase 3 source-video work",
	"poyo-ai/video-translator target_language": "Phase 3 source-video work",
	"heygen-avatar-6 voice": "Phase 3 audio and avatars",
	"heygen-avatar-6 avatar": "Phase 3 audio and avatars",
	"heygen-avatar-6-turbo voice": "Phase 3 audio and avatars",
	"heygen-avatar-6-turbo avatar": "Phase 3 audio and avatars",
	"create-music-video task_id": "Phase 3 prerequisites",
	"create-music-video audio_id": "Phase 3 prerequisites",
	"generate-music-cover task_id": "Phase 3 prerequisites",
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Entry = (typeof catalog.entries)[number];
export type Domain = {
	values?: Json[];
	minimum?: number;
	maximum?: number;
	maxLength?: number;
};
export type DerivedOption = {
	field: string;
	kind:
		| "enum"
		| "integer"
		| "number"
		| "boolean"
		| "free-text"
		| "prose"
		| "count"
		| "construct"
		| "rule";
	/** The domain both sources accept; for free text, the documented length. */
	domain: Domain;
	/** Each source's domain where they disagree. */
	disputed?: { catalog: Domain; api: Domain };
	default: { state: "resolved"; value: Json } | { state: "unresolved"; reason: string };
	/** Why the option has no covered path beyond its row's slice, if any. */
	gap?: { state: "pending" | "unknown"; reason: string; question?: number };
	/** The state of values beyond a reviewed rule's listed set, such as custom sizes. */
	custom?: {
		state: "pending" | "unknown";
		reason: string;
		question?: number;
		envelope?: true;
		range?: CustomRange;
	};
	/** The operations on which a reviewed rule says the field may be omitted. */
	optional?: string[];
	/** What the provider does when the optional field is left out. */
	omitted?: string;
	/** The documented value a reviewed rule says the composer starts on. */
	preselect?: string;
	/**
	 * Pairs a reviewed rule refuses while Poyo.ai's sources dispute them, each unknown with
	 * question 8 and both quotes once the key has a covered path.
	 */
	disputedCombinations?: {
		when: Record<string, ValueMatch>;
		refuses: Record<string, ValueMatch[]>;
		question: 8;
		quotes: string[];
	}[];
	/**
	 * Names a page allows beyond its listed values without listing them (G10a, R3.1): unknown with
	 * question 11, apart from the custom branch.
	 */
	unlisted?: { state: "unknown"; reason: string; question: 11; values: string };
	/**
	 * Documented values held back until a later slice (G10a D2): one envelope item, and the offered
	 * domain leaves them out. ToAPIs Kling 4.0's `8K` waits for G13d.
	 */
	held?: { values: Json[]; slice: string; reason: string; envelope: true };
	/** Tiers whose output a ToAPIs page bounds, so they are not undocumented (G10a D2). */
	documentedTiers?: Json[];
};
/** A pair of values a schema or rule refuses together: `when` one field matches, `refuses` others. */
export type Combination = {
	when: Record<string, ValueMatch>;
	refuses: Record<string, ValueMatch[]>;
};
/**
 * How a reference edit sends its ordered `image_urls`: 1 to the documented maximum, at most 10
 * (an undocumented maximum keeps Siluet's cap). Order is promised only where a reviewed quote
 * says so on each source; otherwise Review states the caveat. A video reference mode (G8b) sends
 * its reviewed wire, 1 to the smaller of its documented maximum and 10, with its order
 * promised where a bound quote says so and the prompt's naming hint where one is quoted.
 */
export type References = {
	wire: "image_urls" | "reference_image_urls";
	min: number;
	max: number;
	/** The documented maximum: a `maxItems` or a bound reference note, or null when undocumented. */
	documentedMax: number | null;
	order: { promised: true; quote: string } | { caveat: true };
	/** How the prompt names the references, as a bound quote gives it (G8b). */
	hint?: ReferenceHint;
};
/**
 * A second-role input an edit sends beside its references (G6b): Ideogram's `reference_image_urls`,
 * 0 to its documented maximum, emitted only where a reviewed role note binds each pinned source.
 * No source states an order, so Review states the caveat. `role` is a bound page's sentence on
 * what the input does.
 */
export type Guides = {
	wire: "reference_image_urls";
	min: number;
	max: number;
	order: { caveat: true };
	role?: string;
};
export type DerivedRow = {
	/** A ToAPIs video row whose one-output count note is missing or stale (G11a decision 1). */
	countHeld?: true;
	model: string;
	media: string;
	route: string;
	operations: string[];
	category: string | null;
	catalog: string | null;
	/** SHA-256 of the model's OpenAPI (REST) input, or null without a spec. */
	rest: string | null;
	spec: string | null;
	basis: string | null;
	d4: FilteringEvidence;
	/** Reasons the whole row is pending, whatever its slice. */
	pending: string[];
	/**
	 * Reasons only some operations are pending: a construct a reviewed disposition covers on the
	 * other operations, or an operation without a valid minimal request.
	 */
	operationPending?: Record<string, string[]>;
	/**
	 * How each evaluated operation sends one output: `1` where a documented count field accepts
	 * 1, `null` where a reviewed note shows that mode returns one output. Absent when none is.
	 */
	counts?: Record<string, number | null>;
	/** Why an evaluated operation has no evidence of one output, by operation. */
	outputPending?: Record<string, string>;
	/**
	 * The output type a mode without an `output_format` option states it returns, by operation:
	 * bria-rmbg-3.0's "transparent PNG", Recraft V4.1's WebP. Gallery still verifies what arrives.
	 */
	expected?: Record<string, StatedType>;
	/**
	 * The container of the example output a bound Poyo.ai model page shows, by operation: the
	 * lowercase extension of its file name (`mp4`, `webm`). Absent where no page note binds one.
	 */
	examples?: Record<string, string>;
	inputs: string[];
	options: DerivedOption[];
	/** The schemas' `not {A, B}` combinations, which the composer disables and Queue refuses. */
	combinations?: Combination[];
	/** The ordered references an edit or a background removal sends, when the row has one. */
	references?: References;
	/** Above the schemas' intersection: an unknown coverage tail, never a Queue choice. */
	disputedReferenceMax?: { catalog: number; rest: number };
	/** The second-role input an edit sends after its references, where a role note binds it. */
	guides?: Guides;
	/**
	 * Each frame operation's slots in role order, where reviewed role notes quote every role (G8).
	 * A frame operation without them is refused "role not quoted".
	 */
	frames?: Record<string, readonly FrameSlot[]>;
};

const isSchema = (value: unknown): value is Schema =>
	!!value && typeof value === "object" && !Array.isArray(value);
const propertiesOf = (schema: Schema | null) =>
	(schema && isSchema(schema.properties) ? schema.properties : {}) as Record<string, Schema>;

/** A top-level input's own declaration, never one found on a prototype. */
const ownDeclaration = (schema: Schema | null, field: string) => {
	const properties = propertiesOf(schema);
	return Object.hasOwn(properties, field) ? properties[field] : undefined;
};

/** A reviewed quote must be the provider's words in the description it is bound to. */
function quoted(quote: string, declaration: Schema | null | undefined, name: string) {
	const description = declaration?.description;
	if (!quote || typeof description !== "string" || !description.includes(quote))
		throw new Error(`${name} quotes text its field's description lacks.`);
}

function side(schema: Schema | null): RestSide {
	if (!schema) return "none";
	if (Object.hasOwn(propertiesOf(schema), d4Field)) return "declared";
	return schema.additionalProperties === false ? "closed" : "open";
}

function domainOf(declaration: Schema): Domain {
	const domain: Domain = {};
	if (Array.isArray(declaration.enum)) domain.values = declaration.enum as Json[];
	for (const key of ["minimum", "maximum", "maxLength"] as const)
		if (typeof declaration[key] === "number") domain[key] = declaration[key] as number;
	return domain;
}

/** The domain both sources accept, and whether they disagree. */
function shared(a: Domain, b: Domain | undefined) {
	if (!b) return { domain: a, disputed: false };
	const domain: Domain = {};
	if (a.values && b.values) {
		const both = b.values.map((value) => JSON.stringify(value));
		domain.values = a.values.filter((value) => both.includes(JSON.stringify(value)));
	} else if (a.values || b.values) domain.values = a.values ?? b.values;
	const tighter = (
		key: "minimum" | "maximum" | "maxLength",
		pick: (x: number, y: number) => number,
	) => {
		const [x, y] = [a[key], b[key]];
		if (x !== undefined && y !== undefined) domain[key] = pick(x, y);
		else if (x !== undefined || y !== undefined) domain[key] = x ?? y;
	};
	tighter("minimum", Math.max);
	tighter("maximum", Math.min);
	tighter("maxLength", Math.min);
	return { domain, disputed: canonicalJson(a) !== canonicalJson(b) };
}

// A media or subject input, never a creator option: a URI, an array of URIs, or a media or
// subject name. An array of other values, such as Recraft's `colors` palette of RGB objects, is
// an option.
export const isMedia = (field: string, declaration: Schema) =>
	declaration.format === "uri" ||
	(isSchema(declaration.items) && declaration.items.format === "uri") ||
	/_urls?$/.test(field) ||
	/^(elements|keyframes|kling_elements|multi_prompt)$/.test(field);

/** An output count only under the description convention or a reviewed note. */
function isCount(model: string, field: string, declaration: Schema) {
	const description = typeof declaration.description === "string" ? declaration.description : "";
	if (Object.hasOwn(countNotes, `${model} ${field}`)) {
		if (description !== countNotes[`${model} ${field}`])
			throw new Error(`The ${model} ${field} count note no longer matches its description.`);
		return true;
	}
	return field === "n" && countConvention.some((opening) => description.startsWith(opening));
}

function kindOf(model: string, field: string, declaration: Schema): DerivedOption["kind"] {
	if (isCount(model, field, declaration)) return "count";
	if (freeText.has(field)) return "free-text";
	if (Array.isArray(declaration.enum)) return "enum";
	if (declaration.type === "integer") return "integer";
	if (declaration.type === "number") return "number";
	if (declaration.type === "boolean") return "boolean";
	if (declaration.type === "string" && !declaration.pattern && !declaration.format) return "prose";
	return "construct";
}

/** Kinds a construct-less rule leaves as they are: it only adds its check to them. */
const typedKinds = new Set<DerivedOption["kind"]>([
	"integer",
	"count",
	"free-text",
	"enum",
	"boolean",
]);

/**
 * The quotes of a combination the sources dispute, each checked where it is bound: the schema's
 * words on the rule's field at the rule's hash, the billing note at the row's price basis, and each
 * pinned docs page's recorded words. A changed basis or a missing quote fails derivation until the
 * combination is reviewed again.
 */
function disputedQuotes(
	rule: ReviewedRule,
	disputed: DisputedCombination,
	row: RowEvidence,
	pages: NonNullable<RowSources["pages"]>,
	model: string,
) {
	const schema = (rule.source === "catalog" ? row.catalog : row.rest)?.schema;
	quoted(disputed.schema, schema && quoteSite(schema, rule), `${rule.id} disputed combination`);
	if (row.basis !== disputed.billing.sha256)
		throw new Error(`${rule.id} disputed combination binds a stale billing basis: re-review it.`);
	if (!billingText(row.billing).some((text) => text.includes(disputed.billing.quote)))
		throw new Error(`${rule.id} disputed combination quotes billing text the entry lacks.`);
	for (const doc of disputed.docs) {
		if (doc.model !== model) continue;
		const page = pages[doc.url];
		const text = rule.field === null ? undefined : page?.disputed?.[model]?.[rule.field];
		if (page?.sha256 !== doc.sha256 || typeof text !== "string" || !text.length)
			throw new Error(`${rule.id} disputed combination binds a page review it lacks.`);
	}
	return [
		`schema: ${disputed.schema}`,
		`billing: ${disputed.billing.quote}`,
		...disputed.docs
			.filter((doc) => doc.model === model)
			.map((doc) => `${doc.url}: ${pages[doc.url]?.disputed?.[model]?.[rule.field as string]}`),
		...disputed.pages.map((page) => `${page.url} (${page.accessedAt}): ${page.quote}`),
	];
}

/**
 * The field sets one operation's minimal request tries: text-to-video its required inputs and the
 * prompt, text-to-image its required inputs, an edit or background removal its references too, a
 * frame mode its prompt alone and with each media input, and a reference mode (G8b) its prompt and
 * its reference wire. An operation no landed slice maps tries the required inputs alone and with
 * each media input.
 */
export function minimalAttempts(
	operation: string,
	required: string[],
	inputs: string[],
	properties: Record<string, Schema>,
) {
	if (operation === "text-to-video")
		return [Object.hasOwn(properties, "prompt") ? [...required, "prompt"] : required];
	if (operation === "text-to-image") return [required];
	// A frame mode (G8) sends its prompt where the schema declares one, and its frames.
	if (isFrameOperation(operation)) {
		const base = Object.hasOwn(properties, "prompt") ? [...required, "prompt"] : required;
		return [base, ...inputs.map((input) => [...base, input])];
	}
	if (referenceOperations.includes(operation)) {
		const wire = inputs.includes("reference_image_urls") ? "reference_image_urls" : "image_urls";
		return [
			[...new Set([...required, ...(Object.hasOwn(properties, "prompt") ? ["prompt"] : []), wire])],
		];
	}
	if (
		(operation === "reference-image-edit" || operation === "image-background-removal") &&
		inputs.includes("image_urls")
	)
		return [[...required, "image_urls"]];
	return [required, ...inputs.map((input) => [...required, input])];
}

/** A body of only the required inputs, each with the smallest documented value. */
function minimalBody(required: string[], properties: Record<string, Schema>) {
	const body: Record<string, Json> = {};
	for (const field of required) {
		const declaration = Object.hasOwn(properties, field) ? properties[field] : {};
		const items = isSchema(declaration.items) ? declaration.items : {};
		if (Array.isArray(declaration.enum)) body[field] = declaration.enum[0] as Json;
		else if (declaration.type === "array")
			body[field] = Array.from(
				{ length: Math.max(1, Number(declaration.minItems ?? 1)) },
				(_, i) => (items.type === "string" ? `https://media.example/${i}.png` : {}),
			);
		else if (declaration.type === "integer" || declaration.type === "number")
			body[field] = Number(declaration.minimum ?? 1);
		else if (declaration.type === "boolean") body[field] = false;
		else if (declaration.format === "uri" || /_url$/.test(field))
			body[field] = "https://media.example/0.png";
		else body[field] = "A".repeat(Math.max(1, Number(declaration.minLength ?? 1)));
	}
	return body;
}

const constructNames = (found: Construct[]) => [
	...new Set(
		found.map(({ construct, within }) => (within ? `${construct} in ${within}` : construct)),
	),
];

function filtering(catalogSide: CatalogSide | null, restSide: RestSide): FilteringEvidence {
	if (catalogSide) return d4Cell(catalogSide, restSide);
	// Not in the pinned catalog: the REST input alone, until a re-pin lists the entry.
	if (restSide === "declared") return { d4: "declared" };
	if (restSide === "closed") return { d4: "closed-absent", closedBy: "api" };
	if (restSide === "open") return { d4: "open-absent" };
	return { d4: "unknown" };
}

/** The Output Schema conditions a bound model page's body met, at the SHA-256 checked. */
export type OutputSchemaVerdict = {
	readonly sha256: string;
	readonly problems: readonly string[];
	/** The frame modes' verdict, recorded where the page's rows take frame operations (G8). */
	readonly frames?: readonly string[];
	/** Reference mode's verdict, recorded where the page's rows take reference-to-video (G8b). */
	readonly references?: readonly string[];
	/** The edits' verdict, recorded where an image page's rows take reference edits. */
	readonly edits?: readonly string[];
	/** An image page, whose `problems` are text-to-image's: its example holds one image. */
	readonly media?: "image";
	/** Each sentence read by hand as no promise of several outputs, with why. */
	readonly reviewed?: Readonly<Record<string, string>>;
};

/** A Poyo.ai site model page, whose example response counts only under its checked conditions. */
export const isModelPage = (url: string) =>
	/^https:\/\/poyo\.ai\/models\/[a-z0-9][a-z0-9-]*\/llms\.txt$/.test(url);

/** A page review's one-output findings: per model, per operation, a quote or "silent". */
export type PageOutputs = Readonly<Record<string, Readonly<Record<string, string>>>>;
/** A page review's recorded constraint text, per model and field, for a rule's `page` quotes. */
export type PageConstraints = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * Where a reviewed quote stands: `quoteAt` names a top-level property, or null for the schema's
 * own description; without it, the bound field's own description (the schema's, for a rule on
 * the whole body).
 */
const quoteSite = (
	schema: Schema,
	{ field, quoteAt }: { field: string | null; quoteAt?: string | null },
) => {
	const at = quoteAt === undefined ? field : quoteAt;
	return at === null ? schema : ownDeclaration(schema, at);
};

/** The evidence one row derives from: the OpenAPI projection and the reviewed rules. */
export type RowSources = {
	readonly models: Readonly<Record<string, { input: string; spec: string; shared?: true }>>;
	readonly schemas: Readonly<Record<string, Schema>>;
	readonly rules: readonly ReviewedRule[];
	readonly overrides?: readonly ReviewedOverride[];
	/** Each in-scope spec's `info.description`, by spec path. */
	readonly descriptions?: Readonly<Record<string, string>>;
	/** Each listed spec's SHA-256, by path. */
	readonly manifest?: Readonly<Record<string, string>>;
	/**
	 * Reviewed model pages by URL: their SHA-256 and, per model and operation, the recorded
	 * one-output quote or "silent".
	 */
	readonly pages?: Readonly<
		Record<
			string,
			{
				sha256: string;
				outputs: PageOutputs;
				constraints?: PageConstraints;
				/** Per model and field, the page's side of a combination the sources dispute. */
				disputed?: PageConstraints;
				/** Per model and field, the page words a reviewed override quotes. */
				overrides?: PageConstraints;
				/** A Poyo.ai model page's `outputSchemaProblems()` verdict, at the body's SHA-256. */
				outputSchema?: OutputSchemaVerdict;
				/**
				 * Per model and wire, the page's sentence on what a second-role input does (G6b), or the
				 * words that give a frame slot its role (G8).
				 */
				roles?: PageConstraints;
				/** Per model, the page's words that a frame operation follows its frame (G8). */
				following?: Readonly<Record<string, string>>;
				/** Per model and operation, the page's frame-mode example that sends a ratio (G8). */
				ratios?: PageConstraints;
				/** Per model and wire, the page's words a video reference note quotes (G8b). */
				references?: PageConstraints;
				/**
				 * Per model and operation, a held page's example container (G8b): `none` where its
				 * example names no file. No one-output note binds a held page.
				 */
				examples?: PageConstraints;
			}
		>
	>;
	readonly outputNotes?: readonly OutputNote[];
	readonly fieldExclusions?: readonly ReviewedFieldExclusion[];
	readonly referenceNotes?: readonly ReferenceNote[];
	readonly roleNotes?: readonly RoleNote[];
	/** Reviewed frame role notes (G8). */
	readonly frameRoleNotes?: readonly FrameRoleNote[];
	/** Reviewed readings of a top-level construct on some operations (`x-server-validation`). */
	readonly dispositions?: readonly ConstructDisposition[];
};
export const pinned: RowSources = {
	models: openapi.models as RowSources["models"],
	schemas: openapi.schemas as RowSources["schemas"],
	rules: reviewedRules,
	overrides: reviewedOverrides,
	descriptions: openapi.descriptions,
	manifest: Object.fromEntries(openapi.manifest.map(({ path, sha256 }) => [path, sha256])),
	// A page watched by its quoted sections has no digest, so no evidence binds it.
	pages: Object.fromEntries(
		pageReviews.pages.flatMap(({ sha256, ...page }) => {
			if (sha256 === undefined) return [];
			return [
				[
					page.url,
					{
						sha256,
						outputs: (("outputs" in page && page.outputs) || {}) as PageOutputs,
						constraints: (("constraints" in page && page.constraints) || {}) as PageConstraints,
						disputed: (("disputed" in page && page.disputed) || {}) as PageConstraints,
						overrides: (("overrides" in page && page.overrides) || {}) as PageConstraints,
						roles: (("roles" in page && page.roles) || {}) as PageConstraints,
						following: (("following" in page && page.following) || {}) as Record<string, string>,
						ratios: (("ratios" in page && page.ratios) || {}) as PageConstraints,
						references: (("references" in page && page.references) || {}) as PageConstraints,
						examples: (("examples" in page && page.examples) || {}) as PageConstraints,
						...("outputSchema" in page && {
							outputSchema: page.outputSchema as OutputSchemaVerdict,
						}),
					},
				],
			];
		}),
	),
	outputNotes,
	fieldExclusions: reviewedFieldExclusions,
	referenceNotes: reviewedReferenceNotes,
	roleNotes: reviewedRoleNotes,
	frameRoleNotes,
	dispositions: videoDispositions,
};

// Verified representatives keep their reviewed descriptors (spec, "Families and admission"), per
// released operation: H3 Max's text keeps its descriptor while its frame operations derive (G8).
const releasedPairs = new Set<string>(
	releasedOperations
		.filter(({ key }) => key.provider === "poyo")
		.map(({ key }) => `${key.model} ${key.operation}`),
);
const queueing = new Set(queueingD4);
/**
 * The operations whose output count derive evaluates: text-to-image, reference edits,
 * text-to-video (G7), the frame operations (G8) and reference-to-video (G8b) on a queueing D4 state
 * (closed-absent since G6), and background removal whatever its D4 state. Mask edits, image sets,
 * SVG, GIF and the other video modes wait for their own slices.
 */
function evaluatesOutput(operation: string, d4: string) {
	if (operation === "image-background-removal") return true;
	return (
		(operation === "text-to-image" ||
			operation === "reference-image-edit" ||
			operation === "text-to-video" ||
			operation === "reference-to-video" ||
			isFrameOperation(operation)) &&
		queueing.has(d4)
	);
}

/** Every string at any depth of a catalog entry's billing record. */
const billingText = (value: unknown): string[] =>
	typeof value === "string"
		? [value]
		: value && typeof value === "object"
			? Object.values(value).flatMap(billingText)
			: [];

/** What a one-output note may bind besides the projected specs and pages: the row's own sources. */
type RowEvidence = {
	readonly catalog: { readonly schema: Schema; readonly sha256: string } | null;
	readonly rest: { readonly schema: Schema; readonly sha256: string } | null;
	readonly basis: string | null;
	readonly billing: unknown;
};

/**
 * A schema's top-level `allOf` branches of the form `not {A: one value, B: values}` with both
 * required: the composer disables the pair, and the validator refuses it.
 */
function combinationsOf(schema: Schema | null): Combination[] {
	const branches = schema && Array.isArray(schema.allOf) ? schema.allOf : [];
	return branches.flatMap((branch): Combination[] => {
		const not = isSchema(branch) && Object.keys(branch).length === 1 ? branch.not : undefined;
		if (!isSchema(not) || !isSchema(not.properties) || !Array.isArray(not.required)) return [];
		const fields = Object.entries(not.properties as Record<string, Schema>);
		if (
			fields.length !== 2 ||
			Object.keys(not).some((key) => key !== "properties" && key !== "required") ||
			not.required.length !== 2 ||
			!fields.every(
				([field, constraint]) =>
					(not.required as unknown[]).includes(field) &&
					Object.keys(constraint).length === 1 &&
					Array.isArray(constraint.enum),
			)
		)
			return [];
		const [[a, first], [b, second]] = fields;
		const single = (first.enum as Json[]).length === 1;
		const [when, whenValue, refused, values] = single
			? [a, (first.enum as Json[])[0], b, second.enum as Json[]]
			: [b, (second.enum as Json[])[0], a, first.enum as Json[]];
		if (!single && (second.enum as Json[]).length !== 1) return [];
		return [{ when: { [when]: whenValue }, refuses: { [refused]: values } }];
	});
}

/**
 * Whether a reviewed note shows this mode returns one output: its quote stands in the bound
 * source at the bound digest. A quote missing from a source at its digest fails derivation; a
 * changed digest makes the note stale.
 */
function noted(
	model: string,
	operation: string,
	{ outputNotes: notes = [], descriptions = {}, manifest = {}, pages = {} }: RowSources,
	row: RowEvidence,
) {
	return notes.find((note) => {
		if (note.model !== model || note.operation !== operation) return false;
		const { source } = note;
		const [digest, texts]: [string | null | undefined, unknown[]] =
			source.kind === "openapi-info"
				? [manifest[source.spec], [descriptions[source.spec]]]
				: source.kind === "page"
					? [pages[source.url]?.sha256, [pages[source.url]?.outputs[model]?.[operation]]]
					: source.kind === "schema"
						? [row[source.source]?.sha256, [row[source.source]?.schema.description]]
						: [row.basis, billingText(row.billing)];
		if (digest !== source.sha256) return false;
		if (!note.quote || !texts.some((text) => typeof text === "string" && text.includes(note.quote)))
			throw new Error(`The ${model} ${operation} output note quotes text its source lacks.`);
		return source.kind !== "page" || modelPageProblem(note, pages) === null;
	});
}

/** The image operations a model page's one-output note may bind. */
const imageOperations = ["text-to-image", "reference-image-edit"];

/**
 * Why a note bound to a Poyo.ai model page is not evidence of one output, or null: it needs the
 * response-shape sentence beside its example in the same recorded section, and the page's
 * Output Schema verdict, checked at the page's pinned SHA-256, must be clean.
 */
function modelPageProblem(note: OutputNote, pages: NonNullable<RowSources["pages"]>) {
	if (note.source.kind !== "page" || !isModelPage(note.source.url)) return null;
	const page = pages[note.source.url];
	const text = page?.outputs[note.model]?.[note.operation];
	if (!note.shape || typeof text !== "string" || !text.includes(note.shape))
		return "the note quotes no response shape from its section";
	const verdict = page?.outputSchema;
	if (!verdict || verdict.sha256 !== page.sha256)
		return "the page's Output Schema is not checked at its pinned hash";
	// An image page binds only the image modes, and a video page only the video ones.
	const image = imageOperations.includes(note.operation);
	if (image !== (verdict.media === "image"))
		return image
			? "the page's Output Schema is not checked for one image"
			: "the page's Output Schema is checked for images, not video";
	if (note.operation === "reference-image-edit") {
		if (!verdict.edits) return "the page's edit prose is not checked";
		return verdict.problems[0] ?? verdict.edits[0] ?? null;
	}
	// The frame modes read their own prose (G8), and so does reference mode (G8b).
	if (isFrameOperation(note.operation)) {
		if (!verdict.frames) return "the page's frame-mode prose is not checked";
		return verdict.problems[0] ?? verdict.frames[0] ?? null;
	}
	if (note.operation === "reference-to-video") {
		if (!verdict.references) return "the page's reference-mode prose is not checked";
		return verdict.problems[0] ?? verdict.references[0] ?? null;
	}
	return verdict.problems[0] ?? null;
}

/**
 * The lowercase extension of the example video a model-page note quotes, or null without one. An
 * image's format comes from its row's options, not the example.
 */
const exampleContainer = (note: OutputNote) =>
	note.source.kind === "page" &&
	isModelPage(note.source.url) &&
	!imageOperations.includes(note.operation)
		? (/"file_url": "[^"]*\.([a-z0-9]+)"/i.exec(note.quote)?.[1]?.toLowerCase() ?? null)
		: null;

/** The condition a row's model-page note fails, as its pending reason names it. */
function pageCondition(model: string, operation: string, sources: RowSources) {
	const pages = sources.pages ?? {};
	for (const note of sources.outputNotes ?? []) {
		if (note.model !== model || note.operation !== operation || note.source.kind !== "page")
			continue;
		if (pages[note.source.url]?.sha256 !== note.source.sha256) continue;
		const problem = modelPageProblem(note, pages);
		if (problem) return problem;
	}
	return null;
}

/**
 * A rule's page constraints must stand in the page's review at the digest the rule was checked
 * against; a re-pinned page or a missing quote fails derivation until the rule is reviewed again.
 */
function pageQuoted(
	rule: ReviewedRule,
	page: { sha256: string; constraints?: PageConstraints } | undefined,
) {
	const text = rule.field === null ? undefined : page?.constraints?.[rule.model]?.[rule.field];
	if (
		!rule.page ||
		page?.sha256 !== rule.page.sha256 ||
		typeof text !== "string" ||
		!rule.page.quotes.length ||
		rule.page.quotes.some((quote) => !quote || !text.includes(quote))
	)
		throw new Error(`${rule.id} quotes page text its pinned review lacks.`);
}

/** IDs a Poyo.ai docs page retired: their rows never queue, whatever the catalog lists. */
const retiredPoyoIds = new Set(retiredPoyoVideoPages.flatMap(({ models }) => models));
/** The pending reason of a retired ID's row. */
export const retiredReason = "retired by Poyo.ai";

/** A ledger row's fields a derived row keeps. */
export type LedgerRow = { media: string; route: string | null; operations: string[] };
/** A catalog entry's projected fields. */
export type CatalogEntry = Pick<
	Entry,
	"model_id" | "category" | "status" | "service_type" | "execution_mode"
> & { input_schema: Schema; billing: unknown };

/** One documented Poyo.ai ID's row, from its catalog entry and OpenAPI input. */
export function deriveRow(
	row: LedgerRow,
	model: string,
	entry: CatalogEntry | undefined,
	sources: RowSources = pinned,
): DerivedRow {
	const {
		models,
		schemas,
		rules: allRules,
		overrides = [],
		fieldExclusions = [],
		pages = {},
	} = sources;
	const api = Object.hasOwn(models, model) ? models[model] : undefined;
	const apiSchema = api && Object.hasOwn(schemas, api.input) ? schemas[api.input] : null;
	const catalogSchema = entry ? entry.input_schema : null;
	const schemaSources = [catalogSchema, apiSchema].filter((schema): schema is Schema => !!schema);
	const catalogSha = catalogSchema && sha256(canonicalJson(catalogSchema));
	const bindings = [
		...(catalogSchema
			? [{ schema: catalogSchema, sha256: catalogSha, source: "catalog" as const }]
			: []),
		...(apiSchema && api
			? [{ schema: apiSchema, sha256: api.input, source: "rest" as const }]
			: []),
	].map((binding) => ({ ...binding, rules: allRules }));
	for (const { schema, sha256: digest, source } of bindings)
		for (const rule of allRules)
			if (rule.source === source && rule.schemaSha256 === digest) {
				quoted(rule.quote, quoteSite(schema, rule), rule.id);
				if (rule.page) pageQuoted(rule, pages[rule.page.url]);
			}
	for (const override of overrides)
		if (override.model === model && catalogSchema && override.schemaSha256 === catalogSha) {
			const name = `The ${model} ${override.field} override`;
			// A page-sourced override's words stand in that page's review, at its pinned digest.
			if (override.page) {
				const page = pages[override.page.url];
				const text = page?.overrides?.[model]?.[override.field];
				if (
					page?.sha256 !== override.page.sha256 ||
					typeof text !== "string" ||
					!override.quote ||
					!text.includes(override.quote)
				)
					throw new Error(`${name} quotes page text its pinned review lacks.`);
			} else quoted(override.quote, ownDeclaration(catalogSchema, override.field), name);
		}
	// A field exclusion that covers every operation of the row removes the option. One that covers
	// only some keeps it in the row, and `excludedOn()` filters it on those operations.
	const excluded = new Set<string>();
	for (const exclusion of fieldExclusions) {
		if (exclusion.model !== model || !catalogSchema || exclusion.schemaSha256 !== catalogSha)
			continue;
		quoted(
			exclusion.quote,
			quoteSite(catalogSchema, exclusion),
			`The ${model} ${exclusion.field} exclusion`,
		);
		const covered = fieldExclusions.filter(
			(other) =>
				other.model === model &&
				other.field === exclusion.field &&
				other.schemaSha256 === catalogSha,
		);
		if (row.operations.every((operation) => covered.some((other) => other.operation === operation)))
			excluded.add(exclusion.field);
	}
	const dispositions = sources.dispositions ?? [];
	const rules = bindings.flatMap(({ schema, ...binding }) =>
		boundRules(schema, { ...binding, model }),
	);
	// Constructs on any operation; a reviewed disposition clears a construct on its operations only.
	const uncoveredOn = (operation?: string) =>
		bindings.flatMap(({ schema, ...binding }) =>
			uncovered(schema, { ...binding, model, operation, dispositions }),
		);
	const unsupported = uncoveredOn();
	const required = [
		...new Set(
			schemaSources.flatMap((schema) => (Array.isArray(schema.required) ? schema.required : [])),
		),
	] as string[];
	const pending: string[] = [];
	// A docs page's retirement notice outranks a pinned catalog that still lists the ID.
	if (retiredPoyoIds.has(model)) pending.push(retiredReason);
	if (!entry) pending.push("not in the pinned catalog");
	if (entry && (entry.service_type !== "generate" || entry.execution_mode !== "async"))
		pending.push(`service ${entry.service_type}/${entry.execution_mode}`);
	// Each operation's schema reasons; those every operation shares keep the whole row pending.
	const schemaReasons = (found: Construct[]) => {
		const reasons: string[] = [];
		const whole = found.filter(({ field }) => field === null);
		if (whole.length) reasons.push(`schema uses ${constructNames(whole).join(", ")}`);
		const onRequired = found.filter(({ field }) => field !== null && required.includes(field));
		if (onRequired.length)
			reasons.push(
				`required input uses ${[...new Set(onRequired.map(({ field, construct }) => `${field} ${construct}`))].join(", ")}`,
			);
		return reasons;
	};
	const perOperation = new Map(
		row.operations.map((operation) => [operation, schemaReasons(uncoveredOn(operation))]),
	);
	const d4 = filtering(
		catalogSchema ? (side(catalogSchema) as CatalogSide) : null,
		side(apiSchema),
	);
	if (d4.d4 === "contradiction" || d4.d4 === "refused" || d4.d4 === "unknown")
		pending.push(`D4 ${d4.d4}`);

	const basis = entry
		? sha256(canonicalJson({ billing: entry.billing, input_schema: entry.input_schema }))
		: null;
	const evidence: RowEvidence = {
		catalog: catalogSchema && catalogSha ? { schema: catalogSchema, sha256: catalogSha } : null,
		rest: apiSchema && api ? { schema: apiSchema, sha256: api.input } : null,
		basis,
		billing: entry?.billing,
	};
	const catalogProps = propertiesOf(catalogSchema);
	const apiProps = propertiesOf(apiSchema);
	const fields = [...new Set([...Object.keys(catalogProps), ...Object.keys(apiProps)])].sort();
	const inputs: string[] = [];
	const options: DerivedOption[] = [];
	for (const field of fields) {
		if (field === d4Field || excluded.has(field)) continue;
		const inCatalog = ownDeclaration(catalogSchema, field);
		const inApi = ownDeclaration(apiSchema, field);
		const declaration = (inCatalog ?? inApi) as Schema;
		if (isMedia(field, declaration)) {
			inputs.push(field);
			continue;
		}
		// A shared multi-model spec lists other models' fields too. The closed catalog entry is
		// this model's own contract, so such a field is simply not one of its options.
		if (!inCatalog && api?.shared && catalogSchema?.additionalProperties === false) continue;
		const found = unsupported.filter((construct) => construct.field === field);
		const bound = rules.filter((rule) => rule.field === field);
		// A rule that replaces a construct types the field. A construct-less rule only adds its check
		// to a typed field, which keeps its kind; on a prose field it types the field.
		const own = kindOf(model, field, declaration);
		const kind = found.length
			? "construct"
			: bound.some((rule) => rule.constructs.length) || (bound.length && !typedKinds.has(own))
				? "rule"
				: own;
		const a = domainOf(declaration);
		const b = inCatalog && inApi ? domainOf(inApi) : undefined;
		const { domain, disputed } = shared(a, b);
		// A reviewed rule whose domain is a listed set projects as an enum of those values.
		const fieldRules = kind === "rule" ? bound : [];
		if (fieldRules.length && fieldRules.every((rule) => rule.values))
			domain.values = (fieldRules[0].values as string[]).filter((value) =>
				fieldRules.every((rule) => rule.values?.includes(value)),
			);
		const custom = fieldRules.find((rule) => rule.custom)?.custom;
		const optional = [...new Set(bound.flatMap((rule) => rule.optional ?? []))];
		const preselect = bound.find((rule) => rule.preselect !== undefined)?.preselect;
		const omitted = bound.find((rule) => rule.omitted)?.omitted;
		const contested = bound.flatMap((rule) =>
			(rule.combinations ?? []).flatMap((combination) =>
				combination.disputed
					? [
							{
								when: combination.when as Record<string, ValueMatch>,
								refuses: combination.refuses as Record<string, ValueMatch[]>,
								question: 8 as const,
								quotes: disputedQuotes(rule, combination.disputed, evidence, pages, model),
							},
						]
					: [],
			),
		);
		const resolved = effectiveDefault(schemaSources, field);
		const option: DerivedOption = {
			field,
			kind,
			domain,
			default:
				resolved.state === "resolved"
					? { state: "resolved", value: resolved.value as Json }
					: { state: "unresolved", reason: resolved.reason },
		};
		if (disputed && b) option.disputed = { catalog: a, api: b };
		if (custom) option.custom = { ...custom };
		if (optional.length) option.optional = optional.sort();
		if (preselect !== undefined) option.preselect = preselect;
		if (omitted) option.omitted = omitted;
		if (contested.length)
			option.disputedCombinations = [
				...new Map(contested.map((entry) => [canonicalJson(entry), entry])).values(),
			];
		const other = inCatalog ? apiSchema : catalogSchema;
		if (
			(!inCatalog || !inApi) &&
			apiSchema &&
			catalogSchema &&
			other?.additionalProperties === false
		)
			option.gap = {
				state: "unknown",
				reason: `only the ${inCatalog ? "catalog" : "API schema"} lists it, and the other is closed`,
				question: 7,
			};
		else if (found.length)
			option.gap = { state: "pending", reason: `uses ${constructNames(found).join(", ")}` };
		else if (kind === "free-text" && domain.maxLength === undefined)
			option.gap = silentPages.has(`${model} ${field}`)
				? { state: "unknown", reason: "prompt limit not documented", question: 10 }
				: { state: "pending", reason: "no documented limit: read the model page" };
		else if (field === "output_format" && row.media === "image") {
			// An image row's formats are offered only from a typed enum that Gallery can save (G3).
			// A video row's output_format picks a container, which the image check does not read.
			const values = domain.values;
			const typed =
				kind === "enum" &&
				!!values?.every((value) => typeof value === "string") &&
				(resolved.state !== "resolved" || typeof resolved.value === "string");
			const reason = !typed
				? "output format is not a typed enum"
				: offeredFormats({ values: values as string[] }).state === "unsavable"
					? "Gallery saves none of its output formats"
					: null;
			if (reason) option.gap = { state: "pending", reason };
		} else if (kind === "prose") {
			const route = Object.hasOwn(proseDomains, `${model} ${field}`)
				? proseDomains[`${model} ${field}`]
				: undefined;
			option.gap = route?.startsWith("question")
				? { state: "unknown", reason: "domain only in prose", question: Number(route.slice(9)) }
				: route
					? { state: "pending", reason: `domain only in prose: ${route}` }
					: { state: "unknown", reason: "domain not documented", question: 11 };
		}
		// A listed tier no Gallery profile can save, whether its size is unstated or over the limit, is
		// held, never offered (G13d).
		const tier = heldTiers.find((entry) => entry.model === model && entry.field === field);
		if (tier) {
			if (
				tier.schemaSha256 !== catalogSha ||
				!tier.values.every((value) => domain.values?.includes(value))
			)
				throw new Error(`The ${model} ${field} held tier is stale: review it against the schema.`);
			option.held = {
				values: [...tier.values],
				slice: "G13d",
				reason: tier.reason,
				envelope: true,
			};
		}
		options.push(option);
	}

	// An operation with no valid minimal request stays pending: its own required inputs, with no
	// defaults added. Text-to-video adds the prompt, an edit its references; an operation no landed
	// slice maps tries the required inputs alone or with one media input.
	if (!pending.length && catalogSchema && catalogSha) {
		const properties = { ...apiProps, ...catalogProps };
		const schemas = {
			catalog: { schema: catalogSchema, sha256: catalogSha },
			rest: apiSchema && api ? { schema: apiSchema, sha256: api.input } : null,
		};
		for (const operation of row.operations) {
			const reasons = perOperation.get(operation) as string[];
			if (reasons.length) continue;
			// A construct-less rule's smallest value stands for a field whose schema states none, and
			// a rule's exact item count for an array's length (G8).
			const floors = Object.fromEntries(
				rules
					.filter((rule) => rule.field !== null && bindsTarget(rule, { model, operation }))
					.flatMap((rule) => {
						const least =
							rule.items !== undefined
								? Array.from({ length: rule.items }, (_, i) => `https://media.example/${i}.png`)
								: (rule.minimum ?? rule.values?.[0]);
						return least === undefined ? [] : [[rule.field as string, least]];
					}),
			);
			const attempts = minimalAttempts(operation, required, inputs, properties).map((fields) => {
				const body = minimalBody([...new Set(fields)], properties);
				for (const field of Object.keys(body))
					if (Object.hasOwn(floors, field)) body[field] = floors[field];
				return validateBody(schemas, body, allRules, { model, operation, dispositions });
			});
			if (attempts.every((errors) => errors.length))
				reasons.push(`no valid minimal request: ${attempts[0][0]}`);
		}
	}
	const everywhere = [...perOperation.values()].reduce<string[] | null>(
		(common, reasons) => (common ? common.filter((reason) => reasons.includes(reason)) : reasons),
		null,
	);
	pending.push(...(everywhere ?? []));
	const operationPending: Record<string, string[]> = {};
	for (const [operation, reasons] of perOperation) {
		const own = reasons.filter((reason) => !pending.includes(reason));
		if (own.length) operationPending[operation] = own;
	}

	// One output per request (spec), per operation: `n: 1` where a documented count field accepts
	// 1, or a note that the mode returns one output. Each evaluated operation without either takes
	// its own reason, so an edit without evidence never holds back the row's text-to-image.
	const counts: Record<string, 1 | null> = {};
	const outputPending: Record<string, string> = {};
	const expected: Record<string, StatedType> = {};
	const examples: Record<string, string> = {};
	if (row.media === "image" || row.media === "video") {
		const field = options.find((option) => option.kind === "count");
		const accepts =
			field &&
			(field.domain.values
				? field.domain.values.includes(1)
				: (field.domain.minimum ?? 1) <= 1 && (field.domain.maximum ?? 1) >= 1);
		for (const operation of row.operations) {
			if (!evaluatesOutput(operation, d4.d4) || releasedPairs.has(`${model} ${operation}`))
				continue;
			const key = `${model} ${operation}`;
			const note = accepts ? undefined : noted(model, operation, sources, evidence);
			if (note?.expected) expected[operation] = note.expected;
			const container = note && exampleContainer(note);
			if (container) examples[operation] = container;
			// A held page's example names no file: record it on each reviewed operation, with no count.
			const held = Object.values(sources.pages ?? {}).find(
				(page) => typeof page.examples?.[model]?.[operation] === "string",
			)?.examples?.[model]?.[operation];
			if (held && !container) examples[operation] = held;
			if (accepts) counts[operation] = 1;
			else if (note) counts[operation] = null;
			else
				outputPending[operation] = Object.hasOwn(outputQuestions, key)
					? `no evidence of one output: question ${outputQuestions[key]}`
					: Object.values(sources.pages ?? {}).some(
								(page) => page.outputs[model]?.[operation] === "silent",
							)
						? "no evidence of one output (page reviewed, silent)"
						: pageCondition(model, operation, sources)
							? `no evidence of one output: ${pageCondition(model, operation, sources)}`
							: "no evidence of one output";
		}
	}

	const combinations = [
		...new Map(
			[
				...combinationsOf(catalogSchema),
				...combinationsOf(apiSchema),
				...rules.flatMap((rule) =>
					(rule.combinations ?? []).map(({ when, refuses }) => ({ when, refuses }) as Combination),
				),
			].map((rule) => [canonicalJson(rule), rule]),
		).values(),
	];
	const sides = bindings.map(({ schema, sha256: digest, source }) => ({
		schema,
		digest: digest as string,
		source,
	}));
	const referenceMode = row.operations.find((operation) => referenceOperations.includes(operation));
	const videoWire = referenceMode && videoReferenceWire(model, referenceMode);
	const references =
		row.media === "image" &&
		(row.operations.includes("reference-image-edit") ||
			row.operations.includes("image-background-removal")) &&
		inputs.includes("image_urls")
			? referencesOf(model, row.operations, sides, sources.referenceNotes ?? [], pages)
			: // A video reference mode's references, where a reviewed note types them (G8b).
				row.media === "video" && videoWire && inputs.includes(videoWire)
				? referencesOf(model, row.operations, sides, sources.referenceNotes ?? [], pages, videoWire)
				: undefined;
	const catalogMax = references && ownDeclaration(catalogSchema, references.wire)?.maxItems;
	const restMax = references && ownDeclaration(apiSchema, references.wire)?.maxItems;
	const guides =
		row.media === "image" &&
		row.operations.includes("reference-image-edit") &&
		inputs.includes("reference_image_urls")
			? guidesOf(
					model,
					row.operations,
					bindings.map(({ schema, sha256: digest, source }) => ({
						schema,
						digest: digest as string,
						source,
					})),
					sources.roleNotes ?? [],
					sources.pages ?? {},
				)
			: undefined;
	const frames =
		row.media === "video" && catalogSchema && catalogSha
			? framesOf(model, row.operations, catalogSchema, catalogSha, sources)
			: undefined;
	if (references && guides && references.max + guides.max > maxReferenceSlots)
		throw new Error(
			`${model} takes up to ${references.max + guides.max} reference positions, above the ${maxReferenceSlots} Siluet stores.`,
		);
	return {
		model,
		media: row.media,
		route: row.route as string,
		operations: row.operations,
		category: entry?.category ?? null,
		catalog: catalogSha,
		rest: api?.input ?? null,
		spec: api?.spec ?? null,
		basis,
		d4,
		pending,
		...(Object.keys(operationPending).length && { operationPending }),
		...(Object.keys(counts).length && { counts }),
		...(Object.keys(outputPending).length && { outputPending }),
		...(Object.keys(expected).length && { expected }),
		...(Object.keys(examples).length && { examples }),
		inputs,
		options,
		...(combinations.length && { combinations }),
		...(references && { references }),
		...(row.media === "video" &&
			typeof catalogMax === "number" &&
			typeof restMax === "number" &&
			catalogMax !== restMax && { disputedReferenceMax: { catalog: catalogMax, rest: restMax } }),
		...(guides && { guides }),
		...(frames && { frames }),
	};
}

/** G8b gives image_urls a reference role on exactly one model and operation. */
const videoReferenceWire = (model: string, operation: string) =>
	model === "flux-3.1/reference-to-video" && operation === "reference-to-video"
		? "image_urls"
		: "reference_image_urls";

/**
 * Whether an example request sends non-empty media on a wire and an explicit `W:H` `aspect_ratio`,
 * in JSON or YAML, and names only the record's own model, each on the excerpt's one line for it
 * (G8b, rule (b)).
 */
function exampleSends(excerpt: string, wire: "image_urls" | "reference_image_urls", model: string) {
	const text = excerpt.replace(/\r\n/g, "\n");
	const lines = text.split("\n");
	// The wire, `aspect_ratio` and `model` each appear on exactly one line of the excerpt, so
	// another block or prose cannot lend the example its media, its ratio or its model.
	const once = (key: RegExp) => lines.filter((line) => key.test(line)).length === 1;
	// The Flux manual folds the URL onto the next line. A bare YAML >- is an empty value.
	const media =
		once(new RegExp(`(^|[^\\w])${wire}\\b`)) &&
		(new RegExp(`(^|\\n)\\s*"${wire}": \\[\\s*"`).test(text) ||
			new RegExp(`(^|\\n)\\s*${wire}:\\n\\s+- (?:>-\\n[ \\t]+https?://\\S+|[^>|\\s])`).test(text));
	// An explicit `W:H` ratio only: `auto` or `adaptive` leaves the output shape to the provider.
	// In YAML only a `#` after whitespace starts a comment; `9:16#x` is one plain string.
	const ratioLines = lines.filter((line) => line.includes("aspect_ratio"));
	const ratio =
		ratioLines.length === 1 &&
		(/^\s*"aspect_ratio": "[1-9]\d*:[1-9]\d*",?[ \t]*$/.test(ratioLines[0]) ||
			/^\s*aspect_ratio: (['"]?)[1-9]\d*:[1-9]\d*\1(?:[ \t]+#.*|[ \t]*)$/.test(ratioLines[0]));
	const named = [...text.matchAll(/(?:"model": "|(?:^|\n)\s*model: )([^"\n]+)/g)].map((match) =>
		match[1].trim(),
	);
	return media && ratio && named.length === 1 && named[0] === model;
}

/** Whether a value stands whole in a vendor's words: `9:1` not in `9:16`, `80p` not in `480P`. */
const statedWhole = (value: string, words: string) =>
	new RegExp(`(?<![\\w:])${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w:])`, "i").test(
		words,
	);

/** A reference mode's prose must name reference mode (G8b, rule (a)). */
const namesReferenceMode = (quote: string) => /reference/i.test(quote);

/**
 * Whether a frame record still stands where it was read (G8): a page's words in its review at the
 * pinned digest (`following`, or `ratios` per operation for an explicit-ratio record), or a field's
 * description in the row's catalog or REST schema at that schema's digest. An explicit-ratio
 * `example` must send non-empty media (`image_urls` for frames, the reviewed wire for a
 * reference mode) with an explicit `W:H` `aspect_ratio` (never `auto` or `adaptive`) on the
 * excerpt's only `aspect_ratio` line, in JSON or YAML, and name its own model; a reference mode's
 * `prose` must name reference mode (G8b). A stale record would widen a row beyond its evidence.
 */
export function frameRecordBinds(
	record: InputFollowing | ExplicitRatio,
	explicit: boolean,
	rows: readonly DerivedRow[],
	pages: NonNullable<RowSources["pages"]>,
) {
	const { source } = record;
	const row = rows.find(({ model }) => model === record.model);
	if (!row || !record.operations.every((operation) => row.operations.includes(operation)))
		return false;
	const rule = "rule" in record ? record.rule : undefined;
	const reference = record.operations.some((operation) => referenceOperations.includes(operation));
	if (reference && rule === "prose" && !namesReferenceMode(source.quote ?? "")) return false;
	// A vendor's pages tie the ratio by prose alone: the quote must stand in one of them, and so
	// must each tier and ratio the record covers.
	if (source.kind === "vendor") {
		const words = source.sources.map((page) => page.quote).join("\n");
		const stated = (value: string) => statedWhole(value, words);
		return (
			explicit &&
			rule === "prose" &&
			source.sources.some((page) => page.quote.split("\n").includes(source.quote)) &&
			source.tiers.length > 0 &&
			source.ratios.length > 0 &&
			[...source.tiers, ...source.ratios].every(stated)
		);
	}
	if (source.kind === "page") {
		const page = pages[source.url];
		if (page?.sha256 !== source.sha256) return false;
		if (!explicit) return !!page.following?.[record.model]?.includes(source.quote);
		return record.operations.every((operation) => {
			const text = page.ratios?.[record.model]?.[operation];
			if (typeof text !== "string" || !text.includes(source.quote)) return false;
			if (rule === "prose") return true;
			const wire = referenceOperations.includes(operation)
				? videoReferenceWire(record.model, operation)
				: "image_urls";
			return exampleSends(text, wire, record.model);
		});
	}
	const digest = source.source === "catalog" ? row.catalog : row.rest;
	if (digest !== source.sha256) return false;
	const schema = (
		source.source === "catalog"
			? catalog.entries.find((entry) => entry.model_id === row.model)?.input_schema
			: (openapi.schemas as Record<string, Schema>)[source.sha256]
	) as Schema | undefined;
	const description = ownDeclaration(schema ?? null, source.field)?.description;
	const auto = "auto" in record ? record.auto : undefined;
	// A vendor's words on `auto` stand in its watched pages, not in the row's schema.
	const vendor = "autoSources" in record ? record.autoSources : undefined;
	if (auto && vendor) {
		if (!vendor.some((page) => page.quote.split("\n").some((line) => line.includes(auto))))
			return false;
		const words = vendor
			.map((page) => page.quote)
			.join("\n")
			.toLowerCase();
		const value = "autoValue" in record ? record.autoValue : undefined;
		const tiers = "autoTiers" in record ? record.autoTiers : undefined;
		if (!value || !tiers?.length || ![value, ...tiers].every((item) => statedWhole(item, words)))
			return false;
	} else if (auto && !(typeof description === "string" && description.includes(auto))) return false;
	// Only a ratio record, whose `aspect_ratio` may have no description, binds without a quote.
	if (!source.quote) return source.kind === "ratio";
	return typeof description === "string" && description.includes(source.quote);
}

/** A frame role note binds when its model and catalog digest are this row's. */
const frameBinds = (note: FrameRoleNote, row: { model: string; catalog: string | null }) =>
	note.model === row.model && note.schemaSha256 === row.catalog;

/**
 * Each frame operation's slots, where bound role notes quote every role it sends. Each slot's quote
 * must stand in the catalog's description of its wire, or in its page's review under `roles` at
 * the page's pinned digest; otherwise derivation fails until the note is reviewed again.
 */
function framesOf(
	model: string,
	operations: readonly string[],
	schema: Schema,
	digest: string,
	{ frameRoleNotes: notes = [], pages = {} }: RowSources,
) {
	const bound = notes.filter((note) => frameBinds(note, { model, catalog: digest }));
	for (const note of bound)
		for (const slot of note.slots) {
			const name = `The ${model} ${note.operation} ${slot.wire} role note`;
			if (note.page) {
				const page = pages[note.page.url];
				const text = page?.roles?.[model]?.[slot.wire];
				if (
					page?.sha256 !== note.page.sha256 ||
					typeof text !== "string" ||
					!slot.quote ||
					!text.includes(slot.quote)
				)
					throw new Error(`${name} quotes page text its pinned review lacks.`);
			} else quoted(slot.quote, ownDeclaration(schema, slot.wire), name);
		}
	const frames: Record<string, readonly FrameSlot[]> = {};
	for (const operation of operations.filter(isFrameOperation)) {
		const slots = slotsFor(
			bound.filter((note) => note.operation === operation),
			operation,
		);
		if (slots) frames[operation] = slots;
	}
	return Object.keys(frames).length ? frames : undefined;
}

/**
 * A role note binds when its source, digest, model, operation and wire are this row's, and any
 * page it quotes stands in page-reviews.json at its digest with the same sentence under `roles`.
 */
const roleBinds = (
	note: RoleNote,
	row: {
		model: string;
		operations: readonly string[];
		catalog: string | null;
		rest: string | null;
	},
	pages: NonNullable<RowSources["pages"]>,
) =>
	note.model === row.model &&
	row.operations.includes(note.operation) &&
	note.wire === "reference_image_urls" &&
	note.schemaSha256 === (note.source === "catalog" ? row.catalog : row.rest) &&
	(!note.page ||
		(pages[note.page.url]?.sha256 === note.page.sha256 &&
			pages[note.page.url]?.roles?.[note.model]?.[note.wire] === note.page.quote));

/**
 * One edit row's second-role input: 0 to its documented maximum, only where a bound role note
 * quotes each pinned source's description of the wire. A row without them keeps the input unsent.
 */
function guidesOf(
	model: string,
	operations: readonly string[],
	sides: readonly { schema: Schema; digest: string; source: "catalog" | "rest" }[],
	notes: readonly RoleNote[],
	pages: NonNullable<RowSources["pages"]>,
): Guides | undefined {
	const digest = (source: "catalog" | "rest") =>
		sides.find((side) => side.source === source)?.digest ?? null;
	const row = { model, operations, catalog: digest("catalog"), rest: digest("rest") };
	const declared = sides.filter(({ schema }) => ownDeclaration(schema, "reference_image_urls"));
	const bound = declared.map(({ source }) =>
		notes.find((note) => note.source === source && roleBinds(note, row, pages)),
	);
	if (!declared.length || !bound.every((note) => !!note)) return undefined;
	for (const [index, { schema }] of declared.entries())
		quoted(
			(bound[index] as RoleNote).quote,
			ownDeclaration(schema, "reference_image_urls"),
			`The ${model} role note`,
		);
	const numbers = (key: "minItems" | "maxItems") =>
		declared
			.map(({ schema }) => ownDeclaration(schema, "reference_image_urls")?.[key])
			.filter((value): value is number => typeof value === "number");
	const max = numbers("maxItems");
	if (!max.length) return undefined;
	const role = bound.find((note) => note?.page)?.page?.quote;
	return {
		wire: "reference_image_urls",
		min: Math.max(0, ...numbers("minItems")),
		max: Math.min(...max),
		order: { caveat: true },
		...(role && { role }),
	};
}

/**
 * A reference note binds when its source, digest, model and operation are this row's: an edit's
 * `image_urls`, or a video reference mode's reviewed input (G8b).
 */
const binds = (
	note: ReferenceNote,
	row: {
		model: string;
		operations: readonly string[];
		catalog: string | null;
		rest: string | null;
	},
) =>
	note.model === row.model &&
	row.operations.includes(note.operation) &&
	(note.operation === "reference-image-edit"
		? (note.wire ?? "image_urls") === "image_urls"
		: referenceOperations.includes(note.operation) &&
			note.wire === videoReferenceWire(row.model, note.operation)) &&
	note.schemaSha256 === (note.source === "catalog" ? row.catalog : row.rest);

/** Whether a video note's page quote stands in its page's `references` review at its digest. */
const pageBinds = (note: ReferenceNote, pages: NonNullable<RowSources["pages"]>) => {
	if (!note.page) return true;
	const page = pages[note.page.url];
	const text = page?.references?.[note.model]?.[note.wire ?? "image_urls"];
	return (
		page?.sha256 === note.page.sha256 &&
		typeof text === "string" &&
		!!note.page.quote &&
		text.includes(note.page.quote)
	);
};

/**
 * One row's references: the documented maximum from `maxItems` or a bound note, the offered range
 * within Siluet's cap, and order only where each source carries a bound order quote. A video
 * reference mode (G8b) reads its own wire and needs a bound note, without which it has
 * none; it offers at most 10, so a documented maximum above Siluet's 16 stored image positions
 * still derives, and its order is promised where any bound note promises it.
 */
function referencesOf(
	model: string,
	operations: readonly string[],
	sides: readonly { schema: Schema; digest: string; source: "catalog" | "rest" }[],
	notes: readonly ReferenceNote[],
	pages: NonNullable<RowSources["pages"]>,
	videoWire?: References["wire"],
): References | undefined {
	const wire = videoWire ?? "image_urls";
	const digest = (source: "catalog" | "rest") =>
		sides.find((side) => side.source === source)?.digest ?? null;
	const row = {
		model,
		operations,
		catalog: digest("catalog"),
		rest: digest("rest"),
	};
	const bound = notes.filter((note) => binds(note, row) && (note.wire ?? "image_urls") === wire);
	if (videoWire && !bound.length) return undefined;
	for (const note of bound) {
		const name = `The ${model} reference note`;
		const schema = sides.find((side) => side.source === note.source)?.schema ?? null;
		const declaration = ownDeclaration(schema, note.quoteAt ?? wire);
		// Only a note whose schema describes the wire not at all binds by its page alone.
		if (note.quote || !note.page || typeof declaration?.description === "string")
			quoted(note.quote, declaration, name);
		if (!pageBinds(note, pages))
			throw new Error(`${name} quotes page text its pinned review lacks.`);
		if (note.hint) {
			const token = hintToken(note.hint, 1);
			if (![note.quote, note.page?.quote].some((quote) => quote?.includes(token)))
				throw new Error(`${name}'s hint ${token} stands in no bound quote.`);
		}
	}
	const declarations = sides
		.map(({ schema }) => ownDeclaration(schema, wire))
		.filter((declaration): declaration is Schema => !!declaration);
	const numbers = (key: "minItems" | "maxItems") =>
		declarations
			.map((declaration) => declaration[key])
			.filter((value): value is number => typeof value === "number");
	const documented = [
		...numbers("maxItems"),
		...bound.flatMap((note) => (note.documentedMax === undefined ? [] : [note.documentedMax])),
	];
	const documentedMax = documented.length ? Math.min(...documented) : null;
	const min = Math.max(1, ...numbers("minItems"));
	if (videoWire) {
		// A video row offers at most Siluet's 10 (G8b); coverage counts the rest as its tail.
		const promise = bound.find((note) => note.order);
		const hint = bound.find((note) => note.hint)?.hint;
		return {
			wire,
			min,
			max: Math.min(documentedMax ?? referenceCap, referenceCap),
			documentedMax,
			order: promise
				? { promised: true, quote: promise.page?.quote ?? promise.quote }
				: { caveat: true },
			...(hint && { hint }),
		};
	}
	if (documentedMax !== null && documentedMax > maxReferenceSlots)
		throw new Error(
			`${model} documents up to ${documentedMax} references, above the ${maxReferenceSlots} Siluet stores.`,
		);
	const ordered = sides.map(({ source }) =>
		bound.find((note) => note.order && note.source === source),
	);
	const promised = ordered.length > 0 && ordered.every((note) => !!note);
	return {
		wire,
		min,
		// A documented maximum is offered whole (G6b); an undocumented one keeps Siluet's cap.
		max: documentedMax ?? referenceCap,
		documentedMax,
		order: promised
			? { promised: true, quote: (ordered[0] as ReferenceNote).quote }
			: { caveat: true },
	};
}

const qualifier = /\bonly\b|also supports|supports up to/i;
/**
 * Slices that have landed. A disposition still waiting for one is unresolved: the slice owned the
 * operation it qualifies and had to resolve it there.
 */
const landedSlices = new Set(["G4", "G5", "G6", "G6b", "G7", "G8", "G8b"]);

/** Each description at any depth of a schema, with its path. */
function descriptions(schema: unknown, path: string[] = []): [string, string][] {
	if (!schema || typeof schema !== "object") return [];
	const own: [string, string][] =
		!Array.isArray(schema) && typeof (schema as Schema).description === "string"
			? [[path.join("/"), (schema as Schema).description as string]]
			: [];
	return [
		...own,
		...Object.entries(schema).flatMap(([key, value]) =>
			key === "description" ? [] : descriptions(value, [...path, key]),
		),
	];
}

/**
 * Model-scoped qualifiers ("only", "also supports") in schemas that several models share, each
 * without a reviewed disposition, or whose narrowing disposition lacks a named model's exclusion.
 */
export function qualifierProblems({
	entries = catalog.entries as unknown as CatalogEntry[],
	openapi: projected = pinned,
	dispositions = qualifierDispositions,
	exclusions = reviewedFieldExclusions,
	overrides = reviewedOverrides,
	notes = reviewedReferenceNotes,
	operations = ledgerOperations(),
	rules = reviewedRules,
	roleNotes = frameRoleNotes,
}: {
	entries?: readonly CatalogEntry[];
	openapi?: Pick<RowSources, "models" | "schemas">;
	dispositions?: readonly QualifierDisposition[];
	exclusions?: readonly ReviewedFieldExclusion[];
	overrides?: readonly ReviewedOverride[];
	notes?: readonly ReferenceNote[];
	/** Each documented ID's operations, as the ledger lists them. */
	operations?: Readonly<Record<string, readonly string[]>>;
	rules?: readonly ReviewedRule[];
	roleNotes?: readonly FrameRoleNote[];
} = {}) {
	const catalogSha = new Map(
		entries.map((entry) => [entry.model_id, sha256(canonicalJson(entry.input_schema))]),
	);
	const groups = new Map<string, { sources: Set<string>; models: Set<string>; schema: Schema }>();
	const add = (source: string, digest: string, model: string, schema: Schema) => {
		const group = groups.get(digest) ?? { sources: new Set(), models: new Set(), schema };
		group.sources.add(source);
		group.models.add(model);
		groups.set(digest, group);
	};
	for (const entry of entries)
		add("catalog", catalogSha.get(entry.model_id) as string, entry.model_id, entry.input_schema);
	for (const [model, { input }] of Object.entries(projected.models))
		if (Object.hasOwn(projected.schemas, input))
			add("rest", input, model, projected.schemas[input]);
	const problems: string[] = [];
	for (const [digest, { sources, models, schema }] of groups) {
		if (models.size < 2) continue;
		const label = `${[...sources].sort().join("+")} ${digest.slice(0, 12)}`;
		for (const [path, description] of descriptions(schema)) {
			if (!qualifier.test(description)) continue;
			const found = dispositions.filter(
				(candidate) =>
					candidate.schemaSha256 === digest &&
					candidate.path === path &&
					!!candidate.quote &&
					description.includes(candidate.quote),
			);
			if (!found.length) {
				problems.push(
					`${label} ${path} (${[...models].sort().join(", ")}): ${JSON.stringify(description)}`,
				);
				continue;
			}
			// Operation-scoped dispositions must together cover every operation of each sharing model.
			if (found.some((entry) => entry.operations)) {
				const covered = new Set(found.flatMap((entry) => entry.operations ?? []));
				for (const model of [...models].sort())
					for (const operation of operations[model] ?? [])
						if (!covered.has(operation))
							problems.push(`${label} ${path}: ${model} ${operation} has no disposition`);
			}
			for (const disposition of found)
				problems.push(
					...dispositionProblems(disposition, {
						label,
						path,
						digest,
						sources,
						models,
						description,
						catalogSha,
						projected,
						exclusions,
						overrides,
						notes,
						operations,
						rules,
						roleNotes,
					}),
				);
		}
	}
	return problems.sort(byCodeUnit);
}

/** What one disposition of a qualifier is checked against. */
type DispositionContext = {
	label: string;
	path: string;
	digest: string;
	sources: Set<string>;
	models: Set<string>;
	description: string;
	catalogSha: Map<string, string>;
	projected: Pick<RowSources, "models" | "schemas">;
	exclusions: readonly { model: string; operation: string; schemaSha256: string; quote: string }[];
	overrides: readonly { model: string; operation: string; schemaSha256: string; quote: string }[];
	notes: readonly ReferenceNote[];
	operations: Readonly<Record<string, readonly string[]>>;
	rules: readonly ReviewedRule[];
	roleNotes: readonly FrameRoleNote[];
};

/** Why one disposition does not resolve its qualifier, if it does not. */
function dispositionProblems(
	disposition: QualifierDisposition,
	{
		label,
		path,
		digest,
		sources,
		models,
		description,
		catalogSha,
		projected,
		exclusions,
		overrides,
		notes,
		operations,
		rules,
		roleNotes,
	}: DispositionContext,
): string[] {
	const problems: string[] = [];
	if (disposition.applies.to === "ruled") {
		const { rules: ids, models: ruledModels, reason } = disposition.applies;
		if (!reason) problems.push(`${label} ${path}: its ruled disposition gives no reason`);
		const scope = disposition.operations;
		for (const source of [...sources].sort()) {
			const id = ids[source as "catalog" | "rest"];
			const rule = rules.find((candidate) => candidate.id === id);
			const bound = rule?.models ?? (rule ? [rule.model] : []);
			if (
				!rule ||
				rule.source !== source ||
				rule.schemaSha256 !== digest ||
				(scope && rule.operations && !scope.every((op) => rule.operations?.includes(op))) ||
				bound.length !== ruledModels.length ||
				!ruledModels.every((model) => bound.includes(model))
			)
				problems.push(
					`${label} ${path}: no ${source} rule states the clause for ${ruledModels.join(", ")}`,
				);
			else if (rule.items !== undefined && rule.field)
				problems.push(
					...itemProblems(rule, rule.items, rule.field, scope, {
						label,
						path,
						catalogSha,
						roleNotes,
					}),
				);
		}
		return problems;
	}
	if (disposition.applies.to === "slice" && landedSlices.has(disposition.applies.slice))
		problems.push(
			`${label} ${path} waits for ${disposition.applies.slice}, which has landed: resolve it`,
		);
	if (disposition.applies.to === "documented-max") {
		for (const model of disposition.applies.models) {
			const row = {
				model,
				operations: operations[model] ?? [],
				catalog: catalogSha.get(model) ?? null,
				rest: projected.models[model]?.input ?? null,
			};
			const bound = notes.some(
				(note) =>
					models.has(model) &&
					note.documentedMax !== undefined &&
					binds(note, row) &&
					note.schemaSha256 === digest &&
					description.includes(note.quote) &&
					note.quote.includes(disposition.quote),
			);
			if (!bound)
				problems.push(
					`${label} ${path}: ${model} has no reference note quoting ${JSON.stringify(disposition.quote)}`,
				);
		}
		return problems;
	}
	if (disposition.applies.to !== "narrowed") return problems;
	const scope = disposition.operations;
	for (const model of disposition.applies.models) {
		// A scoped narrowing needs the model's exclusion or override on each operation it scopes.
		const targets = scope
			? scope.filter((operation) => operations[model]?.includes(operation))
			: [undefined];
		for (const operation of targets) {
			const bound = [...exclusions, ...overrides].some(
				(exclusion) =>
					exclusion.model === model &&
					(operation === undefined || exclusion.operation === operation) &&
					models.has(model) &&
					exclusion.schemaSha256 === catalogSha.get(model) &&
					description.includes(exclusion.quote),
			);
			if (!bound)
				problems.push(
					`${label} ${path}: ${model}${operation ? ` ${operation}` : ""} has no exclusion quoting ${JSON.stringify(disposition.quote)}`,
				);
		}
	}
	return problems;
}

/**
 * Whether a rule's exact item count on a frame wire equals the slots each bound model's role note
 * types on that wire, for each frame operation the rule binds, or else its disposition scopes
 * (G8). A count that binds no frame operation is a problem.
 */
function itemProblems(
	rule: ReviewedRule,
	items: number,
	wire: string,
	scope: readonly string[] | undefined,
	{
		label,
		path,
		catalogSha,
		roleNotes,
	}: Pick<DispositionContext, "label" | "path" | "catalogSha" | "roleNotes">,
) {
	const frames = (rule.operations ?? scope ?? []).filter(isFrameOperation);
	if (!frames.length)
		return [`${label} ${path}: ${rule.id} states an item count but binds no frame operation`];
	const problems: string[] = [];
	for (const model of rule.models ?? [rule.model])
		for (const operation of frames) {
			const typed = roleNotes
				.filter(
					(note) =>
						note.model === model &&
						note.operation === operation &&
						note.schemaSha256 === catalogSha.get(model),
				)
				.flatMap((note) => note.slots)
				.filter((slot) => slot.wire === wire).length;
			if (typed !== items)
				problems.push(
					`${label} ${path}: ${model} ${operation} has ${typed} ${wire} slot${typed === 1 ? "" : "s"} in its role note, not ${items}`,
				);
		}
	return problems;
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Each documented Poyo.ai ID's operations, from the ledger. */
function ledgerOperations(): Record<string, readonly string[]> {
	return Object.fromEntries(
		ledger.providers.poyo.rows
			.filter((row) => row.contract === "documented")
			.flatMap((row) => row.ids.map((model) => [model, row.operations])),
	);
}

/**
 * Refuses a pinned model ID holding `:`, which separates a model from its operation in a scoped
 * rate key (`<model>:<operation>`), so a scoped key can never equal a bare one.
 */
export function refuseScopedIds(ids: readonly string[]) {
	const scoped = ids.find((id) => id.includes(":"));
	if (scoped) throw new Error(`${scoped} holds ":", which scoped rate keys reserve.`);
}

/** Every documented Poyo.ai ledger ID, as one derived row per exact ID. */
export function deriveRows(
	ledgerRows: typeof ledger.providers.poyo.rows = ledger.providers.poyo.rows,
) {
	refuseScopedIds(catalog.entries.map((entry) => entry.model_id));
	const entries = new Map(
		catalog.entries.map((entry) => [entry.model_id, entry as unknown as CatalogEntry]),
	);
	const rows = ledgerRows
		.filter((row) => row.contract === "documented")
		.flatMap((row) => row.ids.map((model) => deriveRow(row, model, entries.get(model))));
	rows.sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0));
	const repeated = rows.find((row, index) => index > 0 && rows[index - 1].model === row.model);
	if (repeated) throw new Error(`${repeated.model} is documented in more than one ledger row.`);
	crossCheck(rows);
	if (ledgerRows === ledger.providers.poyo.rows) {
		const stale = [...staleBindings(rows), ...firstFrameEvidenceProblems(rows)];
		if (stale.length)
			throw new Error(
				`Reviewed overrides, exclusions, notes, rules or dispositions bind to no row or page (re-review them): ${stale.join(", ")}`,
			);
	}
	const problems = qualifierProblems();
	if (problems.length)
		throw new Error(`Unreviewed qualifiers in shared schemas:\n${problems.join("\n")}`);
	return rows;
}

/**
 * Reviewed overrides, field exclusions, reference notes, rules and construct dispositions that
 * bind no derived row. After a re-pin changes a schema or a page, such an entry would silently stop
 * narrowing, typing, checking or clearing, so derivation fails until it is re-reviewed. Overrides
 * and exclusions bind their model's catalog hash, and a page-sourced override its page's reviewed
 * digest too; a reference note its source's digest, model and operation; a rule its source's
 * digest; a disposition its source's digest on every model it names.
 */
export function staleBindings(
	rows: readonly DerivedRow[],
	bound: readonly {
		model: string;
		field: string;
		schemaSha256: string;
		page?: { url: string; sha256: string };
	}[] = [...reviewedOverrides, ...reviewedFieldExclusions, ...documentedTiers, ...heldTiers],
	notes: readonly ReferenceNote[] = reviewedReferenceNotes,
	rules: readonly ReviewedRule[] = reviewedRules,
	dispositions: readonly ConstructDisposition[] = videoDispositions,
	pages: NonNullable<RowSources["pages"]> = pinned.pages ?? {},
	roleNotes: readonly RoleNote[] = reviewedRoleNotes,
	frameNotes: readonly FrameRoleNote[] = frameRoleNotes,
	following: readonly InputFollowing[] = inputFollowing,
	explicit: readonly ExplicitRatio[] = explicitRatios,
) {
	const digestOf = (row: DerivedRow, source: "catalog" | "rest") =>
		source === "catalog" ? row.catalog : row.rest;
	return [
		...bound
			.filter(
				(entry) =>
					!rows.some((row) => row.model === entry.model && row.catalog === entry.schemaSha256),
			)
			.map((entry) => `${entry.model} ${entry.field}`),
		...bound
			.filter((entry) => entry.page && pages[entry.page.url]?.sha256 !== entry.page.sha256)
			.map((entry) => `${entry.model} ${entry.field} (page ${entry.page?.url})`),
		...dispositions
			.filter(
				(entry) =>
					!entry.models.every((model) =>
						rows.some(
							(row) => row.model === model && digestOf(row, entry.source) === entry.schemaSha256,
						),
					),
			)
			.map((entry) => `${entry.id} (disposition)`),
		...notes
			.filter((note) => !rows.some((row) => binds(note, row)))
			.map((note) => `${note.model} ${note.wire ?? "image_urls"} (${note.source} note)`),
		...notes
			.filter((note) => note.page && !pageBinds(note, pages))
			.map((note) => `${note.model} ${note.wire ?? "image_urls"} (page ${note.page?.url})`),
		...roleNotes
			.filter((note) => !rows.some((row) => roleBinds(note, row, pages)))
			.map((note) => `${note.model} ${note.wire} (${note.source} role note)`),
		...frameNotes
			.filter(
				(note) =>
					!rows.some((row) => frameBinds(note, row) && row.operations.includes(note.operation)) ||
					(!!note.page && pages[note.page.url]?.sha256 !== note.page.sha256),
			)
			.map((note) => `${note.model} ${note.operation} (frame role note)`),
		...following
			.filter((record) => !frameRecordBinds(record, false, rows, pages))
			.map((record) => `${record.model} ${record.operations.join(", ")} (frame record)`),
		...explicit
			.filter((record) => !frameRecordBinds(record, true, rows, pages))
			.map((record) => `${record.model} ${record.operations.join(", ")} (ratio note)`),
		...rules
			.filter(
				(rule) =>
					!rows.some(
						(row) => (rule.source === "catalog" ? row.catalog : row.rest) === rule.schemaSha256,
					),
			)
			.map((rule) => `${rule.model} ${rule.field ?? "input"} (${rule.source} rule)`),
	];
}

/**
 * Each verified representative's reviewed choices must lie within its derived row. A
 * representative verified on the derived path is matched by model and operation, so an edit key
 * is never vouched for by its model's text-to-image entry.
 */
export function crossCheck(
	rows: DerivedRow[],
	verified = verifiedOptions(rows),
	operations: readonly DerivedVerifiedOperation[] = derivedVerifiedOperations,
) {
	for (const { key, offered, cells } of verified) {
		if (key.provider !== "poyo") continue;
		const row = rows.find(({ model }) => model === key.model);
		if (!row) throw new Error(`${key.model} has no derived row.`);
		// A released operation is declared; a representative verified on the derived path may be any
		// queueing state, as long as its row's state is the one it was verified with.
		const derived = operations.find(
			(entry) =>
				entry.key.provider === key.provider &&
				entry.key.model === key.model &&
				entry.key.operation === key.operation,
		);
		const expected = derived?.evidence.d4 ?? "declared";
		if (row.d4.d4 !== expected || !row.operations.includes(key.operation))
			throw new Error(`${key.model} disagrees with its derived row.`);
		const excluded = excludedOn(row, key.operation);
		// Each offered value lies in the narrowed domain: a reviewed override removes it.
		const narrowed = (field: string) => {
			const option = excluded.has(field)
				? undefined
				: row.options.find((candidate) => candidate.field === field);
			if (!option) throw new Error(`${key.model} offers undocumented ${field}.`);
			return narrowedDomain(row, option, key.operation);
		};
		if (cells) {
			for (const cell of [...cells.offered, ...cells.held.map((held) => held.cell)])
				for (const field of cells.fields)
					if (!narrowed(field).values?.includes(cell[field] as Json))
						throw new Error(
							`${key.model} ${field} offers or holds ${JSON.stringify(cell[field])} outside its documented domain.`,
						);
			const both = cells.offered.find((cell) =>
				cells.held.some((held) => sameCell(cells.fields, held.cell, cell)),
			);
			if (both) throw new Error(`${key.model} both offers and holds ${JSON.stringify(both)}.`);
		}
		for (const [field, choice] of Object.entries(offered)) {
			const domain = narrowed(field);
			const outside =
				"values" in choice
					? choice.values.filter((value) => !domain.values?.includes(value as Json))
					: "maxCodePoints" in choice
						? domain.maxLength !== undefined && choice.maxCodePoints > domain.maxLength
							? [choice.maxCodePoints]
							: []
						: "maxBytes" in choice
							? []
							: [choice.minimum, choice.maximum].filter(
									(value) =>
										(domain.minimum !== undefined && value < domain.minimum) ||
										(domain.maximum !== undefined && value > domain.maximum),
								);
			if (outside.length)
				throw new Error(
					`${key.model} ${field} offers ${JSON.stringify(outside)} outside its documented domain.`,
				);
		}
	}
}

/** A re-pin must recheck the full Wan operation, including the role and cross-field prose. */
export function checkWanGuidance(rows: readonly DerivedRow[], sources: RowSources = pinned) {
	for (const [model, pin] of Object.entries(wanGuidancePins)) {
		const row = rows.find((candidate) => candidate.model === model);
		if (
			row?.spec !== pin.spec ||
			row.catalog !== "7842eed6cc1b7324c459565479bfd9860935754a610580aaf99563e1663ee23b" ||
			row.rest !== "9997b8bed51e8cc454f1cc9c6f2304bf0f18e607c386f5eba20faaf93984887c" ||
			sources.manifest?.[pin.spec] !== pin.openapi ||
			sources.pages?.[pin.page]?.sha256 !== pin.output ||
			!row.inputs.includes("reference_video_urls")
		)
			throw new Error(`Recheck ${model} video guidance evidence before deriving.`);
	}
}

/** Canonical compact JSON, with the one final newline the repository's hooks expect. */
export function renderRows() {
	const rows = deriveRows();
	checkWanGuidance(rows);
	return `${canonicalJson({
		catalog: { revision: record.catalog.revision, sha256: record.catalog.projectionSha256 },
		openapi: { date: record.openapi.date, sha256: record.openapi.projectionSha256 },
		rows,
	})}\n`;
}

export const rowsPath = new URL(
	"../../src/lib/shared/media-catalog/poyo-rows.json",
	import.meta.url,
);

if (import.meta.main) {
	const rows = renderRows();
	writeFileSync(rowsPath, rows);
	console.log(`poyo-rows.json ${sha256(rows)} (${rows.length} bytes)`);
	// The picker projection reads the coverage assignments, which import this module.
	const { pickerPath, renderPicker } = await import("./picker");
	const picker = renderPicker();
	writeFileSync(pickerPath, picker);
	console.log(`poyo-picker.json ${sha256(picker)} (${picker.length} bytes)`);
	const { formatsPath, renderFormats } = await import("./formats");
	const formats = renderFormats();
	writeFileSync(formatsPath, formats);
	console.log(`poyo-formats.json ${sha256(formats)} (${formats.length} bytes)`);
	const {
		imageContractsPath,
		queuePath,
		queueSchemasPath,
		renderImageContracts,
		renderQueue,
		renderQueueSchemas,
		renderToapisVideoComposer,
		renderVideoComposer,
		renderVideoQueue,
		toapisVideoComposerPath,
		videoComposerPath,
		videoQueuePath,
	} = await import("./queue");
	const { renderReviewManuals, reviewManualsPath } = await import("./review-manuals");
	for (const [path, text, name] of [
		[queuePath, renderQueue(), "poyo-queue.json"],
		[imageContractsPath, renderImageContracts(), "image-contracts.json"],
		[videoQueuePath, renderVideoQueue(), "video-queue.json"],
		[reviewManualsPath, renderReviewManuals(), "review-manuals.json"],
		[videoComposerPath, renderVideoComposer(), "poyo-video-queue.json"],
		[toapisVideoComposerPath, renderToapisVideoComposer(), "toapis-video-queue.json"],
		[queueSchemasPath, renderQueueSchemas(), "queue-schemas.json"],
	] as const) {
		writeFileSync(path, text);
		console.log(`${name} ${sha256(text)} (${text.length} bytes)`);
	}
}
