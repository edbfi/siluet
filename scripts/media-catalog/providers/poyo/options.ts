import { heldTiers } from "../../../../src/lib/server/providers/poyo/catalog/image/tiers";
import { kling25Text } from "../../../../src/lib/server/providers/poyo/catalog/video/kling25";
import { recraftRasterModels } from "../../../../src/lib/shared/image-studio/recraft-colors";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import { offeredFormats } from "../../../../src/lib/shared/media-catalog/formats";
import type { ValueMatch } from "../../../../src/lib/shared/media-catalog/queue-row";
import {
	type DisputedCombination,
	effectiveDefault,
	type ReviewedRule,
	type Schema,
} from "../../../../src/lib/shared/media-catalog/schema";
import type { Combination, DerivedOption, Json } from "../../derived-row";
import pageReviews from "../../sources/page-reviews.json";
import { type BoundSchemas, d4Field } from "./row-schema";
import { billingText, type RowEvidence, type RowSources } from "./row-sources";
import {
	combinationsOf,
	constructNames,
	domainOf,
	isSchema,
	ownDeclaration,
	quoted,
	quoteSite,
	sharedDomain,
} from "./schema-fields";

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

function optionGap(
	model: string,
	media: string,
	{ field, kind, domain, default: resolved }: DerivedOption,
): DerivedOption["gap"] {
	if (kind === "free-text" && domain.maxLength === undefined)
		return silentPages.has(`${model} ${field}`)
			? { state: "unknown", reason: "prompt limit not documented", question: 10 }
			: { state: "pending", reason: "no documented limit: read the model page" };
	else if (field === "output_format" && media === "image") {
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
		if (reason) return { state: "pending", reason };
	} else if (kind === "prose") {
		const route = Object.hasOwn(proseDomains, `${model} ${field}`)
			? proseDomains[`${model} ${field}`]
			: undefined;
		return route?.startsWith("question")
			? { state: "unknown", reason: "domain only in prose", question: Number(route.slice(9)) }
			: route
				? { state: "pending", reason: `domain only in prose: ${route}` }
				: { state: "unknown", reason: "domain not documented", question: 11 };
	}
}

/** Options and media inputs by field name, with defaults and any unresolved constraints. */
export function deriveOptions(schemas: BoundSchemas) {
	const {
		model,
		row,
		sources: { pages = {} },
		api,
		catalogSchema,
		apiSchema,
		schemaSources,
		rules,
		excluded,
		evidence,
		properties,
	} = schemas;
	const unsupported = schemas.uncoveredOn();
	const fields = Object.keys(properties).sort();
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
		// The Kling text guide says nothing about frames. Keep the shared row at
		// question 11 and apply the reviewed ratio in operationOptions only.
		const bound =
			model === kling25Text.model && field === "aspect_ratio"
				? []
				: rules.filter((rule) => rule.field === field);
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
		const { domain, disputed } = sharedDomain(a, b);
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
			kind:
				kind === "rule" &&
				recraftRasterModels.includes(model) &&
				(field === "colors" || field === "background_color")
					? "color"
					: kind,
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
		else {
			const gap = optionGap(model, row.media, option);
			if (gap) option.gap = gap;
		}
		// A listed tier no Gallery profile can save, whether its size is unstated or over the limit, is
		// held, never offered (G13d).
		const tier = heldTiers.find((entry) => entry.model === model && entry.field === field);
		if (tier) {
			if (
				tier.schemaSha256 !== evidence.catalog?.sha256 ||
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
	return { inputs, options };
}

export function deriveCombinations({ catalogSchema, apiSchema, rules }: BoundSchemas) {
	return [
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
}
