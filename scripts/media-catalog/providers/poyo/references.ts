import {
	ideogramMaskEvidence,
	type ReferenceNote,
	type RoleNote,
} from "../../../../src/lib/server/providers/poyo/catalog/references";
import { veoReferenceQuote } from "../../../../src/lib/server/providers/poyo/catalog/video/references";
import { veoImageModels } from "../../../../src/lib/server/providers/poyo/catalog/video/schemas";
import {
	isLocalizedKey,
	maxReferenceSlots,
	referenceCap,
} from "../../../../src/lib/shared/image-studio/references";
import { canonicalJson } from "../../../../src/lib/shared/media-catalog/canonical";
import {
	happyWanImageLimit,
	isHappyWanReference,
} from "../../../../src/lib/shared/media-catalog/poyo-happywan";
import type { Schema } from "../../../../src/lib/shared/media-catalog/schema";
import {
	hintToken,
	referenceOperations,
} from "../../../../src/lib/shared/video-studio/poyo-references";
import { runwayReference } from "../../../../src/lib/shared/video-studio/runway";
import type { DerivedRow, Guides, References } from "../../derived-row";
import { sha256 } from "../../project";
import record from "../../sources/sources.json";
import type { GuidePage } from "./image-guides";
import type { BoundSchemas } from "./row-schema";
import type { RowSources } from "./row-sources";
import { ownDeclaration, quoted } from "./schema-fields";

/** G8b gives image_urls a reference role only on reviewed model and operation pairs. */
export const videoReferenceWire = (model: string, operation: string) =>
	(model === runwayReference.model ||
		model === "flux-3.1/reference-to-video" ||
		veoImageModels.includes(model)) &&
	operation === "reference-to-video"
		? "image_urls"
		: "reference_image_urls";

/**
 * A role note binds when its source, digest, model, operation and wire are this row's, and any
 * page it quotes stands in page-reviews.json at its digest with the same sentence under `roles`.
 */
export const roleBinds = (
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

function maskPageBinds(page: Pick<GuidePage, "sha256" | "roles" | "constraints"> | undefined) {
	const { manual, model, roles, constraints } = ideogramMaskEvidence;
	return (
		page?.sha256 === manual.sha256 &&
		Object.entries(roles).every(([wire, quote]) => page.roles?.[model]?.[wire] === quote) &&
		Object.entries(constraints).every(
			([field, quote]) => page.constraints?.[model]?.[field] === quote,
		)
	);
}

export const maskManualBinds = (pages: readonly GuidePage[]) =>
	maskPageBinds(pages.find(({ url }) => url === ideogramMaskEvidence.manual.url));

function maskCatalogBinds(openapi: string | undefined) {
	const pin = ideogramMaskEvidence;
	return (
		record.catalog.revision === pin.catalog.revision &&
		record.catalog.upstreamSha256 === pin.catalog.sha256 &&
		openapi === pin.specSha256
	);
}

/** Localized edits share the ordinary edit's guide sentence, but need their own mask evidence. */
export function ideogramMaskSchemaProblem({
	model,
	row,
	api,
	apiSchema,
	evidence,
	sources,
}: BoundSchemas) {
	const pin = ideogramMaskEvidence;
	if (model !== pin.model) return false;
	const page = sources.pages?.[pin.manual.url];
	return (
		row.route !== pin.route ||
		evidence.catalog?.sha256 !== pin.inputs.catalog ||
		api?.spec !== pin.spec ||
		api.input !== pin.inputs.rest ||
		!apiSchema ||
		sha256(canonicalJson(apiSchema)) !== pin.inputs.rest ||
		!maskCatalogBinds(sources.manifest?.[pin.spec]) ||
		!maskPageBinds(page)
	);
}

export function fixedMaskSelector(
	key: { provider: string; model: string; route: string; operation: string },
	field: string,
) {
	return isLocalizedKey(key) && (field === "context_window" || field === "edit_precision");
}

/** Use public links in both schema probes. The upload placeholder is invalid in this mode. */
export function localizedMediaProbe(guides = 0) {
	const link = (position: number) => `https://images.example.org/${position}.png`;
	return {
		image_urls: [link(1)],
		mask_url: link(2),
		...(guides && {
			reference_image_urls: Array.from({ length: guides }, (_, index) => link(index + 3)),
		}),
	};
}

/** The draft counts two required links, while image_urls still holds only the source. */
export function localizedLinks(row: DerivedRow, openapi: string | undefined) {
	const pin = ideogramMaskEvidence;
	const { references, guides } = row;
	if (
		row.model !== pin.model ||
		row.route !== pin.route ||
		row.catalog !== pin.inputs.catalog ||
		row.rest !== pin.inputs.rest ||
		row.spec !== pin.spec ||
		!maskCatalogBinds(openapi) ||
		row.d4.d4 !== "closed-absent" ||
		row.d4.closedBy !== "both" ||
		!Object.keys(pin.roles).every((wire) => row.inputs.includes(wire)) ||
		references?.wire !== "image_urls" ||
		references.min !== 1 ||
		references.max !== 1 ||
		guides?.wire !== "reference_image_urls" ||
		guides.min !== 0 ||
		guides.max !== 4 ||
		guides.role !== pin.roles.reference_image_urls
	)
		return;
	return {
		references: { ...references, min: 2, max: 2, documentedMax: 2, localMax: 0 },
		guides: { ...guides, max: 3 },
	};
}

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
export const referenceBinds = (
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
export const pageBinds = (note: ReferenceNote, pages: NonNullable<RowSources["pages"]>) => {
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
 * none. Its public links are independent of the 16 stored image edit positions.
 */
function referencesOf(
	model: string,
	operations: readonly string[],
	sides: readonly { schema: Schema; digest: string; source: "catalog" | "rest" }[],
	notes: readonly ReferenceNote[],
	pages: NonNullable<RowSources["pages"]>,
	videoWire?: References["wire"],
	limit = referenceCap,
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
	const bound = notes.filter(
		(note) => referenceBinds(note, row) && (note.wire ?? "image_urls") === wire,
	);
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
	// Only Veo Official's reviewed mode requires more images than the array schema.
	const veo = videoWire === "image_urls" && veoImageModels.includes(model);
	if (
		veo &&
		!bound.some(
			(note) =>
				note.quoteAt === "generation_type" &&
				note.quote === veoReferenceQuote &&
				note.documentedMax === 3,
		)
	)
		throw new Error(`The ${model} reference note must quote the three-image mode.`);
	const min = Math.max(veo ? 3 : 1, ...numbers("minItems"));
	if (videoWire) {
		const promise = bound.find((note) => note.order);
		const hint = bound.find((note) => note.hint)?.hint;
		return {
			wire,
			min,
			max: Math.min(documentedMax ?? referenceCap, limit),
			documentedMax,
			order: promise
				? { promised: true, quote: promise.page?.quote ?? promise.quote }
				: { caveat: true },
			...(hint && { hint }),
		};
	}
	if (documentedMax !== null && documentedMax > maxReferenceSlots)
		throw new Error(
			`${model} documents up to ${documentedMax} references, above the ${maxReferenceSlots} ordinary positions Siluet allows.`,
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
		...(["catalog", "rest"].every((source) =>
			bound.some((note) => note.base && note.source === source),
		) && { base: true as const }),
		order: promised
			? { promised: true, quote: (ordered[0] as ReferenceNote).quote }
			: { caveat: true },
	};
}

/** The primary and secondary inputs whose role is documented for this operation. */
export function deriveReferences(bound: BoundSchemas, inputs: readonly string[]) {
	const { model, row, sources, catalogSchema, apiSchema, bindings } = bound;
	const { pages = {} } = sources;
	const sides = bindings.map(({ schema, sha256: digest, source }) => ({
		schema,
		digest: digest as string,
		source,
	}));
	const referenceMode = row.operations.find((operation) => referenceOperations.includes(operation));
	const standard = isHappyWanReference({
		provider: "poyo",
		route: row.route,
		model,
		operation: referenceMode,
	});
	const videoWire = referenceMode && videoReferenceWire(model, referenceMode);
	const references =
		row.media === "image" &&
		(row.operations.includes("reference-image-edit") ||
			row.operations.includes("image-background-removal") ||
			row.operations.includes("image-translation")) &&
		inputs.includes("image_urls")
			? referencesOf(model, row.operations, sides, sources.referenceNotes ?? [], pages)
			: // A video reference mode's references, where a reviewed note types them (G8b).
				row.media === "video" && videoWire && inputs.includes(videoWire)
				? referencesOf(
						model,
						row.operations,
						sides,
						sources.referenceNotes ?? [],
						pages,
						videoWire,
						standard ? happyWanImageLimit : referenceCap,
					)
				: undefined;
	const catalogMax = references && ownDeclaration(catalogSchema, references.wire)?.maxItems;
	const restMax = references && ownDeclaration(apiSchema, references.wire)?.maxItems;
	const guides =
		row.media === "image" &&
		row.operations.includes("reference-image-edit") &&
		inputs.includes("reference_image_urls")
			? guidesOf(model, row.operations, sides, sources.roleNotes ?? [], pages)
			: undefined;
	if (references && guides && references.max + guides.max > maxReferenceSlots)
		throw new Error(
			`${model} takes up to ${references.max + guides.max} reference positions, above the ${maxReferenceSlots} ordinary positions Siluet allows.`,
		);
	return {
		...(references && { references }),
		...(row.media === "video" &&
			typeof catalogMax === "number" &&
			typeof restMax === "number" &&
			catalogMax !== restMax && { disputedReferenceMax: { catalog: catalogMax, rest: restMax } }),
		...(guides && { guides }),
	};
}
