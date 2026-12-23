// Queue requests for derived image rows with public URL references only (catalog engine
// spec, "Claims and replay"). Drafts with a local file take the file-edit path. Review resolves
// the row in the current projection. A submit is parsed structurally
// and never looks the row up: its signature is checked first, then a claimed Review replays
// from storage, and only a new claim resolves the row and re-validates the exact body.

import { createHash } from "node:crypto";
import {
	elementLimits,
	isKlingElementKey,
	isKlingImageEdit,
	isKlingNamed,
	isKlingSet,
	klingSetKey,
} from "../../../shared/gallery/kling-image-set";
import { layerOperation, poyoLayerModel } from "../../../shared/gallery/positioned-layers";
import {
	type DerivedDraft,
	isThinkingField,
	localizedInput,
	maskLinkIdentity,
	validateDerivedDraft,
} from "../../../shared/image-studio/derived";
import { buildDerivedFor, type ImageTemplate } from "../../../shared/image-studio/derived-request";
import { isPublicReferenceUrl, slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { poyoImageUrl } from "../../../shared/image-studio/poyo-derived";
import {
	isRecraftRaster,
	normalizeColorOptions,
} from "../../../shared/image-studio/recraft-colors";
import {
	elementSources,
	isLocalizedKey,
	maskSources,
	parseReferenceUrl,
	referenceSlotLimit,
} from "../../../shared/image-studio/references";
import { toapisImageUrl } from "../../../shared/image-studio/toapis-derived";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { canonicalSize } from "../../../shared/media-catalog/custom-size";
import { geminiOutputModels } from "../../../shared/media-catalog/gemini-output";
import { isWanImage } from "../../../shared/media-catalog/image-counts";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { isMuseImage2Edit } from "../../../shared/media-catalog/muse";
import type {
	ContractedImageRow,
	ImageQueueOperation,
	ImageQueueRow,
	QueueKey,
} from "../../../shared/media-catalog/queue-row";
import { sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { resolveOperationKey } from "../../../shared/media-catalog/registry";
import { boundRules, type RowSchemas, validateBody } from "../../../shared/media-catalog/schema";
import { outputPage } from "../../../shared/media-catalog/toapis/gemini-output";
import {
	completeSafetyFields,
	geminiSafetyRules,
	geminiSafetySchema,
} from "../../../shared/media-catalog/toapis/gemini-safety";
import { samplingPage } from "../../../shared/media-catalog/toapis/gemini-sampling";
import { thinkingPage } from "../../../shared/media-catalog/toapis/gemini-thinking";
import { toapisRules } from "../../../shared/media-catalog/toapis/rules";
import {
	seedreamSearchRule,
	seedreamSearchSchema,
} from "../../../shared/media-catalog/toapis/seedream-5.0";
import { nanoStandardOperation } from "../../../shared/media-catalog/toapis-nano";
import { poyoRateKey } from "../../../shared/pricing/poyo-feed";
import { fluxOrMuseImage } from "../../providers/poyo/catalog/image/flux-muse";
import { klingElementEvidence, klingSchema } from "../../providers/poyo/catalog/image/kling";
import {
	namedElementContract,
	namedEvidenceFor,
} from "../../providers/poyo/catalog/image/kling-named";
import { translator } from "../../providers/poyo/catalog/image/translator";
import { ideogramMaskEvidence } from "../../providers/poyo/catalog/references";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { imageContract } from "../../providers/poyo/image-contracts";
import { poyoLayerAdmission } from "../../providers/poyo/layer-admission";
import { queueSchemas } from "../../providers/poyo/queue-schemas";
import {
	type ReviewManualPins,
	reviewManualProblem,
	reviewManualTerms,
} from "../../providers/poyo/review-manuals";
import {
	type ToapisRowSchemas,
	toapisImageContract,
	toapisSchemas,
} from "../../providers/toapis/image-contracts";
import { isNanoContinuationKey } from "../../providers/toapis/nano-evidence";
import { parseAcknowledgement } from "./acknowledgement";
import { reviewIdV4 } from "./review-signature";

/** A derived Queue request: the canonical draft, and its row once resolved. */
export type DerivedLiveRequest = {
	readonly derived: true;
	readonly count: 1;
	readonly retryLimit: 0;
	readonly key: QueueKey<ImageQueueOperation>;
	draft: DerivedDraft;
	/** Local parent. Never pass it through to the ordinary request builder or file uploads. */
	readonly continues?: string;
	readonly acceptUnknown: boolean;
	/** The closed-absent acknowledgement (D4), present only as `true` on a submit. */
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
	/**
	 * Resolved at Review, with its contract digest; a submit resolves it only after the replay
	 * lookup misses.
	 */
	readonly row?: ContractedImageRow;
	readonly request?: ImageTemplate;
	readonly options?: DerivedDraft["options"];
};

/** Looks up an image row's contract digest by its exact key; tests stand in for a re-pin. */
export type ImageContracts = (key: QueueKey) => string | undefined;

// Keep each projection's contract and schema readers paired for both URL and local-file edits.
const imageReaders = {
	poyo: { contract: imageContract, schemas: queueSchemas },
	toapis: { contract: toapisImageContract, schemas: toapisSchemas },
} satisfies Record<
	QueueKey["provider"],
	{ contract: ImageContracts; schemas: DerivedRows["schemas"] }
>;

export const derivedImageContract: ImageContracts = (key) => {
	if (key.operation === layerOperation) return poyoLayerAdmission(key)?.contract;
	return imageReaders[key.provider].contract(key);
};

/** Where a derived row and its pinned schemas come from: the current projection by default. */
export type DerivedRows = {
	readonly row: (key: QueueKey) => ImageQueueRow | undefined;
	readonly schemas: (key: QueueKey) => RowSchemas | ToapisRowSchemas | undefined;
};
export const derivedRows: DerivedRows = {
	row: queueRowFor,
	schemas: (key) => {
		if (key.operation === layerOperation) return poyoLayerAdmission(key)?.schemas;
		return imageReaders[key.provider].schemas(key);
	},
};

const requestKeys = [
	"draft",
	"operationKey",
	"count",
	"retryLimit",
	"acceptUnknown",
	"acknowledgeD4",
	"token",
];
const draftKeys = ["model", "operation", "prompt", "options"];
const operations = [
	"text-to-image",
	"reference-image-edit",
	ideogramMaskEvidence.operation,
	"image-background-removal",
	"image-translation",
	klingSetKey.operation,
	layerOperation,
];
const keyKeys = ["provider", "model", "route", "operation"];
// Far above any documented prompt limit; the row's own limit is checked once it resolves.
const promptCeiling = 200_000;
const maxOptions = 64;

const plain = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" &&
	value !== null &&
	(Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const exactly = (value: Record<string, unknown>, keys: readonly string[]) =>
	Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const scalar = (value: unknown) =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	(typeof value === "number" && Number.isFinite(value));

/**
 * No URL in two slots of either role. The row's own ranges are checked once it resolves.
 * Local files take the file-edit path, so a file slot is refused here.
 */
function urlReferences(value: unknown, guides: unknown = [], localized = false) {
	if (!Array.isArray(value) || !Array.isArray(guides)) return false;
	if (localized && (value.length !== 2 || guides.length > 3)) return false;
	const slots: unknown[] = [...value, ...guides];
	const seen = new Set<string>();
	for (const reference of slots) {
		if (!plain(reference) || !exactly(reference, ["kind", "url"]) || reference.kind !== "url")
			return false;
		const identity = localized
			? maskLinkIdentity(reference.url)
			: typeof reference.url === "string" &&
				parseReferenceUrl(reference.url)?.url === reference.url &&
				reference.url;
		if (!identity || seen.has(identity)) return false;
		seen.add(identity);
	}
	return true;
}

/**
 * The operation key and draft of a derived request, checked by shape alone. An edit's
 * references take the URL path's check unless a caller (the file path) supplies its own. The D4
 * acknowledgement is optional, valid only as `true`, and refused on a Review: only a new claim
 * checks it against the row.
 */
export function derivedShape(
	value: Record<string, unknown>,
	action: "review" | "submit",
	references: typeof urlReferences = urlReferences,
) {
	const acknowledgeD4 = parseAcknowledgement(value, action);
	if (
		Object.keys(value).some((key) => !requestKeys.includes(key)) ||
		value.count !== 1 ||
		value.retryLimit !== 0 ||
		typeof value.acceptUnknown !== "boolean" ||
		acknowledgeD4 === null
	)
		return null;
	const key = value.operationKey;
	const draft = value.draft;
	if (
		!plain(draft) ||
		!plain(key) ||
		!exactly(key, keyKeys) ||
		!(
			(key.provider === "poyo" && key.route === "POST /api/generate/submit") ||
			(key.provider === "toapis" &&
				key.route === "POST /v1/images/generations" &&
				(key.operation === "text-to-image" ||
					key.operation === "reference-image-edit" ||
					key.operation === klingSetKey.operation))
		) ||
		typeof key.operation !== "string" ||
		!operations.includes(key.operation) ||
		typeof key.model !== "string" ||
		!poyoRateKey.test(key.model) ||
		(key.operation === translator.operation && key.model !== translator.model) ||
		(key.operation === ideogramMaskEvidence.operation && !isLocalizedKey(key)) ||
		(key.operation === layerOperation &&
			(key.model !== poyoLayerModel || key.provider !== "poyo")) ||
		key.model.includes("..") ||
		// A released operation keeps its own reviewed parser.
		resolveOperationKey(key) !== undefined
	)
		return null;
	// The Kling series and ToAPIs' Seedream sequential sets (T3). A new claim needs the current row
	// and schemas; replay reads only the signed claim, so no admission is looked up here.
	const orderedSet = key.operation === klingSetKey.operation;
	// A series may carry references like an edit (S9); one claimed before S9 carries none.
	// O3 text carries its element views there too, and nothing else.
	const edit =
		key.operation === "text-to-image"
			? isKlingNamed(key) && Object.hasOwn(draft, "elementViews")
			: !orderedSet || Object.hasOwn(draft, "references");
	// An edit may carry a guides list beside its references; only its row decides whether it may.
	const keys = edit ? [...draftKeys, "references"] : draftKeys;
	if (Object.hasOwn(draft, "elementViews")) {
		if (
			!isKlingElementKey(key as QueueKey) ||
			!Array.isArray(draft.references) ||
			!elementSources(
				draft.references.length,
				draft.elementViews,
				...elementLimits(key as QueueKey),
			) ||
			Object.hasOwn(draft, "guides")
		)
			return null;
		keys.push("elementViews");
	} else if (
		edit &&
		Array.isArray(draft.references) &&
		draft.references.length + (Array.isArray(draft.guides) ? draft.guides.length : 0) >
			referenceSlotLimit(key)
	)
		return null;
	const guided = edit && !orderedSet && Object.hasOwn(draft, "guides");
	if (guided && isMuseImage2Edit(key)) return null;
	if (
		!exactly(draft, guided ? [...keys, "guides"] : keys) ||
		(edit &&
			!references(draft.references, guided ? draft.guides : undefined, isLocalizedKey(key))) ||
		draft.model !== key.model ||
		draft.operation !== key.operation ||
		typeof draft.prompt !== "string" ||
		draft.prompt.length > promptCeiling ||
		!plain(draft.options) ||
		Object.keys(draft.options).length > maxOptions ||
		!Object.values(draft.options).every(scalar)
	)
		return null;
	const copy = structuredClone(draft) as DerivedDraft;
	// Normalize before signing or looking up a claimed click, without consulting the current catalog.
	const operationKey = key as QueueKey<ImageQueueOperation>;
	if (isRecraftRaster(operationKey) && !normalizeColorOptions(copy.options)) return null;
	return {
		key: operationKey,
		draft: copy,
		acknowledgeD4,
	};
}

/** Strip only the local relationship before applying the ordinary closed draft schema. */
export function continuedShape(
	value: Record<string, unknown>,
	action: "review" | "submit",
	references?: Parameters<typeof derivedShape>[2],
) {
	let raw = value;
	let continues: string | undefined;
	if (plain(value.draft) && Object.hasOwn(value.draft, "continues")) {
		const { continues: parent, ...draft } = value.draft;
		if (typeof parent !== "string" || !reviewIdV4.test(parent)) return null;
		continues = parent;
		raw = { ...value, draft };
	}
	const parsed = derivedShape(raw, action, references);
	if (!parsed || (continues !== undefined && !isNanoContinuationKey(parsed.key))) return null;
	return { ...parsed, ...(continues && { continues }) };
}

/** Parses a derived Queue request, or null. Only Review resolves its row. */
export function parseDerivedRequest(
	value: unknown,
	action: "review" | "submit" = "review",
	rows: DerivedRows = derivedRows,
): DerivedLiveRequest | null {
	if (!plain(value)) return null;
	const parsed = continuedShape(value, action);
	if (!parsed) return null;
	const live: DerivedLiveRequest = {
		derived: true,
		count: 1,
		retryLimit: 0,
		...parsed,
		acceptUnknown: value.acceptUnknown as boolean,
		token: value.token,
	};
	if (action === "submit") return live;
	const resolved = resolveDerived(live, rows);
	if (!resolved) return null;
	const { row, request, options } = resolved;
	return { ...live, row, request, options };
}

/** These signed disclosures depend on the current manual or nested rules even when the fields are omitted. */
export function recheckImageEvidence(key: QueueKey) {
	if (isLocalizedKey(key)) return true;
	return (
		key.provider === "toapis" &&
		(key.model === seedreamSearchRule.model || geminiOutputModels.some((id) => id === key.model))
	);
}

/**
 * The current row, with its contract digest, and exact request for a derived draft, or null when
 * the row is gone or no longer accepts the draft: the browser's validation, then both pinned
 * schemas, no defaults.
 */
export function resolveDerived(
	live: { key: QueueKey; draft: DerivedDraft },
	rows: DerivedRows = derivedRows,
	contracts: ImageContracts = derivedImageContract,
	manualPins?: ReviewManualPins,
) {
	const found = rows.row(live.key);
	const schemas = rows.schemas(live.key);
	const contract = contracts(live.key);
	if (!found || !schemas || !contract) return null;
	if (
		isLocalizedKey(live.key) &&
		(!sameQueueKey(found.key, live.key) ||
			found.d4.d4 !== "closed-absent" ||
			found.d4.closedBy !== "both" ||
			reviewManualProblem(live.key, manualPins))
	)
		return null;
	if (live.key.provider === "toapis" && geminiOutputModels.some((id) => id === live.key.model)) {
		if (
			!("metadata" in schemas) ||
			!sameQueueKey(found.key, live.key) ||
			!completeSafetyFields(found.fields)
		)
			return null;
		const sha256 = geminiSafetyRules.get(live.key.model)?.schemaSha256;
		// The composer projection shortens the displayed digest. Both schema pins stay full.
		if (!sha256 || (found.page?.sha256 !== sha256 && found.page?.sha256 !== sha256.slice(0, 7)))
			return null;
	}
	// A signed omission also relies on the current rule. Earlier rows offered neither field.
	if (live.key.provider === "toapis" && found.fields.some(({ wire }) => isThinkingField(wire))) {
		if (!("metadata" in schemas)) return null;
		const { schema, sha256 } = schemas.metadata.catalog;
		const rules = boundRules(schema, {
			model: live.key.model,
			operation: live.key.operation,
			source: "catalog",
			sha256,
			rules: toapisRules,
		});
		if (!rules.some((rule) => rule.field === "thinkingConfig")) return null;
	}
	if (live.draft.elementViews && isKlingSet(live.key)) {
		// A claim must still resolve both the edit representative and the ordered series.
		const editKey = { ...klingSetKey, operation: "reference-image-edit" } as const;
		const edit = rows.row(editKey);
		if (
			!sameQueueKey(found.key, live.key) ||
			found.basis !== klingElementEvidence.basis ||
			found.d4.d4 !== "closed-absent" ||
			found.d4.closedBy !== "both" ||
			reviewManualTerms(live.key, manualPins)[0] !== klingElementEvidence.manual ||
			!edit?.references?.elements ||
			!sameQueueKey(edit.key, editKey) ||
			!contracts(editKey)
		)
			return null;
	}
	const named = live.draft.elementViews && isKlingNamed(live.key);
	if (
		named &&
		(!sameQueueKey(found.key, live.key) ||
			found.basis !== namedEvidenceFor(live.key.model)?.basis ||
			found.d4.d4 !== "open-absent")
	)
		return null;
	const row: ContractedImageRow = {
		...found,
		contract: named ? namedElementContract(live.key.model, contract) : contract,
	};
	const validated = validateDerivedDraft(row, live.draft);
	if (!validated.ok) return null;
	const request = buildDerivedFor(row, validated.draft);
	// `options` are the reviewed values, with any count validation supplied, for the saved draft.
	const total = validated.draft.references?.length ?? 0;
	const sources = isLocalizedKey(live.key)
		? maskSources(validated.draft.guides?.length ?? 0)
		: elementSources(total, validated.draft.elementViews, ...elementLimits(live.key));
	return validDerivedBody(live.key, schemas, request)
		? { row, schemas, request, options: validated.draft.options, sources }
		: null;
}

function matchesSchema(source: RowSchemas["rest"], sha256: string) {
	return (
		source?.sha256 === sha256 &&
		source.schema &&
		createHash("sha256").update(canonicalJson(source.schema)).digest("hex") === sha256
	);
}

/** Everything Siluet sends beside `elements` on Kling O1 and O3. */
const namedFields = [
	"prompt",
	"output_format",
	"resolution",
	"size",
	"image_urls",
	"elements",
	"n",
	"enable_safety_checker",
];

/** Check the exact provider request at Review and again after filling staged references. */
export function validDerivedBody(
	key: QueueKey,
	schemas: RowSchemas | ToapisRowSchemas,
	request: ImageTemplate,
) {
	const target = { model: key.model, operation: key.operation };
	if (request.body.model !== key.model) return false;
	if (key.operation === ideogramMaskEvidence.operation && !isLocalizedKey(key)) return false;
	if (key.operation === translator.operation && key.provider !== "poyo") return false;
	if (key.provider === "poyo") {
		if (request.url !== poyoImageUrl || "top" in schemas) return false;
		const { input } = request.body;
		if (!plain(input)) return false;
		// The shared input schema alone cannot determine the operation selected by image_urls.
		const family = fluxOrMuseImage(key.model);
		if (family) {
			const edit = key.operation === "reference-image-edit";
			if (
				key.route !== "POST /api/generate/submit" ||
				(!edit && key.operation !== "text-to-image") ||
				request.method !== "POST" ||
				!exactly(request.body, ["model", "input"]) ||
				!schemas.rest ||
				!exactly(input, [
					"prompt",
					"size",
					"resolution",
					"output_format",
					...(edit ? ["image_urls"] : []),
					...(family === "flux" ? ["enable_safety_checker"] : []),
				]) ||
				(family === "flux" && input.enable_safety_checker !== false)
			)
				return false;
		}
		// Both modes share schemas. The selected operation fixes the mask and context.
		if (isLocalizedKey(key)) {
			const pins = ideogramMaskEvidence.inputs;
			if (
				request.method !== "POST" ||
				!exactly(request.body, ["model", "input"]) ||
				!matchesSchema(schemas.catalog, pins.catalog) ||
				!matchesSchema(schemas.rest, pins.rest) ||
				!localizedInput(input)
			)
				return false;
		} else if (key.model === "ideogram-v4.5-edit" || key.model === "ideogram-v4.6-edit") {
			if (key.operation !== "reference-image-edit" || Object.hasOwn(input, "mask_url"))
				return false;
			if (key.model === "ideogram-v4.6-edit" && input.context_window !== "none") return false;
		}
		if (key.model === klingSetKey.model) {
			if (key.route !== klingSetKey.route || input.enable_sequential !== isKlingSet(key))
				return false;
			if (key.operation === "text-to-image" && Object.hasOwn(input, "image_urls")) return false;
			if (isKlingImageEdit(key) && !Array.isArray(input.image_urls)) return false;
		}
		if (
			Object.hasOwn(input, "kling_elements") &&
			(!isKlingElementKey(key) ||
				request.method !== "POST" ||
				!exactly(request.body, ["model", "input"]) ||
				!matchesSchema(schemas.catalog, klingSchema) ||
				!matchesSchema(schemas.rest, klingSchema))
		)
			return false;
		if (
			isKlingNamed(key) &&
			key.operation === "text-to-image" &&
			Object.hasOwn(input, "image_urls")
		)
			return false;
		if (Object.hasOwn(input, "elements")) {
			const pins = namedEvidenceFor(key.model);
			if (
				!pins ||
				!isKlingNamed(key) ||
				request.method !== "POST" ||
				!exactly(request.body, ["model", "input"]) ||
				// These schemas are open, so they would let any other field through.
				!Object.keys(input).every((field) => namedFields.includes(field)) ||
				!matchesSchema(schemas.catalog, pins.catalog) ||
				!matchesSchema(schemas.rest, pins.rest)
			)
				return false;
		}
		// Series elements rely on the same grouping passing the independent edit rules.
		if (
			isKlingSet(key) &&
			Object.hasOwn(input, "kling_elements") &&
			validateBody(schemas, { ...input, enable_sequential: false, n: 1 }, reviewedRules, {
				model: key.model,
				operation: "reference-image-edit",
			}).length
		)
			return false;
		// Both Wan inputs make size optional and route by image_urls. New requests
		// always send the reviewed preset and must stay in the reviewed mode.
		if (isWanImage(key)) {
			if (!schemas.rest || !Object.hasOwn(input, "size")) return false;
			if (Object.hasOwn(input, "image_urls") !== (key.operation === "reference-image-edit"))
				return false;
		}
		if (key.operation === translator.operation) {
			const urls = input?.image_urls;
			if (
				key.model !== translator.model ||
				key.route !== "POST /api/generate/submit" ||
				request.method !== "POST" ||
				!exactly(request.body, ["model", "input"]) ||
				!schemas.rest ||
				!Array.isArray(urls) ||
				urls.length !== 1 ||
				typeof urls[0] !== "string" ||
				parseReferenceUrl(urls[0])?.url !== urls[0]
			)
				return false;
		}
		return !validateBody(schemas, input, reviewedRules, target).length;
	}
	if (key.provider !== "toapis" || request.url !== toapisImageUrl || !("top" in schemas))
		return false;
	// Muse Image 2 has no metadata envelope. Validate the selected operation before
	// separating top-level fields from optional metadata for the shared schemas.
	if (key.model === "muse-image-2") {
		const { prompt, image_urls: urls } = request.body;
		const edit = key.operation === "reference-image-edit";
		// The schema declares a string. Only the pinned size rule constrains its values.
		const { schema, sha256 } = schemas.top.catalog;
		const rules = boundRules(schema, { ...target, source: "catalog", sha256, rules: toapisRules });
		if (!rules.some((rule) => rule.field === "size")) return false;
		if (
			key.route !== "POST /v1/images/generations" ||
			(!edit && key.operation !== "text-to-image") ||
			edit !== Object.hasOwn(request.body, "image_urls") ||
			!!canonicalSize(request.body.size) === Object.hasOwn(request.body, "resolution") ||
			(edit &&
				(!Array.isArray(urls) ||
					new Set(urls).size !== urls.length ||
					urls.some(
						(url, i) =>
							typeof url !== "string" ||
							(url !== slotPlaceholder(i + 1) && !isPublicReferenceUrl(url)),
					))) ||
			request.method !== "POST" ||
			Object.hasOwn(request.body, "metadata") ||
			typeof prompt !== "string" ||
			prompt !== prompt.trim() ||
			!prompt.isWellFormed()
		)
			return false;
	}
	const { metadata = {}, ...top } = request.body;
	if (!plain(metadata)) return false;
	// Even omission needs the rule. Existing claims replay before validation.
	if (key.model === seedreamSearchRule.model || Object.hasOwn(metadata, "tools")) {
		const { schema, sha256 } = schemas.metadata.catalog;
		if (
			key.model !== seedreamSearchRule.model ||
			key.route !== "POST /v1/images/generations" ||
			request.method !== "POST" ||
			schemas.top.catalog.sha256 !== sha256 ||
			!plain(schema.properties) ||
			canonicalJson(schema.properties.tools) !== canonicalJson(seedreamSearchSchema) ||
			!boundRules(schema, { ...target, source: "catalog", sha256, rules: toapisRules }).includes(
				seedreamSearchRule,
			)
		)
			return false;
		// All three operations share a page digest. Bind the mode even if a sibling's
		// schema was supplied. The set rules below enforce the combined count.
		const references = Object.hasOwn(top, "image_urls");
		if (references && (!Array.isArray(top.image_urls) || !top.image_urls.length)) return false;
		if (key.operation === "sequential-image-set") {
			if (metadata.sequential_image_generation !== "auto") return false;
		} else if (
			top.n !== 1 ||
			references !== (key.operation === "reference-image-edit") ||
			Object.hasOwn(metadata, "sequential_image_generation") ||
			Object.hasOwn(metadata, "sequential_image_generation_options")
		)
			return false;
	}
	const thinking = !nanoStandardOperation(key) && Object.hasOwn(metadata, "thinkingConfig");
	const output = Object.hasOwn(metadata, "imageOutputOptions");
	const sampling = Object.hasOwn(metadata, "temperature") || Object.hasOwn(metadata, "topP");
	// Review, claim and substituted edits all require the same closed array declaration,
	// even when all five settings are omitted.
	const safety = Object.hasOwn(metadata, "safetySettings");
	if (
		output ||
		sampling ||
		thinking ||
		safety ||
		geminiOutputModels.some((id) => id === key.model)
	) {
		const { schema, sha256 } = schemas.metadata.catalog;
		const rule = geminiSafetyRules.get(key.model);
		if (
			!rule ||
			key.route !== "POST /v1/images/generations" ||
			request.method !== "POST" ||
			(key.operation === "reference-image-edit") !== Object.hasOwn(top, "image_urls") ||
			schemas.top.catalog.sha256 !== sha256 ||
			!outputPage(key.model, key.operation, sha256) ||
			(sampling && !samplingPage(key.model, key.operation, sha256)) ||
			(thinking && (!output || !thinkingPage(key.model, key.operation, sha256))) ||
			!plain(schema.properties) ||
			canonicalJson(schema.properties.safetySettings) !== canonicalJson(geminiSafetySchema) ||
			!boundRules(schema, { ...target, source: "catalog", sha256, rules: toapisRules }).includes(
				rule,
			)
		)
			return false;
	}
	// The separate field schemas cannot enforce the Standard guide's format pairing (line 229).
	if (
		nanoStandardOperation(key) &&
		(!Object.hasOwn(top, "output_format") ||
			!Object.hasOwn(metadata, "grounding") ||
			!Object.hasOwn(metadata, "thinkingConfig") ||
			(key.operation === "reference-image-edit") !== Object.hasOwn(metadata, "media_resolution") ||
			(top.background === "transparent" && top.output_format === "jpeg"))
	)
		return false;
	// A sequential set asks for its N images twice: `n` and `max_images` must agree (T3).
	if (
		key.operation === "sequential-image-set" &&
		(metadata.sequential_image_generation_options as { max_images?: unknown } | undefined)
			?.max_images !== top.n
	)
		return false;
	return (
		!validateBody(schemas.top, top, toapisRules, target).length &&
		!validateBody(schemas.metadata, metadata, toapisRules, target).length
	);
}
