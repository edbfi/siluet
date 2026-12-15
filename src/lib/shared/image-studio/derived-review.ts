import { layerOperation } from "../gallery/positioned-layers";
// What a derived Poyo.ai image Review states and binds (catalog engine spec, "Families and
// admission", "Gallery size limits" and condition 5). Review shows each part, and the Review
// terms bind them, so a change to any of them makes an unclaimed Review stale.

import { isKlingSet } from "../gallery/kling-image-set";
import {
	galleryMegapixels,
	largeStatedPixels,
	type StatedPixels,
	statedMiB,
	statedPixels,
} from "../gallery/limits";
import { billedTierOf } from "../media-catalog/billed-tier";
import { combinationApplies } from "../media-catalog/combination";
import { d4Wording } from "../media-catalog/filtering";
import { imageCountFor, imagesField } from "../media-catalog/image-counts";
import { imageReviewRepresentatives, multipleOutputsClass } from "../media-catalog/image-verified";
import { promptOptimizationWire } from "../media-catalog/prompt-optimization";
import {
	type QueueField,
	type QueueReferences,
	type ReadQueueRow,
	sameQueueKey,
	type ValueMatch,
} from "../media-catalog/queue-row";
import {
	manyReferencesClass,
	poyoAccessNote,
	secondRoleClass,
	toapisAccessNote,
} from "../media-catalog/review-evidence";

/** A row as Review reads it: an image row ships without its contract digest. */
export type ReviewedRow = Omit<ReadQueueRow, "contract">;
type GuidanceRow = Pick<
	ReviewedRow,
	"key" | "fields" | "page" | "references" | "d4" | "accountRegion"
>;

import { canonicalSize } from "../media-catalog/custom-size";
import type { BilledTier } from "../media-catalog/schema";
import { nanoStandardOperation } from "../media-catalog/toapis-nano";
import { toapisPriceScope } from "../pricing/toapis-estimate";
import {
	toapisGroundingDepositQueries,
	toapisGroundingUsdPerQuery,
} from "../pricing/toapis-grounding-rate";
import { localGifClass } from "./bria-gif";
import { fieldLabel, withImages } from "./derived";
import { editDisclosure } from "./edit-disclosure";
import { localWebpClass } from "./local-webp";
import { seedreamEligibilityNote } from "./seedream-options";

export const poyoSchemaSentence = (revision: string, publishedAt: string) =>
	`Options from Poyo.ai's schema dated ${publishedAt.slice(0, 10)} (${revision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived Review of an untested row. */
export const poyoSamePathSentence = (schemaSentence: string) =>
	`Same request path as verified Seedream 5.5 on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** A ToAPIs row's family sentence: options from its page, named by date and digest (G10a). */
function toapisPage(row: GuidanceRow) {
	if (!row.page) throw new Error(`ToAPIs ${row.key.model} has no page.`);
	return `Options from ToAPIs' model page read ${row.page.accessed} (${row.page.sha256.slice(0, 7)}).`;
}

function toapisSamePath(row: GuidanceRow) {
	const page = toapisPage(row);
	const set = row.key.operation === "sequential-image-set";
	if (set && row.key.model === "doubao-seedream-4-0")
		return `${page} This sequential set is fixture-verified on ToAPIs.`;
	const path = set
		? "doubao-seedream-4-0's fixture-verified sequential set"
		: "verified minimax-h3-image";
	const evidence = row.fields.some(({ wire }) => wire === promptOptimizationWire)
		? "Prompt optimization was verified with recording-provider fixtures on doubao-seedream-4-5 text-to-image. This operation was not tested individually."
		: "This model was not tested individually.";
	return `${page} Same request path as ${path} on ToAPIs. ${evidence}`;
}

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: GuidanceRow, schemaSentence: string, localGif: boolean) {
	const verified = imageReviewRepresentatives.find(({ key }) => sameQueueKey(key, row.key));
	if (!verified) return null;
	// Keep existing signed wording for other inputs to the same operation.
	const classes = verified.classes.filter((name) =>
		localGif ? name === localGifClass : name !== localGifClass,
	);
	if (!classes.length) return null;
	// An input class names what it qualifies itself; an option class reads "… options".
	const inputs = new Set<string>([
		manyReferencesClass,
		secondRoleClass,
		localWebpClass,
		localGifClass,
		multipleOutputsClass,
	]);
	const joined = classes.join(" and ");
	const named = classes.every((name) => inputs.has(name)) ? joined : `${joined} options`;
	if (row.key.provider === "toapis") {
		const method = verified.recordingFixture ? " using recording-provider fixtures" : "";
		return `${row.key.model} is verified on ToAPIs for ${named}${method}. ${toapisPage(row)}`;
	}
	const method = localGif ? " using recording-provider fixtures" : "";
	return `${row.key.model} is verified on Poyo.ai for ${named}${method}. ${schemaSentence}`;
}

/** No derived request bounds its output, so Review always states Gallery's limit. */
export const galleryStatement = `Gallery saves images up to ${galleryMegapixels} megapixels. A completed billable image over that stays with the provider.`;

/** Whole megapixels, rounded down, so Review never states more than Save accepts. */
const megapixels = (pixels: number) => Math.floor(pixels / 1_000_000);
/** Review's statement for a profile whose PNG limit differs from JPEG's and WebP's. */
const formatStatement = (profile: StatedPixels) =>
	`Gallery saves PNG images up to ${megapixels(profile.pngPixels)} megapixels and JPEG and WebP images up to ${megapixels(profile.pixels)} megapixels. A completed billable image over its limit stays with the provider.`;
/** The 8K profile's statement, on Poyo.ai `kling-4.0-image`'s rows only (G13b). */
export const largeGalleryStatement = /* @__PURE__ */ formatStatement(largeStatedPixels);
/**
 * The Kling series' one expected-type statement: it saves PNG only (`kling-4-0-image.md:66`: "Images
 * are returned in `files` as PNG"), so it names PNG's limit on the 8K profile alone (S9).
 */
export const seriesTypeStatement = `PNG. Poyo.ai returns each panel as PNG, and Gallery saves only PNG panels, each up to ${/* @__PURE__ */ megapixels(largeStatedPixels.pngPixels)} megapixels. Any other type stays in Jobs, and a completed billable panel over the limit stays with the provider.`;
/** The statement for the profile the row's jobs save on. */
const gallerySentence = (row: GuidanceRow) => {
	if (isKlingSet(row.key)) return seriesTypeStatement;
	if (row.key.operation === layerOperation)
		return "Gallery saves the entire decomposition together, with the original PNG or JPEG base and transparent PNG layers in position. Each file may be up to 80 MiB, 20 megapixels and 16,384 pixels per edge. A completed result can still incur a charge if Gallery cannot save it.";
	const profile = statedPixels(row.key.provider, row.key.model, row.key.operation);
	return profile.pngPixels === profile.pixels ? galleryStatement : formatStatement(profile);
};

/** Order is promised only on a reviewed quote (spec, "One output per request" and §2.4). */
export const orderSentence = (
	references: QueueReferences,
	provider: "toapis" | "poyo" = "poyo",
) => {
	const name = provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	return "promised" in references.order
		? provider === "toapis"
			? "ToAPIs uses the references in this order. Refer to them as @image_1, @image_2 and so on."
			: "Poyo.ai uses the references in this order."
		: `Siluet sends the references in this order. ${name} does not say whether order matters for this model.`;
};

/** How many references the row takes, and where Siluet's cap stops short of the documented one. */
function referenceLimitSentence(
	{ min, max, documentedMax }: QueueReferences,
	provider: "toapis" | "poyo" = "poyo",
) {
	const name = provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	if (documentedMax === null)
		return `${name} does not document how many references this model accepts. Siluet sends ${min}–${max}.`;
	if (documentedMax > max)
		return `${name} documents up to ${documentedMax} references for this model. Siluet sends at most ${max} until more are qualified.`;
	if (min === 0) return `This model takes up to ${max} references, or none.`;
	return min === max
		? `This model takes exactly ${min} reference${min === 1 ? "" : "s"}.`
		: `This model takes ${min}–${max} references.`;
}

/** Limits from the model page also apply to linked references. */
function referenceFileStatements(file: NonNullable<QueueReferences["file"]>, provider: string) {
	const { maxBytes, minSide, maxSide, maxPixels, maxAspect } = file;
	const number = (value: number) => value.toLocaleString("en-US");
	const limits: string[] = [];
	if (maxBytes !== undefined) limits.push(`up to ${number(maxBytes / 1_000_000)} MB per image`);
	if (minSide !== undefined && maxSide !== undefined)
		limits.push(`${number(minSide)}–${number(maxSide)} pixels per side`);
	else if (minSide !== undefined) limits.push(`at least ${number(minSide)} pixels per side`);
	else if (maxSide !== undefined) limits.push(`up to ${number(maxSide)} pixels per side`);
	if (maxPixels !== undefined) limits.push(`up to ${number(maxPixels)} pixels total`);
	if (maxAspect !== undefined)
		limits.push(`a long-to-short side ratio up to ${number(maxAspect)}:1`);
	return limits.length
		? [
				`${provider} reference limits are ${new Intl.ListFormat("en-US").format(limits)}.`,
				"Siluet checks prepared local files. Check linked images against these limits before queuing.",
			]
		: undefined;
}

/**
 * Render fixed terms and selectable notes once for the offline composer.
 * The server derives them independently from the pinned row when signing and claiming.
 */
export function reviewGuidanceForSchema(schemaSentence: string, row: GuidanceRow) {
	const toapis = row.key.provider === "toapis";
	const samePath =
		row.key.operation === layerOperation
			? `This request uses Seedream 5.5 Layer Decomposition. ${schemaSentence}`
			: (verifiedSentence(row, schemaSentence, false) ??
				(toapis ? toapisSamePath(row) : poyoSamePathSentence(schemaSentence)));
	const gifPath = verifiedSentence(row, schemaSentence, true);
	// ToAPIs pages and the Kling series (kling-4-0-image.md:49) bound each reference file.
	const fileLimits = row.references?.file
		? referenceFileStatements(row.references.file, toapis ? "ToAPIs" : "Poyo.ai")
		: undefined;
	const priceNotes = toapis ? toapisPriceScope(row.key.model) : [];
	const series = isKlingSet(row.key);
	// The series rate is published for 2K without references only (S9).
	if (series)
		priceNotes.push(
			"Poyo.ai publishes the series rate for 2K without references, so any other request has an unknown price.",
		);
	const nanoBanana3Official = toapis && row.key.model === "gemini-nano-banana-3-official";
	const officialText = nanoBanana3Official && row.key.operation === "text-to-image";
	const nanoBanana3 = nanoStandardOperation(row.key);
	if (nanoBanana3)
		priceNotes.push(
			"Siluet requests one image. ToAPIs reserves one image’s price and charges for actual delivery. Its guide warns of up to 30 images. If several arrive, you may be charged for all of them and Gallery saves none.",
		);
	const delivery = officialText
		? " Gallery saves one verified image. If several arrive, ToAPIs can still charge you and Gallery saves none. Siluet won’t download them or resubmit automatically. Jobs keeps the result status and billing."
		: "";
	// G13d holds 8K in these model descriptors.
	const held8k =
		!toapis || row.fields.some((field) => field.values?.includes("8K"))
			? ""
			: nanoBanana3Official
				? "8K is unavailable because its dimensions exceed Gallery's limits. "
				: nanoBanana3 || row.key.model === "kling-image-4.0"
					? "8K is unavailable. Under the standard limit for this operation, "
					: "";
	const personGenerationNote =
		nanoBanana3Official && row.fields.some(({ wire }) => wire === "metadata.personGeneration")
			? " Person generation settings depend on your account or region. ToAPIs may reject unsupported choices."
			: "";
	let groundingNote: string | undefined;
	if (toapis && row.fields.some((field) => field.wire === "metadata.grounding")) {
		// The public model guide's rate, where it lists one (toapis-grounding-rate.ts).
		const usd = Object.hasOwn(toapisGroundingUsdPerQuery, row.key.model)
			? toapisGroundingUsdPerQuery[row.key.model]
			: undefined;
		const rate = usd
			? `ToAPIs' public model guide lists $${usd} per executed search query; your account's rate may differ.`
			: "ToAPIs bills each executed search query but publishes no rate for this model.";
		groundingNote = `${rate} It reserves a${officialText ? " separate" : ""} deposit for up to ${toapisGroundingDepositQueries} queries at submission and refunds unused queries at settlement.`;
	}
	const promptNote =
		row.key.operation === layerOperation
			? "An empty prompt lets Poyo.ai choose which elements to separate."
			: toapis && (row.key.model === "qwen-image-3.0" || row.key.model === "qwen-image-3.0-pro")
				? "ToAPIs truncates the prompt after 4,500 tokens."
				: undefined;
	const followsAuto = toapis && row.fields.some((field) => field.follows === "auto");
	return {
		samePath,
		...(row.references && {
			reference: {
				order: orderSentence(row.references, row.key.provider),
				limit: referenceLimitSentence(row.references, row.key.provider),
			},
		}),
		gallery: gallerySentence(row) + delivery,
		access: toapis ? toapisAccessNote + personGenerationNote : poyoAccessNote,
		d4: d4Wording(row.key.provider, row.d4) ?? [],
		priceNotes,
		...(nanoBanana3 && {
			priceConsent:
				"I accept the unknown total, including charges for multiple images that Gallery cannot save.",
		}),
		...(held8k && { held8k }),
		...(promptNote && { promptNote }),
		...(row.accountRegion && { d4Notes: [seedreamEligibilityNote] }),
		...(toapis &&
			row.key.model === "minimax-h3-image" && {
				unenhancedNote:
					"With prompt enhancement off, only the first roughly 4,096 tokens take effect.",
			}),
		...(groundingNote && { groundingNote }),
		...(officialText && {
			depositNote:
				"ToAPIs reserves a deposit at submission and settles the charge based on actual token usage.",
		}),
		...(followsAuto &&
			!nanoBanana3 && { autoSize: " With Auto size, the first reference sets the shape." }),
		...(followsAuto &&
			nanoBanana3 && { autoMatch: " ToAPIs offers automatic aspect ratio matching at Auto size." }),
		...(gifPath && { gifPath }),
		...(fileLimits && { fileLimits }),
	};
}

export type ReviewGuidance = ReturnType<typeof reviewGuidanceForSchema>;

/** Review's caveat under an edit's second-role references: no source states an order (G6b). */
export const guidesCaveat = "Poyo.ai does not say whether the order of reference images matters.";

export type DerivedWording = {
	readonly promptNote?: string;
	readonly d4Notes?: readonly string[];
	readonly priceNotes?: readonly string[];
	readonly priceConsent?: string;
	readonly samePath: string;
	/**
	 * The D4 wording the row binds: an open-absent row's disclosure, a closed-absent row's
	 * acknowledgement; none for a declared row.
	 */
	readonly d4: readonly string[];
	/** The tier Poyo.ai bills this draft at, on a row whose size states its billed tier. */
	readonly tier?: string;
	/** What the provider does for each optional field the draft leaves out, where it says so. */
	readonly defaults?: readonly string[];
	/**
	 * With Images above 1: the set's order, each image's size selection and limit, the transfer
	 * bound per Save attempt, and that the provider may deliver fewer, with its refund where one
	 * is documented.
	 */
	readonly images?: readonly string[];
	readonly gallery: string;
	readonly access: string;
	/** An edit's: what Queue sends and who fetches it, the order and the reference limit. */
	readonly edit?: {
		readonly disclosure: readonly string[];
		readonly order: string;
		readonly limit: string;
		readonly fileLimits?: readonly string[];
		/** The guides' order caveat, on a row with a second-role input. */
		readonly guides?: string;
	};
};

/** A custom size's tier bounds as Review states them: "2K up to 4,194,304 pixels, otherwise 4K". */
function boundsText({ custom }: BilledTier) {
	const bounds = custom.upTo.map(
		([pixels, tier]) => `${tier} up to ${pixels.toLocaleString("en-US")} pixels`,
	);
	return `${bounds.join(", ")}, otherwise ${custom.above}`;
}

/**
 * The tier a size is billed at, from `billed-tier.ts`: `auto` and presets at their own tier or the
 * selected resolution, a custom size by its pixels (and the resolution if higher), an Ideogram
 * edit's `auto` as a maximum, and a disputed custom size as unknown.
 */
export function billedTierSentence(field: QueueField, options: Readonly<Record<string, unknown>>) {
	const rule = field.billedTier;
	const billed = rule && billedTierOf(field, options);
	if (!rule || !billed) return undefined;
	const size = String(options[field.wire]);
	if ("atMost" in billed)
		return `Poyo.ai prices auto from the source image's area: ${boundsText(rule)} (${billed.atMost} if Poyo.ai cannot read it), and never charges above its quote.`;
	if ("disputed" in billed)
		return `Poyo.ai's catalog bills ${size} at the ${rule.disputed?.resolution} tier and its docs at the ${billed.disputed} tier by its pixels, so the price is unknown.`;
	if (billed.from === "only" && typeof rule.auto === "object" && rule.auto.only)
		return `Poyo.ai bills auto with ${String(options[rule.auto.only.field])} at the ${billed.tier} tier.`;
	if (billed.from === "custom")
		return rule.custom.resolution === "higher"
			? `Poyo.ai bills ${size} at the ${billed.tier} tier: a custom size is billed by its total pixels, or at the selected resolution if that is higher.`
			: `Poyo.ai bills ${size} at the ${billed.tier} tier: ${boundsText(rule)}.`;
	// A fixed tier names auto; the selected resolution, or a preset's fixed tier, names this size.
	const fixedAuto = billed.from === "auto" && rule.auto !== "resolution";
	return `Poyo.ai bills ${fixedAuto ? "auto" : "this size"} at the ${billed.tier} tier.`;
}

/**
 * Everything a derived Review shows and binds besides the request and its price. Given the
 * draft's options, it also states the billed tier and each omitted optional field's default; given
 * its reference count, it names no set above a documented total of references and images.
 */
export function draftWording(
	guidance: ReviewGuidance,
	row: ReviewedRow,
	options: Readonly<Record<string, unknown>> = {},
	references = 0,
	localGif = false,
): DerivedWording {
	const tier = row.fields
		.map((field) => billedTierSentence(field, options))
		.find((sentence) => sentence !== undefined);
	const defaults = row.fields.flatMap((field) =>
		field.optional && field.omitted && !Object.hasOwn(options, field.wire)
			? [
					`${fieldLabel(field.wire).replace(/^./, (first) => first.toUpperCase())} left out: ${field.omitted}.`,
				]
			: [],
	);
	// Separate drafts share the projected notes. Append only to a fresh copy.
	const priceNotes = [...guidance.priceNotes];
	const positioned = row.key.operation === layerOperation;
	if (positioned)
		priceNotes.push(
			`The limit of ${options.max_images} includes the base image. Your balance must cover that many images. Poyo.ai may return fewer and charges for the images delivered plus the reference.`,
		);
	// The count the request sends, with a missing `n` at its default (T3).
	const withCount = withImages(row, options);
	const images = setLines(row, withCount, references);
	// A single Kling image uses the same 8K profile as its independent set (G13b).
	const single8k =
		withCount.n === 1 &&
		row.key.provider === "poyo" &&
		row.key.model === "kling-4.0-image" &&
		options.resolution === "8K"
			? `${klingSize(options, references, true)} `
			: "";
	// Only a rate that reads `n` estimates N images; a fixed per-request rate is unknown above 1.
	// The series' rate covers one tier only, so Review states its note beside a known quote.
	if (images && row.price?.count && !isKlingSet(row.key))
		priceNotes.push(`The estimate assumes all ${withCount.n} images are delivered.`);
	if (guidance.depositNote) priceNotes.push(guidance.depositNote);
	const grounding = options["metadata.grounding"];
	if (
		guidance.groundingNote &&
		typeof grounding === "string" &&
		grounding !== "none" &&
		row.fields.some(
			(field) => field.wire === "metadata.grounding" && field.values?.includes(grounding),
		)
	)
		priceNotes.push(guidance.groundingNote);
	const explicitPixels = row.fields.some(
		(field) => field.custom && canonicalSize(options[field.wire]),
	);
	const saveBound =
		row.saveBound?.mode === "pixels" && explicitPixels
			? `The model page limits a custom image to ${row.saveBound.maxPixels.toLocaleString("en-US")} pixels. `
			: "";
	const autoSize =
		guidance.autoSize ?? (options.size === "auto" ? guidance.autoMatch : undefined) ?? "";
	const promptNote =
		guidance.promptNote ??
		(options.disable_prompt_enhanced === true ? guidance.unenhancedNote : undefined);
	return {
		samePath: localGif && guidance.gifPath ? guidance.gifPath : guidance.samePath,
		d4: guidance.d4,
		...(promptNote && { promptNote }),
		...(guidance.d4Notes && { d4Notes: guidance.d4Notes }),
		...(priceNotes.length && { priceNotes }),
		...(guidance.priceConsent && { priceConsent: guidance.priceConsent }),
		...(tier && { tier }),
		...(defaults.length && { defaults }),
		...(images && { images }),
		gallery: single8k + (guidance.held8k ?? "") + saveBound + guidance.gallery,
		access: guidance.access,
		...(guidance.reference && {
			edit: {
				disclosure: editDisclosure(row.key.provider),
				order: guidance.reference.order + autoSize,
				limit: guidance.reference.limit,
				...(guidance.fileLimits && { fileLimits: guidance.fileLimits }),
				...(row.guides && { guides: guidesCaveat }),
			},
		}),
	};
}

/** The six presets' pixels, the same in both Ideogram 4.6 guides' "## Size" sections. */
const ideogramPresets: Readonly<Record<string, string>> = {
	"1:1": "512 × 512",
	"1:1 HD": "1024 × 1024",
	"4:3": "1024 × 768",
	"3:4": "768 × 1024",
	"16:9": "1024 × 576",
	"9:16": "576 × 1024",
};

type Options = Readonly<Record<string, unknown>>;

/** The Nano Banana 3 guides specify RGBA PNG for a sent transparent background. */
export function statedOutput(row: ReviewedRow, wire: Options) {
	const { provider, model, route, operation } = row.key;
	if (
		provider === "toapis" &&
		route === "POST /v1/images/generations" &&
		(model === "gemini-nano-banana-3" || model === "gemini-nano-banana-3-official") &&
		(operation === "text-to-image" || operation === "reference-image-edit") &&
		wire.background === "transparent" &&
		row.fields.some((field) => field.wire === "background" && field.values?.includes("transparent"))
	)
		return "png";
	return row.expected;
}

const kleinEdges: Readonly<Record<string, number>> = { "1K": 1024, "2K": 2048, "4K": 4096 };
/**
 * `flux-3-klein.md:59` (2026-12-11 re-pin, both modes): "For an aspect ratio,
 * `resolution` sets the long edge to 1024, 2048, or 4096 pixels. The short edge follows the
 * requested ratio and is rounded to the nearest multiple of 16." The resolution defaults to 1K.
 * `per-image-sets.fixture.ts` cites the 2026-12-08 capture at line 51.
 */
function kleinSize(options: Options) {
	const size = String(options.size ?? "1:1");
	const edge = kleinEdges[String(options.resolution ?? "1K")];
	const ratio = /^(\d+):(\d+)$/.exec(size);
	if (!edge || !ratio) return;
	const [across, down] = [Number(ratio[1]), Number(ratio[2])];
	const short = (part: number, whole: number) => Math.round((edge * part) / whole / 16) * 16;
	return across >= down ? `${edge} × ${short(down, across)}` : `${short(across, down)} × ${edge}`;
}

/**
 * `kling-4-0-image.md:58–62` (2026-12-11 re-pin): each tier's example output,
 * "2048×2048 at `1:1`", "5440×3072 at `16:9`" and "8192×8192 at `1:1`". Size defaults to `auto`
 * and resolution to 2K. Any other pair names its ratio and tier.
 * `kling-images.fixture.ts` cites the 2026-12-08 capture at lines 50–54.
 */
const klingExamples: Readonly<Record<string, string>> = {
	"2K 1:1": "2048 × 2048",
	"4K 16:9": "5440 × 3072",
	"8K 1:1": "8192 × 8192",
};
function klingSize(options: Options, references: number, single = false) {
	const size = String(options.size ?? "auto");
	const tier = String(options.resolution ?? "2K");
	const example = klingExamples[`${tier} ${size}`];
	if (example) return `Poyo.ai’s ${tier} example at ${size} is ${example}.`;
	// The pinned OpenAPI size description says auto uses the prompt and reference images.
	if (size === "auto") {
		const inputs = references ? "the prompt and reference images" : "the prompt";
		return `At ${tier}, Poyo.ai chooses the ratio automatically from ${inputs}.`;
	}
	return `${single ? "You selected" : "Each image uses"} ${size} at the ${tier} tier.`;
}

/** Only sizing rules that go beyond a tier, ratio or preset. */
function poyoSize(model: string, options: Options) {
	const size = String(options.size ?? "auto");
	switch (model) {
		// ideogram-v4-6.md:44–55 and ideogram-v4-6-edit.md:66–69 share presets but differ at auto.
		case "ideogram-v4.6":
			return size === "auto" ? "about 2K, which the model picks at auto" : ideogramPresets[size];
		case "ideogram-v4.6-edit":
			return size === "auto"
				? "the source image's geometry, which Poyo.ai keeps at auto"
				: ideogramPresets[size];
		case "ideogram-v4.5-edit":
			if (size === "auto") return "the source image's size, which Poyo.ai keeps at auto";
			return;
		case "flux-3-klein":
		case "flux-3-klein-edit":
			return kleinSize(options);
		// Both Wan OpenAPI inputs explicitly route image_urls to edit mode and default size to
		// 1024x1024 on that shared input (wan-image-sets.fixture.ts and derived-review.test.ts).
		case "wan-2.7-image":
		case "wan-2.7-image-pro":
			return "1024 × 1024, the default Poyo.ai documents when no size is sent";
	}
}

// ToAPIs Seedream's "Resolution reference sizes" at 16:9 by tier (`seedream-4.0.md:138–142`,
// `seedream-4.5.md:138–141`, `seedream-5.0.md:140–143`); at 1:1 each side is the tier × 1024.
const seedreamWide = "1K1280×720 2K2560×1440 4K5404×3040";
const seedream50Wide = "2K2848×1600 3K4096×2304";
const seedreamTiers: Record<string, string> = {
	"doubao-seedream-4-0": seedreamWide,
	"doubao-seedream-4-5": seedreamWide.slice(11),
	"doubao-seedream-5-0": seedream50Wide,
	"doubao-seedream-5-0-lite": seedream50Wide,
};

/** A ToAPIs Seedream size its page lists for the request's tier and ratio, or undefined. */
function seedreamListed(model: string, options: Options) {
	const tier = String(options["metadata.resolution"]);
	const wide = seedreamTiers[model]
		?.split(" ")
		.find((entry) => entry.startsWith(tier))
		?.slice(2);
	if (!wide) return;
	const side = 1024 * Number.parseInt(tier, 10);
	return options.size === "1:1"
		? `${side} × ${side}`
		: options.size === "16:9"
			? wide.replace("×", " × ")
			: undefined;
}

/** A selected tier, ratio or preset does not imply a particular pixel size (D2). */
function sizeLine(row: ReviewedRow, options: Options, provider: string, references: number) {
	const custom = canonicalSize(options.size);
	if (custom) return `Expected size of each image: ${custom.width} × ${custom.height}.`;
	const { model } = row.key;
	if (row.key.provider === "poyo") {
		if (model === "kling-4.0-image") return klingSize(options, references);
		const documented = poyoSize(model, options);
		if (documented) return `Expected size of each image: ${documented}.`;
	} else {
		const listed = seedreamListed(model, options);
		if (listed) return `Listed reference size of each image: ${listed}.`;
	}

	// H3 uses aspect_ratio even with size=auto. GPT sends size and a lowercase tier.
	const size = options.aspect_ratio ?? options.size;
	const resolution = options.resolution ?? options["metadata.resolution"];
	const tier = typeof resolution === "string" ? resolution.toUpperCase() : undefined;
	if (typeof size !== "string" && !tier) return `${provider} chooses the size of each image.`;
	if (typeof size !== "string" || /^\dK$/.test(size))
		return `Each image uses the ${size ?? tier} tier.`;
	const automatic =
		row.key.provider === "toapis" && options.aspect_ratio === undefined
			? "automatic sizing"
			: "an automatic ratio";
	const shape = size === "auto" ? automatic : size;
	return `Each image uses ${shape}${tier ? ` at the ${tier} tier` : ""}.`;
}

/**
 * Review's lines for Images above 1 on a row that offers it (multi-output image sets spec, "Price
 * and Review"), or undefined: independent images in delivery order, each image's size selection and
 * its saved limit, at most N × its byte limit per Save attempt, and a short delivery with its
 * refund. Save retries a failed download, so the bound is per attempt, not per job.
 */
export function setLines(
	row: ReviewedRow,
	options: Readonly<Record<string, unknown>>,
	references: number,
	originalMiB?: number,
) {
	const n = options.n;
	const field = imagesField(row);
	// Outside the field's range the field shows its error, and Review names no set.
	if (!field || typeof n !== "number" || !Number.isSafeInteger(n) || n < 2) return;
	if (field.max !== undefined && n > field.max) return;
	// So does a count above a documented total of references and images (`seedream-4.md:26`).
	const total = imageCountFor(row.key)?.total;
	if (total !== undefined && references + n > total) return;
	const each = originalMiB ?? statedMiB(row.key.provider, row.key.model, row.key.operation);
	const provider = row.key.provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	return [
		// `kling-4-0-image.md:66`: "An image series is returned in order." Its type is stated once. A
		// ToAPIs sequential set names no order, so delivery order is the one Siluet can verify (T3).
		`${
			isKlingSet(row.key)
				? `A series of ${n} panels, in order`
				: row.key.operation === "sequential-image-set"
					? `A series of ${n} images, in delivery order`
					: imageCountFor(row.key)?.order === "position"
						? `${n} independent images, each at its request position`
						: `${n} independent images, in delivery order`
		}. Gallery saves them as one set by position.`,
		sizeLine(row, options, provider, references),
		originalMiB
			? `Each Save attempt downloads at most ${n * each} MiB for the set. Save may retry a failed download.`
			: `Each image saves on its own within the Gallery limit. Each Save attempt downloads at most ${n * each} MiB for the set: ${n} × ${each} MiB. Save may retry a failed download.`,
		row.price?.count?.refunded || imageCountFor(row.key)?.refund === "undelivered"
			? `${provider} may deliver fewer than ${n} images, and refunds each image it does not deliver.`
			: imageCountFor(row.key)?.refund === "partial"
				? `${provider} may deliver fewer than ${n} images. It documents a partial refund when it generates fewer, but not the amount.`
				: `${provider} may deliver fewer than ${n} images. A refund for an image it does not deliver is not documented.`,
	];
}

/** Review's note for a refusal Poyo.ai confirmed for this key; it never blocks Queue. */
export const refusalNote = (refusedAt: number) =>
	`Poyo.ai refused this model for this key on ${new Date(refusedAt).toISOString().slice(0, 10)}.`;

/**
 * The values each field cannot take with the others chosen, under the row's combinations: listed
 * values, a custom-size matcher or `{any: true}`. `refusedBy()` asks whether one value is among them.
 */
export function refusedValues(row: ReviewedRow, options: Readonly<Record<string, unknown>>) {
	const refused: Record<string, ValueMatch[]> = {};
	for (const combination of row.combinations) {
		if (!combinationApplies(combination, options)) continue;
		for (const [wire, values] of Object.entries(combination.refuses))
			refused[wire] = [...new Set([...(refused[wire] ?? []), ...values])];
	}
	return refused;
}

/**
 * The hint under a Queue that cannot queue yet: which confirmation is missing (R3.3). With neither
 * missing it keeps the shipped cost hint.
 */
export function queueHint(missing: { readonly acknowledgement: boolean; readonly cost: boolean }) {
	if (missing.acknowledgement && missing.cost)
		return "Confirm that filtering is up to Poyo.ai and the unknown cost before queuing.";
	if (missing.acknowledgement) return "Confirm that filtering is up to Poyo.ai before queuing.";
	return "Confirm the unknown cost before queuing.";
}
