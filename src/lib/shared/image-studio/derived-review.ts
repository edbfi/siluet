import { layerOperation } from "../gallery/positioned-layers";
import { grouped } from "../text";
// What a derived Poyo.ai image Review states and binds (catalog engine spec, "Families and
// admission", "Gallery size limits" and condition 5). Review shows each part, and the Review
// terms bind them, so a change to any of them makes an unclaimed Review stale.

import { isKlingImageEdit, isKlingNamed, isKlingSet } from "../gallery/kling-image-set";
import {
	galleryMegapixels,
	largeStatedPixels,
	type StatedPixels,
	statedPixels,
} from "../gallery/limits";
import { billedTierOf } from "../media-catalog/billed-tier";
import { combinationApplies } from "../media-catalog/combination";
import { d4Wording } from "../media-catalog/filtering";
import { geminiOutput } from "../media-catalog/gemini-output";
import { geminiSafety } from "../media-catalog/gemini-safety";
import { geminiThinking } from "../media-catalog/gemini-thinking";
import {
	imageRepresentatives,
	imageReviewRepresentatives,
	multipleOutputsClass,
} from "../media-catalog/image-verified";
import { isToapisMuseImage2, musePixelTier } from "../media-catalog/muse";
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
import { seedreamSearchWire } from "../media-catalog/seedream-search";
import { setGuidance, setLines, sizeKey } from "./set-review";

/** A row as Review reads it: an image row ships without its contract digest. */
export type ReviewedRow = Omit<ReadQueueRow, "contract">;
type GuidanceRow = Pick<
	ReviewedRow,
	| "key"
	| "fields"
	| "page"
	| "references"
	| "guides"
	| "d4"
	| "accountRegion"
	| "price"
	| "saveBound"
>;

import { canonicalSize } from "../media-catalog/custom-size";
import type { BilledTier } from "../media-catalog/schema";
import { nanoStandardOperation } from "../media-catalog/toapis-nano";
import { toapisPriceScope } from "../pricing/toapis-estimate";
import {
	toapisGroundingDepositQueries,
	toapisGroundingUsdPerQuery,
} from "../pricing/toapis-grounding-rate";
import { localGifClass, offersBriaGif } from "./bria-gif";
import {
	fieldLabel,
	isThinkingField,
	optionalHelp,
	referenceFileByteLimit,
	withImages,
} from "./derived";
import { editDisclosure } from "./edit-disclosure";
import { isQwenWebpKey, localWebpClass } from "./local-webp";
import { colorPreference, isRecraftRaster, parseColor } from "./recraft-colors";
import { isLocalizedKey } from "./references";
import type { ImageReviewGuidance } from "./review-guidance";
import { seedreamEligibilityNote } from "./seedream-options";

export const poyoSchemaSentence = (revision: string, publishedAt: string) =>
	`Options from Poyo.ai's schema dated ${publishedAt.slice(0, 10)} (${revision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived Review of an untested row. */
export const poyoSamePathSentence = (schemaSentence: string) =>
	`Same request path as verified Seedream 5.5 on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** A ToAPIs row's family sentence: options from its page, named by date and digest (G10a). */
function toapisPage(row: GuidanceRow) {
	if (!row.page) throw new Error(`ToAPIs ${row.key.model} has no page.`);
	const page = offersThinking(row) ? row.key.model : "model";
	return `Options from ToAPIs' ${page} page read ${row.page.accessed} (${row.page.sha256.slice(0, 7)}).`;
}

const offersThinking = (row: GuidanceRow) =>
	row.fields.some(({ wire }) => wire === geminiThinking.level);

function toapisSamePath(row: GuidanceRow) {
	const page = toapisPage(row);
	const set = row.key.operation === "sequential-image-set";
	if (set && row.key.model === "doubao-seedream-5-0")
		return `${page} This sequential set is fixture-verified on ToAPIs.`;
	const path = set
		? "doubao-seedream-5-0's fixture-verified sequential set"
		: "verified minimax-h3-image";
	const sampling = row.fields.some(({ wire }) => wire === "metadata.temperature");
	const evidence = row.fields.some(({ wire }) => wire === geminiOutput.mime)
		? `Siluet verified output${offersThinking(row) ? ", thinking" : ""} and safety settings${sampling ? ", plus Temperature and Top P," : ""} offline with recording-provider fixtures on ${imageRepresentatives.geminiSampling.key.model} text-to-image. This operation follows the same contract and was not tested individually. ToAPIs acceptance is unverified.`
		: row.fields.some(({ wire }) => wire === promptOptimizationWire)
			? "Prompt optimization was verified with recording-provider fixtures on doubao-seedream-5-0 text-to-image. This operation was not tested individually."
			: "This model was not tested individually.";
	return `${page} Same request path as ${path} on ToAPIs. ${evidence}`;
}

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: GuidanceRow, schemaSentence: string, localGif: boolean) {
	const verified = imageReviewRepresentatives.find(({ key }) => sameQueueKey(key, row.key));
	if (!verified) return null;
	if (isLocalizedKey(row.key))
		return `Localized mask edits were verified offline using Poyo.ai recording fixtures. ${schemaSentence}`;
	// Keep existing signed wording for other inputs to the same operation.
	const classes = verified.classes.filter((name) =>
		localGif ? name === localGifClass : name !== localGifClass,
	);
	if (!classes.length) return null;
	// An input class names what it qualifies itself; an option class reads "… options".
	if (isKlingImageEdit(row.key))
		return row.references?.elements
			? `Kling Image 4.0 edits with elements were verified offline on Poyo.ai. ${schemaSentence}`
			: null;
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
		if (row.fields.some(({ wire }) => wire === geminiOutput.mime))
			return `${row.key.model} is verified offline for ${named}${offersThinking(row) ? ", including thinking and safety settings," : ""} on text-to-image${method}. ${toapisPage(row)} ToAPIs acceptance is unverified.`;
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
	if (row.key.operation === "image-translation")
		return `Poyo.ai does not specify output dimensions or format. ${galleryStatement} Gallery accepts PNG, JPEG or still WebP up to 80 MiB and 16,384 pixels per edge. Poyo.ai may still charge for a result Gallery cannot save.`;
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
	if (provider === "poyo" && references.base)
		return "The first image is the base. Refer to the images as image 1, image 2 and so on. Poyo.ai does not say whether the order of the other images matters.";
	const name = provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	return "promised" in references.order
		? provider === "toapis"
			? "ToAPIs uses the references in this order. Refer to them as @image_1, @image_2 and so on."
			: "Poyo.ai uses the references in this order."
		: `Siluet sends the ${references.max ? "references" : "views"} in this order. ${name} does not say whether order matters for this model.`;
};

const translationInput =
	"For public HTTP or HTTPS links, Poyo.ai accepts JPEG, PNG, GIF, WebP or BMP up to 50 MB. Siluet does not check the linked file.";

/** How many references the row takes, and where Siluet's cap stops short of the documented one. */
function referenceLimitSentence(
	{ min, max, documentedMax }: QueueReferences,
	provider: "toapis" | "poyo" = "poyo",
) {
	const name = provider === "toapis" ? "ToAPIs" : "Poyo.ai";
	if (documentedMax === null)
		return `${name} does not document how many references this model accepts. Siluet sends ${min}–${max}.`;
	if (documentedMax > max)
		return `${name} documents up to ${documentedMax} references for this model. Siluet sends at most ${max}.`;
	if (min === 0) return `This model takes up to ${max} references, or none.`;
	return min === max
		? `This model takes exactly ${min} reference${min === 1 ? "" : "s"}.`
		: `This model takes ${min}–${max} references.`;
}

export function referenceRequirement({ min, max }: { min: number; max: number }) {
	const offline = "Other formats stay available for offline Review.";
	// Optional references: Queue requires none, so it states what it takes.
	if (!min)
		return max === 1
			? `Queue takes one optional reference, a public image URL or a local JPEG or PNG file. ${offline}`
			: `Queue takes up to ${max} references, each a public image URL or a local JPEG or PNG file. ${offline}`;
	const range = min === max ? `${max}` : `${min}–${max}`;
	return `Queue requires ${range} public image ${max === 1 ? "URL or local JPEG or PNG file" : "URLs or local JPEG and PNG files"}. ${offline}`;
}

const elementsAloneCaveat =
	"Siluet infers that elements work here without an ordinary image. Poyo.ai calls this model “Prompt-only”, so it could ignore them and still charge.";

const namedElementRules = (alone: boolean) =>
	`Elements are optional. Each shows one character or object: a frontal view and up to 3 other angles. Use up to 7 elements${alone ? "" : ", and up to 10 images and elements combined"}. Name one in the prompt as @Element1. Check the tags after moving or removing elements. Siluet leaves your prompt unchanged. Attach at most 10 local files in total.`;

/**
 * What a request with elements adds on Kling O1 and O3, edits and text. Poyo.ai states no counts or file
 * limits there, so each sentence names its source. A plain edit shows and signs none of it.
 */
function namedElementGuidance(model: string, schemaSentence: string) {
	const o1 = model === "kling-o1-image-edit";
	const alone = model === "kling-o3-image";
	return {
		path: `Kling Image 4.0 edits with elements were verified offline on Poyo.ai. This model takes elements in another format and was not tested individually. ${schemaSentence}`,
		limit: `${alone ? elementsAloneCaveat : ""} Poyo.ai does not state how many elements or views this model accepts. Siluet allows up to 7 elements, 1–4 views each${alone ? "" : ", and 10 images and elements combined"}.${o1 ? " Kling asks for at least one other angle of each element." : ""}`,
		fileLimits: [
			`${o1 ? "Kling" : "fal.ai, another host of this model,"} limits each image to 10 MB, at least 300 pixels per side and a width-to-height ratio from 0.4 to 2.5. Poyo.ai states no limits. Siluet does not check linked images.`,
		],
		price: "Poyo.ai lists no extra charge for elements.",
	};
}

/** The browser fills in the local preparation setting and keeps the selected slots live. */
function referenceHelp({ key, guides }: GuidanceRow, { min, max }: QueueReferences) {
	const range = min === max ? max : min ? `${min}–${max}` : `up to ${max}`;
	const files = offersBriaGif(key)
		? "local JPEG, PNG, still WebP or single-frame GIF files (WebP and GIF up to 10 MB)"
		: "local JPEG and PNG files";

	return {
		intro: `Queue supports ${range} ${max === 1 ? "reference" : "references in order"}: public image URLs or ${files}`,
		requirement: referenceRequirement({ min, max }),
		...(isQwenWebpKey(key) && {
			webp: "A local still WebP up to 10 MB and 384–3,072 pixels per side can be the sole reference.",
		}),
		...(guides && {
			sourceIntro: `Queue edits ${max === 1 ? "one source image" : `${min}–${max} source images`}: a public image URL or a local JPEG or PNG file`,
			guideHelp: `${guides.role ? `${guides.role}. ` : ""}Public image URLs or local JPEG and PNG files, which count toward the 10 files Poyo.ai uploads in one request. ${guidesCaveat}`,
		}),
	};
}

/** Limits from the model page also apply to linked references. */
function referenceFileStatements(file: NonNullable<QueueReferences["file"]>, provider: string) {
	const { maxBytes, minSide, maxSide, maxPixels, maxAspect } = file;
	const limits: string[] = [];
	if (maxBytes !== undefined) limits.push(`up to ${grouped(maxBytes / 1_000_000)} MB per image`);
	if (minSide !== undefined && maxSide !== undefined)
		limits.push(`${grouped(minSide)}–${grouped(maxSide)} pixels per side`);
	else if (minSide !== undefined) limits.push(`at least ${grouped(minSide)} pixels per side`);
	else if (maxSide !== undefined) limits.push(`up to ${grouped(maxSide)} pixels per side`);
	if (maxPixels !== undefined) limits.push(`up to ${grouped(maxPixels)} pixels total`);
	if (maxAspect !== undefined)
		limits.push(`a long-to-short side ratio up to ${grouped(maxAspect)}:1`);
	return limits.length
		? [
				`${provider} reference limits are ${new Intl.ListFormat("en-US").format(limits)}.`,
				"Siluet checks prepared local files. Check linked images against these limits before queuing.",
			]
		: undefined;
}

function searchGuidance({ operation }: GuidanceRow["key"]) {
	const mode = operation === "reference-image-edit" ? "edits" : "image sets";
	const note = (inputs: string) =>
		operation === "text-to-image"
			? ""
			: ` ToAPIs shows web search only for doubao-seedream-5-0 text-to-image. Search for ${mode} is unverified. ToAPIs may use ${inputs} to form queries. It does not document who receives them or how long they are kept.`;
	return {
		price:
			"You requested web search. ToAPIs does not document the price, how many searches it will run or whether it will include citations.",
		withReferences: note("your prompt and references, including any uploaded files,"),
		withoutReferences: note("your prompt"),
	};
}

/**
 * Render fixed terms and selectable notes once for the offline composer.
 * The server derives them independently from the pinned row when signing and claiming.
 */
export function reviewGuidanceForSchema(schemaSentence: string, row: GuidanceRow) {
	const toapis = row.key.provider === "toapis";
	const colors = isRecraftRaster(row.key) && row.fields.some((field) => field.kind === "color");
	const samePath = colors
		? `Standard (recraft-v4.1) is verified offline on Poyo.ai for preferred palette and background colors. ${schemaSentence}${row.key.model === "recraft-v4.1" ? "" : ` ${row.key.model} uses the same contract. This model was not tested individually.`}`
		: row.key.operation === layerOperation
			? `This request uses Seedream 5.5 Layer Decomposition. ${schemaSentence}`
			: (verifiedSentence(row, schemaSentence, false) ??
				(toapis ? toapisSamePath(row) : poyoSamePathSentence(schemaSentence)));
	const budget = row.fields.find(({ wire }) => wire === geminiThinking.budget);
	const levelHint =
		row.key.model === "gemini-3-pro-image-official"
			? " Gemini 3 Pro primarily uses LOW and HIGH."
			: row.key.model === "gemini-3.1-flash-image-official"
				? " Siluet offers only MINIMAL and HIGH for Gemini 3.1 Flash."
				: "";
	const gifPath = verifiedSentence(row, schemaSentence, true);
	// On Poyo.ai, FLUX and Muse show the same input limits beside the slots and in signed Review.
	const museTags =
		row.key.model === "muse-image-2" && row.references && "promised" in row.references.order;
	const linked = !toapis && (row.references?.base || museTags) ? row.references?.file : undefined;
	const fileLimits =
		toapis && museTags
			? [
					`ToAPIs accepts prepared uploads up to ${referenceFileByteLimit("toapis") / 1_000_000} MB each. Siluet does not check linked images. ToAPIs gives no file limits for this model.`,
				]
			: row.references?.file && !linked
				? referenceFileStatements(row.references.file, toapis ? "ToAPIs" : "Poyo.ai")
				: undefined;
	const priceNotes = toapis ? toapisPriceScope(row.key.model) : [];
	const localized = isLocalizedKey(row.key);
	// O3 text takes elements without any ordinary image.
	const alone = row.references?.max === 0;
	if (localized)
		priceNotes.push(
			"At very_low quality, Poyo.ai limits output to 4,194,304 pixels and may refuse larger sources. It lists no separate fee for the mask or guides.",
		);
	const museImage2 = isToapisMuseImage2(row.key);
	if (museImage2)
		priceNotes.push(
			"ToAPIs charges per generated image and resolution tier, with no extra fee for input images. Exact dimensions for each tier and ratio are unspecified. If the reply is lost, ToAPIs may still charge you and Siluet cannot track the task.",
		);
	if (isKlingImageEdit(row.key) && row.references?.elements)
		priceNotes.push(
			"Poyo.ai expects PNG output. Each ordinary image and each element adds one credit per request, regardless of the number of views.",
		);
	const translation = row.key.operation === "image-translation";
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
	const grounding = row.fields.find(({ wire }) => wire === "metadata.grounding");
	let groundingNote: string | undefined;
	if (nanoBanana3 && grounding)
		groundingNote =
			"On Standard, ToAPIs adds no surcharge for search and returns no citation links.";
	else if (toapis && grounding) {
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
		samePath: budget ? samePath + levelHint : samePath,
		...(budget?.max !== undefined && {
			thinking: {
				max: budget.max,
				omitted: "The model chooses how much to think. ToAPIs states no exact default.",
			},
		}),
		...(row.fields.some(({ wire }) => wire === geminiSafety[0].threshold) && {
			safetyNote:
				"ToAPIs does not document the defaults, how these settings interact with disable_nsfw or whether they affect the price.",
		}),
		...(row.fields.some(({ wire }) => wire === geminiOutput.mime) && {
			jpegDefault: "JPEG quality left out: model default undocumented.",
		}),
		...(row.fields.some(({ wire }) => wire === seedreamSearchWire) && {
			search: searchGuidance(row.key),
		}),
		...(row.key.operation === layerOperation && {
			layerNote:
				"includes the base image. Your balance must cover that many images. Poyo.ai may return fewer and charges for the images delivered plus the reference.",
		}),
		...(colors && { colorPreference }),
		...(row.references && {
			reference: localized
				? {
						disclosure: [
							"Poyo.ai receives each full link, including any query parameters. Keep the source, mask and guides reachable without cookies or extra headers.",
						],
						intro:
							"Use distinct public links for one source image, one mask and up to three guides.",
						requirement: "Add a source image and a mask using distinct public links.",
						sourceIntro: "Use a public link for the source and another for the mask.",
						guideHelp: "Add up to three public image links to guide style or content.",
						order:
							"Match the mask to the source dimensions. Include both black for areas to change and white for areas to keep. Siluet cannot inspect linked pixels.",
						limit:
							"Poyo.ai keeps the source dimensions. With a large mask, Poyo.ai may edit the whole image. The cutoff and how grey or alpha values affect edits are unknown.",
					}
				: {
						...referenceHelp(row, row.references),
						disclosure: editDisclosure(row.key.provider),
						// For translation, draftWording supplies the selected languages in place of input order.
						order: translation
							? ""
							: museTags
								? `Use @Image1 through @Image${row.references.max} in the order shown. The tags are case-sensitive. Check them after moving or removing images. Siluet leaves your prompt unchanged.`
								: orderSentence(row.references, row.key.provider),
						limit:
							referenceLimitSentence(row.references, row.key.provider) +
							(linked?.maxBytes
								? ` For public links, use JPEG, PNG or WebP up to ${linked.maxBytes / 1_000_000} MB each. Siluet does not check linked images. Prepared local JPEG or PNG files can be up to ${referenceFileByteLimit("poyo", row.references) / 1_000_000} MB each.`
								: "") +
							(linked?.minSide
								? ` Every image needs at least ${linked.minSide} pixels per side.`
								: "") +
							(translation ? ` ${translationInput}` : ""),
						...(row.references.elements && {
							elementRules: isKlingNamed(row.key)
								? alone
									? elementsAloneCaveat
									: namedElementRules(false)
								: " Use @Image1 and @Element1 in the prompt to identify a reference or a character or object. Check the tags after moving or removing images. Siluet leaves your prompt unchanged. Use up to 10 images and elements combined. Use up to 7 elements with 2–4 views each, frontal view first. Each ordinary image and each view uses one of 31 positions. Attach at most 10 local files in total. Poyo.ai uploads are publicly accessible and deleted after 72 hours.",
							elementHelp: `Add a frontal view and ${isKlingNamed(row.key) ? "up to 3" : "1–3"} other angles of the same subject.`,
						}),
						...(alone && {
							// The rules come first. The caveat then takes the rules' own paragraph.
							intro: `${namedElementRules(true)} Queue takes element views as public image URLs or local JPEG and PNG files`,
							requirement:
								"Queue takes public image URLs or local JPEG and PNG files. Other formats stay available for offline Review.",
							limit: "",
						}),
					},
		}),
		gallery: gallerySentence(row) + delivery,
		access: toapis ? toapisAccessNote + personGenerationNote : poyoAccessNote,
		d4: d4Wording(row.key.provider, row.d4) ?? [],
		priceNotes,
		...(museImage2 && {
			museSizeNote: "With Auto, ToAPIs may choose the shape even with references.",
		}),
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
		...(groundingNote && {
			groundingNote,
			groundingChoices:
				grounding?.values?.filter((value) => typeof value === "string" && value !== "none") ?? [],
		}),
		...(officialText && {
			depositNote:
				"ToAPIs reserves a deposit at submission and settles the charge based on actual token usage.",
		}),
		...(followsAuto &&
			!nanoBanana3 && { autoSize: " With Auto size, the first reference sets the shape." }),
		...(followsAuto &&
			nanoBanana3 && { autoMatch: " ToAPIs offers automatic aspect ratio matching at Auto size." }),
		...setGuidance(row),
		...fieldGuidance(row.fields),
		...(row.saveBound?.mode === "pixels" && {
			pixelLimit: `The model page limits a custom image to ${grouped(row.saveBound.maxPixels)} pixels. `,
		}),
		...(gifPath && { gifPath }),
		...(series &&
			row.references?.elements && {
				elementPath: `Kling Image 4.0 edits with elements were verified offline on Poyo.ai. Support for combining elements with an ordered series is inferred from separate examples. Elements require at least one ordinary image. ${schemaSentence}`,
			}),
		...(isKlingNamed(row.key) &&
			row.references?.elements && {
				elements: namedElementGuidance(row.key.model, schemaSentence),
			}),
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
	/** Optional field defaults and explicit sampling values. */
	readonly defaults?: readonly string[];
	readonly thinking?: string;
	readonly safety?: string;
	readonly output?: { readonly mime: string; readonly quality?: string };
	readonly colorNote?: string;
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
	const bounds = custom.upTo.map(([pixels, tier]) => `${tier} up to ${grouped(pixels)} pixels`);
	return `${bounds.join(", ")}, otherwise ${custom.above}`;
}

/** Each wire carries its own static tier terms and omission wording, in field order. */
function fieldGuidance(fields: readonly QueueField[]) {
	const defaults = fields.flatMap((field) => {
		if (!field.optional || !field.omitted) return [];
		const label = fieldLabel(field.wire).replace(/^./, (first) => first.toUpperCase());
		return [
			{
				wire: field.wire,
				...(field.kind === "number" && { sent: label }),
				note: `${label} left out: ${field.omitted}.`,
			},
		];
	});
	const tiers: Record<string, { custom: string; atMost?: string }> = {};
	for (const { wire, billedTier: rule } of fields) {
		if (!rule) continue;
		const bounds = boundsText(rule);
		const custom =
			rule.custom.resolution === "higher"
				? "a custom size is billed by its total pixels, or at the selected resolution if that is higher"
				: bounds;
		tiers[wire] = {
			custom,
			...(typeof rule.auto === "object" && {
				atMost: `Poyo.ai prices auto from the source image's area: ${bounds} (${rule.auto.atMost} if Poyo.ai cannot read it), and never charges above its quote.`,
			}),
		};
	}
	return {
		help: Object.fromEntries(
			fields
				.filter((field) => field.optional || field.kind === "free-text")
				.map((field) => [field.wire, optionalHelp(field)]),
		),
		...(defaults.length && { defaults }),
		...(Object.keys(tiers).length && { tiers }),
	};
}

/**
 * The tier a size is billed at, from `billed-tier.ts`: `auto` and presets at their own tier or the
 * selected resolution, a custom size by its pixels (and the resolution if higher), an Ideogram
 * edit's `auto` as a maximum, and a disputed custom size as unknown.
 */
function billedTierSentence(field: QueueField, options: Options, guidance: ReviewGuidance) {
	const rule = field.billedTier;
	const billed = rule && billedTierOf(field, options);
	if (!rule || !billed) return undefined;
	const size = String(options[field.wire]);
	const notes = guidance.tiers?.[field.wire];
	if (!notes) throw new Error("Missing billing guidance.");
	if ("atMost" in billed) return notes.atMost;
	if ("disputed" in billed)
		return `Poyo.ai's catalog bills ${size} at the ${rule.disputed?.resolution} tier and its docs at the ${billed.disputed} tier by its pixels, so the price is unknown.`;
	if (billed.from === "only" && typeof rule.auto === "object" && rule.auto.only)
		return `Poyo.ai bills auto with ${String(options[rule.auto.only.field])} at the ${billed.tier} tier.`;
	if (billed.from === "custom")
		return `Poyo.ai bills ${size} at the ${billed.tier} tier: ${notes.custom}.`;
	// A fixed tier names auto; the selected resolution, or a preset's fixed tier, names this size.
	const fixedAuto = billed.from === "auto" && rule.auto !== "resolution";
	return `Poyo.ai bills ${fixedAuto ? "auto" : "this size"} at the ${billed.tier} tier.`;
}

const displayLanguage = new Intl.DisplayNames("en", { type: "language" });
export function languageLabel(value: unknown) {
	return value === "auto" ? "Detect automatically" : displayLanguage.of(String(value));
}

function safetySummary(options: Options, note: string) {
	const lines = geminiSafety.map(({ label, threshold, method }) => {
		const value = options[threshold];
		const choice =
			value === undefined
				? "provider default"
				: `${value}, method ${options[method] ?? "provider default"}`;
		return `${label} — ${choice}.`;
	});
	if (geminiSafety.every(({ threshold }) => options[threshold] === undefined))
		lines.unshift("No safety settings sent.");
	lines.push(note);
	return lines.join(" ");
}

/** An unfinished budget is neither a token count nor a request for the default. */
function thinkingLine(rule: ReviewGuidance["thinking"], options: Options) {
	if (!rule) return;
	const level = options[geminiThinking.level];
	if (typeof level === "string") return `Thinking level set to ${level}.`;
	const budget = options[geminiThinking.budget];
	if (budget === undefined) return rule.omitted;
	if (typeof budget === "number" && Number.isInteger(budget) && budget >= 0 && budget <= rule.max)
		return `Legacy thinking budget set to ${budget} token${budget === 1 ? "" : "s"}.`;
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
	elementViews?: readonly number[],
): DerivedWording {
	const tier = row.fields
		.map((field) => billedTierSentence(field, options, guidance))
		.find((sentence) => sentence !== undefined);
	const defaults = guidance.defaults?.flatMap(({ wire, note, sent }) => {
		if (!Object.hasOwn(options, wire)) return [note];
		return sent && typeof options[wire] === "number" ? [`${sent} set to ${options[wire]}.`] : [];
	});
	const thinking = thinkingLine(guidance.thinking, options);
	const safety = guidance.safetyNote && safetySummary(options, guidance.safetyNote);
	const mime = options[geminiOutput.mime];
	const quality = options[geminiOutput.quality];
	const output =
		typeof mime === "string" && guidance.jpegDefault
			? {
					mime,
					...(mime === "image/jpeg" && {
						quality:
							quality === undefined ? guidance.jpegDefault : `JPEG quality set to ${quality}.`,
					}),
				}
			: undefined;
	// Separate drafts share the projected notes. Append only to a fresh copy.
	const priceNotes = [...guidance.priceNotes];
	if (guidance.museSizeNote && options.size) {
		const tier = musePixelTier(options.size) ?? options.resolution;
		const size = options.size === "auto" ? "Auto" : options.size;
		if (tier) priceNotes.push(`Requested size ${size}. Billing tier ${tier}.`);
		if (options.size === "auto") priceNotes.push(guidance.museSizeNote);
	}
	if (guidance.layerNote)
		priceNotes.push(`The limit of ${options.max_images} ${guidance.layerNote}`);
	const colors = row.fields.flatMap(({ wire, kind }) => {
		if (kind !== "color") return [];
		const color = parseColor(wire, options[wire]).value;
		return color ? [`${fieldLabel(wire)}: ${color}`] : [];
	});
	// The count the request sends, with a missing `n` at its default (T3).
	const withCount = withImages(row, options, guidance.imageCount);
	const { images, estimate } = setLines(row, withCount, references, guidance);
	// A single Kling image uses the same 8K profile as its independent set (G13b).
	const key = sizeKey(options);
	const size = withCount.n === 1 && guidance.singleSizes?.[key];
	const singleSize = size ? `${(references && guidance.autoWithReferences?.[key]) || size} ` : "";
	if (estimate) priceNotes.push(estimate);
	if (guidance.depositNote) priceNotes.push(guidance.depositNote);
	const named = elementViews?.length ? guidance.elements : undefined;
	if (named) priceNotes.push(named.price);
	let samePath = named?.path ?? guidance.samePath;
	if (guidance.search && options[seedreamSearchWire] === "web_search") {
		priceNotes.push(guidance.search.price);
		samePath += references ? guidance.search.withReferences : guidance.search.withoutReferences;
	}
	const grounding = options["metadata.grounding"];
	if (
		guidance.groundingNote &&
		typeof grounding === "string" &&
		guidance.groundingChoices?.includes(grounding)
	)
		priceNotes.push(guidance.groundingNote);
	const explicitPixels = row.fields.some(
		(field) => field.custom && canonicalSize(options[field.wire]),
	);
	const saveBound = explicitPixels ? (guidance.pixelLimit ?? "") : "";
	const autoSize =
		guidance.autoSize ?? (options.size === "auto" ? guidance.autoMatch : undefined) ?? "";
	const promptNote =
		guidance.promptNote ??
		(options.disable_prompt_enhanced === true ? guidance.unenhancedNote : undefined);
	return {
		samePath:
			elementViews?.length && guidance.elementPath
				? guidance.elementPath
				: localGif && guidance.gifPath
					? guidance.gifPath
					: samePath,
		d4: guidance.d4,
		...(promptNote && { promptNote }),
		...(guidance.d4Notes && { d4Notes: guidance.d4Notes }),
		...(priceNotes.length && { priceNotes }),
		...(guidance.priceConsent && { priceConsent: guidance.priceConsent }),
		...(tier && { tier }),
		...(defaults?.length && { defaults }),
		...(output && { output }),
		...(thinking && { thinking }),
		...(safety && { safety }),
		...(colors.length && { colorNote: `${colors.join(" · ")}. ${guidance.colorPreference}` }),
		...(images && { images }),
		gallery: singleSize + (guidance.held8k ?? "") + saveBound + guidance.gallery,
		access: guidance.access,
		// Plain O3 text sends no media, so it binds none of this.
		...(guidance.reference &&
			(named || row.references?.max !== 0) && {
				edit: {
					disclosure: guidance.reference.disclosure,
					order:
						row.key.operation === "image-translation"
							? `Source language: ${languageLabel(options.source_language ?? "auto")}. Target language: ${options.target_language ? languageLabel(options.target_language) : "choose a language"}.`
							: guidance.reference.order + autoSize,
					// Kling Image 4.0 signs its rules on every edit, O1 and O3 only with elements.
					limit:
						guidance.reference.limit +
						((guidance.elements ? named?.limit : guidance.reference.elementRules) ?? ""),
					...((named ?? guidance).fileLimits && { fileLimits: (named ?? guidance).fileLimits }),
					...(row.guides && { guides: guidesCaveat }),
				},
			}),
	};
}

type Options = Readonly<Record<string, unknown>>;

/** The Nano Banana 3 Official guide specifies RGBA PNG for a sent transparent background. */
export function statedOutput(row: ReviewedRow, wire: Options) {
	if (isKlingImageEdit(row.key)) return "png";
	const { provider, model, route, operation } = row.key;
	if (
		provider === "toapis" &&
		route === "POST /v1/images/generations" &&
		model === "gemini-nano-banana-3-official" &&
		(operation === "text-to-image" || operation === "reference-image-edit") &&
		wire.background === "transparent" &&
		row.fields.some((field) => field.wire === "background" && field.values?.includes("transparent"))
	)
		return "png";
	return row.expected;
}

/** Review's note for a refusal Poyo.ai confirmed for this key; it never blocks Queue. */
export const refusalNote = (refusedAt: number) =>
	`Poyo.ai refused this model for this key on ${new Date(refusedAt).toISOString().slice(0, 10)}.`;

/**
 * The values to disable with the other choices, under the row's combinations: listed
 * values, a custom-size matcher or `{any: true}`. `refusedBy()` asks whether one value is among them.
 */
export function refusedValues(row: ReviewedRow, options: Readonly<Record<string, unknown>>) {
	const refused: Record<string, ValueMatch[]> = {};
	for (const combination of row.combinations) {
		if (!combinationApplies(combination, options)) continue;
		for (const [wire, values] of Object.entries(combination.refuses)) {
			// Either thinking control can replace its peer through chooseOption.
			if (isThinkingField(wire)) continue;
			refused[wire] = [...new Set([...(refused[wire] ?? []), ...values])];
		}
	}
	return refused;
}

/**
 * The hint under a Queue that cannot queue yet: which confirmation is missing (R3.3). With neither
 * missing it keeps the shipped cost hint.
 */
export function queueHint(
	missing: { readonly acknowledgement: boolean; readonly cost: boolean },
	copy: ImageReviewGuidance["confirm"],
) {
	if (missing.acknowledgement && missing.cost) return copy.both;
	return missing.acknowledgement ? copy.acknowledgement : copy.cost;
}
