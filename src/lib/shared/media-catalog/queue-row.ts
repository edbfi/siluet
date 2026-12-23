// The shape of one Queue-eligible derived row in poyo-queue.json. `bun run catalog:derive`
// writes the projection; nothing here reads it beyond comparing keys.

import type { OfferedCells } from "../video-studio/cells";
import type { ReferenceHint } from "../video-studio/poyo-references";
import type { CustomRange, CustomSizeMatch } from "./custom-size";
import type { FilteringEvidence } from "./filtering";
import { type FrameSlot, frameOperations } from "./frame-roles";
import type { VerifiedTiers } from "./largest-output";
import type { BilledTier } from "./schema";

/**
 * A derived video row's Save limit: the documented maximum duration and the words that state it
 * (`provider`), or, for an operation with no duration field whose documentation states no output
 * length, a limit a review set from a recorded check, with how it was measured (`measured`).
 */
export type QueueSave = {
	readonly seconds: number;
	readonly basis: "provider" | "measured";
	readonly quote: string;
};

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** The operations a derived Poyo.ai image row can be built for; the image composer reads only these. */
export type ImageQueueOperation =
	| "text-to-image"
	| "reference-image-edit"
	| "localized-mask-image-edit"
	| "image-background-removal"
	| "image-translation"
	| "sequential-image-set"
	| "image-layer-decomposition";

/**
 * The operations a derived Poyo.ai video row can be built for: text, frames (G8) and image
 * references (G8b).
 */
export const videoQueueOperations = [
	"text-to-video",
	...frameOperations,
	"reference-to-video",
] as const;
export type VideoQueueOperation =
	| (typeof videoQueueOperations)[number]
	| "image-reference-to-video"
	| "video-reference-to-video"
	| "multimodal-reference-to-video";

/** A derived video row as the server's Queue path reads it. */
export type VideoQueueRow = QueueRow<VideoQueueOperation>;

/** A row's offered frame cells, as the composer reads them. */
export type ComposerCells = Pick<OfferedCells, "fields" | "offered"> & {
	readonly held?: OfferedCells["held"];
};

/** The part of a video row the composer reads. */
export type VideoComposerRow = Pick<
	VideoQueueRow,
	"key" | "prompt" | "fields" | "combinations" | "following" | "localFrames" | "subjects"
> & {
	readonly cells?: ComposerCells;
	/** The frame roles in order. Wires, indexes and quotes stay on the server. */
	readonly frames?: readonly Pick<FrameSlot, "role">[];
	/** The offered count, order and hint. The wire and documented maximum stay on the server. */
	readonly references?: Pick<QueueReferences, "min" | "max" | "hint" | "httpsOnly"> &
		Partial<Pick<QueueReferences, "order" | "media">>;
};

/** Whether an operation is one a derived Poyo.ai video row can be built for. */
export const isVideoQueueOperation = (
	operation: string,
): operation is (typeof videoQueueOperations)[number] =>
	(videoQueueOperations as readonly string[]).includes(operation);

/** Every operation a derived Poyo.ai row can be built for. */
export type QueueOperation = ImageQueueOperation | VideoQueueOperation;

/** ToAPIs' one image route, the one the registry builds for shipped Seedream 5.5. */
export type ToapisImageRoute = "POST /v1/images/generations";
export type ToapisVideoRoute = "POST /v1/videos/generations";

/** Check the provider and route before a model's operation rules. */
export function isToapisVideoGeneration<Key extends { provider?: unknown; route?: unknown }>(
	key: Key | null | undefined,
): key is Key & { provider: "toapis"; route: ToapisVideoRoute } {
	return key?.provider === "toapis" && key.route === "POST /v1/videos/generations";
}

/** An exact operation key: provider, model ID, route and operation. */
export type QueueKey<Op extends QueueOperation = QueueOperation> =
	| {
			readonly provider: "poyo";
			readonly model: string;
			readonly route: "POST /api/generate/submit";
			readonly operation: Op;
	  }
	| {
			readonly provider: "toapis";
			readonly model: string;
			readonly route: Op extends VideoQueueOperation ? ToapisVideoRoute : ToapisImageRoute;
			readonly operation: Op;
	  };

/** Pricing can identify a model without its route or operation. Such a key never matches exactly. */
export type PricedKey = Pick<QueueKey, "provider" | "model"> &
	Partial<Pick<QueueKey, "route" | "operation">>;

export const sameQueueKey = (a: QueueKey, b: PricedKey) =>
	a.provider === b.provider &&
	a.model === b.model &&
	a.route === b.route &&
	a.operation === b.operation;

/**
 * The ordered references an edit sends in `image_urls`: 1 to its documented maximum (up to 16),
 * at most 10 of them local files; or those a video reference mode sends on its reviewed wire
 * (G8b), 1 to the smaller of its documented maximum and 10, public URLs only.
 * Order is promised only on a reviewed quote, which the deriver checks and the contract digest
 * binds; otherwise Review states the caveat.
 */
export type QueueReferences = {
	readonly wire:
		| "image_urls"
		| "metadata.image_list"
		| "reference_images"
		| "reference_image_urls"
		| "image_with_roles"
		| "video_with_roles";
	readonly min: number;
	readonly max: number;
	/** The documented maximum, or null when the provider documents none. */
	readonly documentedMax: number | null;
	/** Slot one is the base, without a promise about the order of the rest. */
	readonly base?: true;
	/**
	 * Kling edits and series may also send ordered groups of views: `true` in `kling_elements`, or
	 * `"named"` in `elements`, whose frontal view has its own field and may stand alone.
	 */
	readonly elements?: true | "named";
	/** Public image links subject to G11c's HTTPS and byte limits. */
	readonly httpsOnly?: true;
	/** Maximum local files this provider row accepts in one request. Defaults to Poyo's ten. */
	readonly localMax?: number;
	readonly file?: {
		readonly maxBytes?: number;
		readonly minSide?: number;
		readonly maxSide?: number;
		readonly maxPixels?: number;
		readonly maxAspect?: number;
	};
	readonly prompt?: { readonly from: number; readonly maxCodePoints: number };
	readonly order: { readonly promised: true } | { readonly caveat: true };
	/** How the prompt names each reference, as a bound quote gives it (G8b). */
	readonly hint?: ReferenceHint;
	/**
	 * Ordered groups of references (G11c). The image slots precede the audio slots.
	 */
	readonly media?: readonly ("image" | "audio")[];
};

/**
 * The second-role references an edit sends after its own in `reference_image_urls` (G6b): 0 to the
 * documented maximum, public URLs or local files. Positions run on from the references'. No source
 * states an order, so Review states the caveat; `role` is the page's sentence on what they do.
 */
export type QueueGuides = {
	readonly wire: "reference_image_urls";
	readonly min: number;
	readonly max: number;
	readonly order: { readonly caveat: true };
	readonly role?: string;
};

/** One creator option the composer offers and the request sends. */
export type QueueField = {
	readonly wire: string;
	readonly kind: "enum" | "boolean" | "integer" | "number" | "free-text" | "color";
	/** Free text's documented limit in Unicode code points. */
	readonly maxLength?: number;
	/** Free text's UTF-8 byte limit: 4 bytes per documented code point, else the 4,000-byte envelope. */
	readonly maxBytes?: number;
	/** An enum's offered values, in schema order and sent verbatim. */
	readonly values?: readonly Json[];
	/**
	 * The value the composer starts on: on a resolution or size field, its largest eligible tier
	 * (G16); otherwise the effective default, or the first offered value.
	 */
	readonly preselect?: Json;
	readonly min?: number;
	readonly max?: number;
	/**
	 * Omitted from the request when empty: `seed` ("Omit to use a random seed") and each field a
	 * reviewed rule marks optional on this operation, such as an enum's "Model default".
	 */
	readonly optional?: true;
	/** The documented custom `WIDTHxHEIGHT` range offered beside the listed values, once qualified. */
	readonly custom?: CustomRange;
	/**
	 * A typed `W:H` ratio offered beside the listed values (ToAPIs H3, G10a): whole components up to
	 * `maxComponent`, the long side over the short at most `maxAspect`.
	 */
	readonly ratio?: { readonly maxComponent: number; readonly maxAspect: number };
	/** What the provider does when this optional field is left out, as Review states it. */
	readonly omitted?: string;
	/** How Poyo.ai bills this size's tier; Review states the tier a draft is billed at. */
	readonly billedTier?: BilledTier;
	/**
	 * A tier field's tiers whose documented size binds them to some cells, and those cells (G16):
	 * Kling 4.0's `{"8K": {"size": ["1:1"]}}`. C2 also binds the audio and duration in its digest.
	 */
	readonly verified?: VerifiedTiers;
	/**
	 * The value that follows reference 1 or a starting frame, as its schema quotes it (G15): `auto`, or
	 * `omit` where leaving the field out does. Outside the contract digest.
	 */
	readonly follows?: "auto" | "omit";
};

/**
 * How a combination names a value: a listed value, any canonical custom size (optionally
 * narrowed), or `{any: true}` for any value of a field that must then be left out.
 */
export type ValueMatch = Json | CustomSizeMatch | { readonly any: true };

/** A pair the schemas or a reviewed rule refuse together: when one field matches, these of another. */
export type QueueCombination = {
	readonly when: Readonly<Record<string, ValueMatch>>;
	readonly refuses: Readonly<Record<string, readonly ValueMatch[]>>;
};

/**
 * Which request fields a rate reads (catalog engine spec, "Pricing"): one dimension per
 * table level, a sent field or `{tier}`, the tier its size field's billed-tier rule computes; a
 * per-second rate's billed seconds; the reference arrays a per-reference charge counts; and
 * `maximum` where the table holds the reserve Poyo.ai charges at most.
 */
export type QueuePrice = {
	readonly dims: readonly (string | { readonly tier: string })[];
	readonly seconds?: string;
	readonly references?: readonly string[];
	readonly maximum?: "reserve";
	/**
	 * On a row that offers Images, present when its form's formula multiplies by the count
	 * (multi-output image sets spec, "Price and Review"), with whether its `n` text refunds
	 * undelivered images. Without it, more than one image has no known price.
	 */
	readonly count?: { readonly refunded?: true };
};

/**
 * One documented field a ToAPIs video key leaves out, typed with its default, its domain where
 * the page states one, and why. `line` and `quote` cite the pinned page's Markdown rendering.
 */
export type RecordedVideoField = {
	readonly wire: string;
	/** Selector values identify ledger operations, including ones that cannot queue. */
	readonly operationByValue?: Readonly<Record<string, string>>;
	readonly type:
		| "unknown"
		| "string"
		| "number"
		| "integer"
		| "boolean"
		| "string[]"
		| "object[]"
		| "array"
		| "object";
	readonly default?: Json;
	/** The documented values, as an enum. */
	readonly values?: readonly Json[];
	/** The documented inclusive numeric range. */
	readonly range?: { readonly min: number; readonly max: number };
	/** The documented item limit of an array field. */
	readonly maxItems?: number;
	/**
	 * Where `maxItems` comes from a model-wide section rather than the field's own text: that
	 * section's line and quote on the same page.
	 */
	readonly cap?: { readonly line: number; readonly quote: string };
	readonly line: number;
	readonly quote: string;
	readonly reason:
		| "operation selector"
		| "operation default"
		| "another operation's media"
		| "held"
		| "callback"
		| "trace"
		| "business identifier"
		| "alias"
		/** The page documents the field for other IDs it serves and excludes this one. */
		| "not this model"
		/** A setting the page applies only to another operation. */
		| "another operation's option";
};

/** The page a ToAPIs row is typed from, as Review names it. */
export type QueuePage = {
	readonly accessed: string;
	/** Full page digest, shortened to the displayed prefix in the image composer projection. */
	readonly sha256: string;
};

/**
 * What bounds a ToAPIs row's output for Save: the page's stated maximum pixels, or the Gallery
 * statement where the page states none. The quote stays with the server-only descriptor.
 */
export type QueueSaveBound =
	| { readonly mode: "pixels"; readonly maxPixels: number }
	| { readonly mode: "tier"; readonly statement: "gallery" };

/**
 * Decision rule 7's adoption step, recorded in a container note beside a check record that keeps
 * its own outcome: the page's unhedged statement of the submit object, and D6's result. D6 ran once,
 * at adoption, on the clip kept outside Git; the note states the SHA-256 it read, which the record's
 * file must match.
 */
export type Rule7Adoption = {
	readonly page: { readonly line: number; readonly quote: string };
	readonly d6: {
		readonly ran: string;
		readonly clip: string;
		readonly passed: true;
		readonly frame: { readonly width: number; readonly height: number };
		readonly duration: number;
	};
};

export type QueueRow<Op extends QueueOperation = QueueOperation> = {
	readonly key: QueueKey<Op>;
	/** A ToAPIs row's page (G10a). */
	readonly page?: QueuePage;
	/** A ToAPIs row's Save bound (G10a). */
	readonly saveBound?: QueueSaveBound;
	/** A reference edit held for this model, shown beside text generation. */
	readonly heldEdit?: string;
	/** The page makes disable_nsfw conditional on the account and region. */
	readonly accountRegion?: true;
	/**
	 * A ToAPIs video page's documented fields the body builder leaves out on this key, each typed
	 * with why (the G11a "Request" fact). The contract digest binds them. `client_business_id` is
	 * the exception that reaches the wire: the provider adapter assigns it at dispatch.
	 */
	readonly recorded?: readonly RecordedVideoField[];
	/** Optional public audio on Wan 2.6 text and one-image requests. */
	readonly wanAudio?: {
		readonly wire: "metadata.audio_url";
		readonly line: number;
		readonly quote: string;
	};
	/**
	 * The prompt's limits in code points; Siluet's image envelope where none is documented. An
	 * optional prompt may be left empty, and is then omitted from the request.
	 */
	readonly prompt: {
		readonly min: number;
		readonly max: number;
		readonly documented: boolean;
		readonly optional?: true;
		/** On a video row, the UTF-8 byte limit: 4 bytes per documented code point, else 4,000. */
		readonly maxBytes?: number;
		/** Character sequences the page says the prompt cannot contain, such as HappyHorse's `<|`. */
		readonly refuses?: readonly string[];
	};
	/** The count sent as `n`, or null for a one-output mode without a count field. */
	readonly count: number | null;
	/**
	 * A ToAPIs video page silent on its output count: the page and status guide digests its
	 * reviewed one-output note binds (G11a decision 1), or null where the note was dropped. A stale
	 * or dropped note leaves the row Review-only.
	 */
	readonly countNote?: { readonly page: string; readonly statusGuide: string } | null;
	/** A reviewed tier refusal bound independently of container evidence. */
	readonly refusedTier?: {
		readonly record: string;
		readonly page: string;
		readonly statusGuide: string;
	};
	/**
	 * A ToAPIs video page silent on its container: the record, page and status guide digests its
	 * reviewed container note binds (decision rule 3), or null where the note was dropped. A stale or
	 * dropped note leaves the row Review-only.
	 */
	readonly containerNote?: {
		readonly record: string;
		readonly page: string;
		readonly statusGuide: string;
		/** The digests the record ran under, where a review proved only the host changed since. */
		readonly recordRanUnder?: { readonly page: string; readonly statusGuide: string };
		/** Rule 7's adoption of a `video` acknowledgement on an unhedged page, beside the record. */
		readonly rule7?: Rule7Adoption;
	} | null;
	/**
	 * A ToAPIs video page without business-ID lookup (G11a decision 2): one POST, reads only by the
	 * acknowledged task ID, and a lost acknowledgement stays uncertain.
	 */
	readonly recovery?: "uncorrelated";
	/** The submit `object` values the acknowledgement may carry, where not only `generation.task`. */
	readonly submitObjects?: readonly ("generation.task" | "video")[];
	/**
	 * A rule 6 row's acknowledgement criteria as its paid check recorded them: `status`, where
	 * present, is one of these, and the reply carries no `error` member at all (A7, A8).
	 */
	readonly submitStatuses?: readonly string[];
	readonly fields: readonly QueueField[];
	/** Values Siluet sends unchanged, such as a boolean narrowed to one documented value. */
	readonly fixed?: Readonly<Record<string, Json>>;
	readonly combinations: readonly QueueCombination[];
	/** The references an edit sends; absent on an operation that sends none. */
	readonly references?: QueueReferences;
	/** The second-role references an edit sends after them, on a row that takes them. */
	readonly guides?: QueueGuides;
	readonly d4: FilteringEvidence;
	/** The output formats Gallery saves that the row offers, or null when it has no option. */
	readonly formats: readonly string[] | null;
	/** The type the provider states its one output is, on a row without a format option. */
	readonly expected?: StatedType;
	/**
	 * The pricing feed's key for this row: the bare model for text-to-image and text-to-video,
	 * `<model>:<operation>` for every other operation (spec, "Pricing"). Older projections carry
	 * null on edits, which never quote.
	 */
	readonly rateKey: string | null;
	/** The SHA-256 of the row's billing and input schema, as the price basis binds it. */
	readonly basis: string;
	/**
	 * The request fields the rate reads. A flat per-second rate binds the duration
	 * with no table dimensions. A table binds one dimension per level, outermost first.
	 */
	readonly price?: QueuePrice;
	/** Review shows the Gallery size statement: no derived image request bounds its output. Image rows only. */
	readonly gallery?: true;
	/** A video row's documented or measured Save limit (D6) and its evidence. */
	readonly save?: QueueSave;
	/**
	 * Review's sentence on a video row's output container where Poyo.ai states none and its model
	 * page's example is a file Gallery cannot save, from the review that lifted that hold (owner
	 * decisions, 2026-12-10). Server rows only.
	 */
	readonly outputNote?: string;
	/**
	 * What a recorded check established about this model's container or duration, in place of
	 * "not tested individually" on the same-path sentence. Server rows only.
	 */
	readonly samePathNote?: string;
	/** A video row's frame cells: the composer offers only these, and Queue refuses a held one. */
	readonly cells?: OfferedCells;
	/** A frame operation's slots in role order, each with its wire and quoted role (G8). */
	readonly frames?: readonly FrameSlot[];
	/**
	 * The frame operation follows its starting frame (G8, decision 4): Review binds the framing
	 * statement for the chosen tier.
	 */
	readonly following?: true;
	/** The frame operation takes local JPEG or PNG frames beside links (G8c). */
	readonly localFrames?: true;
	/**
	 * The pair takes named subjects while their sources stand as reviewed. Outside the contract
	 * digest: Review binds the pins of a request that has subjects.
	 */
	readonly subjects?: true;
	/**
	 * Why a video row's price is unknown, where `unpriced.ts` names it (G8b): Review states it beside
	 * the consent, and the terms digest binds it. Server-only, outside the contract digest.
	 */
	readonly unpriced?: string;
	/**
	 * SHA-256 of the canonical row as the deriver built it, without this field, bound into Review
	 * and the claim. That row also holds the schema digests and the order quote, which only the
	 * deriver and the server's schema projection (`queue-schemas.json`) read.
	 */
	readonly contract: string;
};

/** A Gallery type a provider documents as a mode's one output where it offers no format. */
export type StatedType = "png" | "webp";

/**
 * A derived row as Siluet reads it: without the output fields the deriver records and the contract
 * digest covers but no reader uses (`formats`, `gallery`). The image projection leaves them out.
 * Review reads `expected`.
 */
export type ReadQueueRow<Op extends QueueOperation = QueueOperation> = Omit<
	QueueRow<Op>,
	"formats" | "gallery"
>;

/**
 * A derived image row, as the image composer and its server path read it: without its contract
 * digest, which only the server reads (`providers/poyo/image-contracts.json`).
 */
export type ImageQueueRow = Omit<ReadQueueRow<ImageQueueOperation>, "contract">;

/**
 * What the image composer and its shared draft logic read of a row, whatever its provider: a
 * ToAPIs row carries no price basis or rate key until G10c prices it.
 */
export type ComposerRow = Omit<ImageQueueRow, "basis" | "rateKey" | "price">;

/** A ToAPIs image row (G10a): typed from its page, with the page and the Save bound it states. */
export type ToapisImageRow = ComposerRow & {
	readonly key: Extract<QueueKey<ImageQueueOperation>, { provider: "toapis" }>;
	readonly page: QueuePage;
	readonly saveBound: QueueSaveBound;
};

/** A derived image row with the contract digest the server binds into Review and the claim. */
export type ContractedImageRow = ReadQueueRow<ImageQueueOperation>;

export type QueueProjection<
	Op extends QueueOperation = QueueOperation,
	Row extends Omit<ReadQueueRow<Op>, "contract"> = QueueRow<Op>,
> = {
	/** The pinned catalog revision the rows derive from. */
	readonly revision: string;
	/** When Poyo.ai published that revision, as the sources record states it. */
	readonly publishedAt: string;
	readonly rows: readonly Row[];
};
