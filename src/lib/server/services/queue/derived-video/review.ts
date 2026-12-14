// What a derived video Review states and binds (catalog engine spec, "Families and
// admission", condition 5 and D6). Review shows each part, and the Review terms bind them, so a
// change to any of them makes an unclaimed Review stale.

import { orderSentence } from "../../../../shared/image-studio/derived-review";
import { seedreamEligibilityNote } from "../../../../shared/image-studio/seedream-options";
import { videoVerifiedOperations } from "../../../../shared/media-catalog/derived-verified";
import { d4Wording } from "../../../../shared/media-catalog/filtering";
import { happyWanFrame, isHappyWanKey } from "../../../../shared/media-catalog/happywan";
import { isMuseKey, museCombinedMiB } from "../../../../shared/media-catalog/muse";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { poyoAccessNote, toapisAccessNote } from "../../../../shared/media-catalog/review-evidence";
import {
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../../shared/media-catalog/video-queue";
import { isMiniTextVideo } from "../../../../shared/video-studio/derived-video";
import { labelFrameLimits, videoByteLimit } from "../../../../shared/video-studio/frame-limits";
import { frameAt, statedShape } from "../../../../shared/video-studio/frame-shape";
import { hintSentence } from "../../../../shared/video-studio/poyo-references";
import { saveAllowanceSeconds, saveDisclosure } from "../../../../shared/video-studio/save-profile";
import {
	seedanceImageAudioPromptHint,
	seedanceReferenceKind,
} from "../../../../shared/video-studio/seedance-references";
import {
	assetReviewDisclosure,
	fallbackPriceDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../../shared/video-studio/seedance-review";
import { toapisWanFrame } from "../../../../shared/video-studio/wan-frames";
import {
	wanClipLimits,
	wanGuidance,
	wanGuidanceModel,
	wanIntentWarning,
} from "../../../../shared/video-studio/wan-guidance";
import { explicitRatios } from "../../../providers/poyo/catalog/frames/explicit-ratios";
import {
	firstFrameBasis,
	firstFrameFramingFor,
	firstFrameShape,
} from "../../../providers/poyo/catalog/frames/first-frame";
import { followingRecord } from "../../../providers/poyo/catalog/frames/input-following";
import { cellVerdict } from "../../../providers/poyo/catalog/frames/verdict";

const schemaSentence = `Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`;

const videoSamePathLead = `Same request path as verified H3 Max on Poyo.ai. ${schemaSentence}`;

/** The family's verified representative, named on every derived video Review of an untested row. */
export const videoSamePathSentence = `${videoSamePathLead} This model was not tested individually.`;

/** What one derived video request returns and how Gallery keeps it. */
export const videoOutputSentence =
	"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.";

export type DerivedVideoWording = {
	readonly samePath: string;
	/** Model-specific operation and billing details bound by Review. */
	readonly routing?: string;
	/**
	 * The D4 wording the row binds: an open-absent row's disclosure, a closed-absent row's
	 * acknowledgement, and a catalog-only row's note; none for a declared row with an API page.
	 */
	readonly d4: readonly string[];
	/** The Save limit's disclosure, or null when Gallery cannot bound the output. */
	readonly save: string | null;
	readonly output: string;
	readonly access: string;
	/**
	 * The starting-frame shape range, the maker’s expected dimensions for Flux 3.1 or a host’s
	 * ceiling for a text request. Null when no framing statement applies.
	 */
	readonly framing: string | null;
	/**
	 * On a reference request (G8b): Siluet's frame expectation at the chosen cell, the order promise or
	 * caveat, the prompt's names for the references, and the model's own reference note; null on
	 * every other request.
	 */
	readonly references: readonly string[] | null;
	/** Why the price is unknown, where `unpriced.ts` names it (G8b), shown beside the consent. */
	readonly price: string | null;
	readonly acceptance?: string;
	/**
	 * The transfer acknowledgement a row requires beside the price consent (G11c), unchecked until
	 * the creator checks it.
	 */
	readonly terms?: string;
	readonly scalarOptions?: readonly string[];
	/** The API page Review links, titled where it is not the Seedance 2 page. */
	readonly evidence?: { readonly url: string; readonly date: string; readonly title?: string };
};

const count = (value: number) => value.toLocaleString("en-US");

/** A local starting frame's pixel size, as Siluet checked it before upload (G8c). */
export type CheckedFrame = { readonly width: number; readonly height: number };

/**
 * The framing statement an input-following frame request binds at Review: the tier's stated
 * shape, and that Poyo.ai states no image-mode frame size. An explicit ratio takes the ratio-row
 * sentence first; a quoted `auto`, or a row with no ratio, says framing follows the frame, and an
 * `auto` only the model maker's pages tie to the frame says whose words those are. A local
 * starting frame states the size Siluet checked; a link says Siluet cannot check it.
 */
export function framingStatement(
	row: Pick<VideoQueueRow, "following" | "key">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	if (!row.following) return null;
	const tier = typeof input?.resolution === "string" ? input.resolution : null;
	const { model, operation } = row.key;
	const c1 = firstFrameFramingFor(model, operation);
	const shape = tier ? firstFrameShape(c1, tier) : null;
	if (!tier || !shape) return null;
	if (c1?.source) {
		const range = c1.happyHorse
			? `${c1.source} documents starting frames from 2:5 to 5:2 at ${tier}.`
			: `At ${tier}, Siluet expects a starting frame between ${shape.label} to fit.`;
		return [
			firstFrameBasis(c1),
			c1.provider ? null : "Poyo.ai has yet to confirm the same output dimensions for its route.",
			range,
			"1080p lacks a qualified starting-frame range.",
			galleryLimits,
			frame
				? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.`
				: "Siluet sends the frame link without opening it.",
			staysWithPoyo,
		]
			.filter(Boolean)
			.join(" ");
	}
	const ratio = typeof input?.aspect_ratio === "string" && /^\d+:\d+$/.test(input.aspect_ratio);
	// An `auto` or `adaptive` that only the model maker's pages tie to the frame is their claim.
	const vendor =
		typeof input?.aspect_ratio === "string" &&
		!!followingRecord(row.key.model, row.key.operation)?.autoSources;
	const first = ratio
		? "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape."
		: vendor
			? "The model maker's documentation says this value follows the starting frame; Poyo.ai does not say so."
			: "Framing follows the starting frame.";
	return `${first} Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${tier}, Siluet expects a starting frame between ${shape.label} to fit, but Poyo.ai does not state image-mode frame sizes. ${frame ? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.` : "Siluet does not open frame links, so it cannot check this one."} A clip Poyo.ai returns larger is still charged and stays with Poyo.ai.`;
}

const miniMediaNotes = [
	assetReviewDisclosure,
	"ToAPIs offers an optional verified likeness group for media depicting real people. Siluet omits it, and portrait acceptance without it is unknown.",
	fallbackPriceDisclosure,
].join(" ");

function miniFrameStatement(input?: Readonly<Record<string, unknown>>, frame?: CheckedFrame) {
	const tier = input?.resolution;
	const check = frame
		? `Siluet checked the staged Starting frame at ${frame.width} × ${frame.height} px after accounting for its orientation.`
		: "Siluet never opens frame links to check those properties.";
	return `ToAPIs lists JPEG, PNG or WebP images up to 30 MB each, with aspect ratios from 2:5 to 5:2 and recommended dimensions of 300–6,000 px. ${check} ToAPIs does not say whether the selected ratio or the starting frame sets this clip's shape. At ${tier}, Siluet expects a starting frame within that shape range to produce a clip that fits Gallery's limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. Gallery checks the completed MP4. A larger billable clip stays with ToAPIs.`;
}

const miniPageUrl = "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation";
function toapisFraming(input?: Readonly<Record<string, unknown>>, result = "reference generation") {
	const tier = input?.resolution;
	const ratio = input?.aspect_ratio;
	if (typeof tier !== "string" || typeof ratio !== "string") return null;
	const [width, height] = ratio.split(":").map(Number);
	const frame = frameAt(tier, width / height);
	return `At ${tier} and ${ratio}, Siluet expects a ${count(frame.width)} × ${count(frame.height)} clip. ToAPIs does not state exact pixel sizes for ${result}. Gallery checks the completed MP4 against its limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A larger billable clip stays with ToAPIs.`;
}

function miniTextScalarWording(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	const seed = input?.seed;
	const watermark = input?.watermark;
	const scalar: string[] = [];
	if (seed === undefined) scalar.push("Seed unset.");
	else {
		scalar.push(`Seed ${String(seed)} selected. ToAPIs gives no repeatability guarantee.`);
		if (seed === -1) scalar.push("ToAPIs documents no special meaning for seed -1 on Mini.");
	}
	if (watermark === undefined)
		scalar.push("Watermark unset. ToAPIs leaves Mini's watermark default unspecified.");
	else if (watermark === true)
		scalar.push("Watermark is on. ToAPIs does not document the watermark style.");
	else scalar.push("Watermark is off.");
	const save = saveDisclosure({ save: row.save ?? null });
	const limits = `Gallery limits the video to ${count(videoByteLimit / (1024 * 1024))} MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels.`;
	return {
		samePath: `Standard Seedance 2 Mini is the verified ToAPIs representative for optional seed and watermark on text-to-video. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}).`,
		scalarOptions: scalar,
		save: [save, limits].filter(Boolean).join(" "),
		evidence: row.page && { url: miniPageUrl, date: row.page.accessed },
	};
}

/** What Review shows and binds on a row bound to a one-output count note (G11a decision 1). */
export const unstatedCountDisclosure =
	"ToAPIs does not state how many clips this model returns. If it returns more than one, Siluet saves none. ToAPIs still charges for the request, and the clips stay with ToAPIs.";

/** What Review shows and binds on a row without request lookup (G11a decision 2). */
export const uncorrelatedDisclosure =
	"ToAPIs offers no lookup for this request if its reply is lost. Then ToAPIs may still charge for the clip, Siluet cannot find it, and Siluet never sends the request again.";

/**
 * What Review shows and binds on a row whose container a paid check settled (G11a Wan 3.0
 * amendment): the page does not state it, and Jobs holds any other format before download.
 */
export const checkedContainerDisclosure =
	"ToAPIs does not state this model's file format. If ToAPIs reports a format other than MP4, Siluet downloads and saves nothing, and ToAPIs may still charge for a result Gallery cannot save.";

const toapisVideoPage = "https://docs.toapis.com/docs/en/api-reference/videos";

/**
 * What Review shows on MiniMax-H3-Max: with `disable_nsfw: false` and no `metadata.extra`, ToAPIs
 * expands its prompt at `balanced` (177, 197), and can reject the expanded prompt (184).
 */
export const h3MaxExpansionDisclosure =
	"ToAPIs rewrites this model's prompt before generation (its default “balanced” expansion), and can reject the rewritten prompt even when yours passed review. Siluet does not change the expansion mode.";
const ownCheck = "Siluet tested this model only with one paid check of its file format.";
/** A legacy Kling ID's own check settled its reply as well as its file format (rule 6). */
const ownReplyCheck =
	"Siluet tested this model only with one paid check of its reply and file format.";
/** What Kling's `mode` values make, as each legacy Kling page states them. */
export const klingModeNote = "Kling's std mode makes 720p video and pro mode 1080p.";
/**
 * Kling 3.0 Turbo's page rejects `audio` (17), and Kling 4.0's and 4.0 Flash's refuse it (92, 91),
 * yet each paid check's clip carried an AAC track, so Review promises no silent clip.
 */
export const klingTurboAudioNote =
	"ToAPIs offers no audio setting for this model, and its clip can still include sound.";

/**
 * Grok Video 1.5's 15 s is the page's ceiling, not every account's: "Supported range is `1`–`15`
 * seconds; the available maximum depends on the selected mode and account tier." (78). Review
 * states it beside the Save limit, which stays 15 s.
 */
export const grokDurationNote =
	"ToAPIs says the available maximum depends on the selected mode and account tier, so an account may be limited below 15 seconds.";
/**
 * The admitted ToAPIs text rows: each page, and the representative its path follows. A
 * representative names what it is verified for.
 */
const admittedText: Readonly<
	Record<
		string,
		{
			page: string;
			title: string;
			representative: string | null;
			verifiedFor?: string;
			/** What was tested on this model itself, in place of "not tested individually". */
			ownCheck?: string;
			/** What it shares with its representative, where the request wire differs. */
			shares?: string;
			/**
			 * The model's own routing note, or null where its page documents neither a fallback nor
			 * a missing lookup. Absent, the row keeps the family's.
			 */
			routing?: string | null;
			/** A request limit the page sets below its documented maximum, apart from the Save limit. */
			durationNote?: string;
			/** What the model's own clip may hold beyond the family's output sentence. */
			outputNote?: string;
			framing?: (input?: Readonly<Record<string, unknown>>) => string | undefined;
		}
	>
> = {
	"seedance-2-5-flash": {
		page: `${toapisVideoPage}/seedance-2-5-flash/generation`,
		title: "Seedance 2.5 flash API reference",
		representative: "Seedance 2 Mini",
	},
	// The Ext wire's verified representative.
	"seedance-2-ext": {
		page: `${toapisVideoPage}/seedance-2-ext/generation`,
		title: "seedance-2-ext API reference",
		representative: null,
	},
	"seedance-2.5-ext": {
		page: `${toapisVideoPage}/seedance-2-5-ext/generation`,
		title: "seedance-2.5-ext API reference",
		representative: "seedance-2-ext",
	},
	"wan2.6": {
		page: `${toapisVideoPage}/wan2.6/generation`,
		title: "Wan 2.6 API reference",
		framing: (input) =>
			typeof input?.size === "string"
				? `ToAPIs specifies ${input.size.replace("*", " × ")} output pixels for this size. Gallery checks the delivered clip against its Save limits.`
				: undefined,
		representative: null,
		verifiedFor:
			"text-to-video with explicit pixel dimensions and task-ID tracking in offline fixtures",
	},
	// The `ratio` wire and uncorrelated recovery's verified representative (G11a Wan 3.0 amendment).
	"wan3.0-video": {
		page: `${toapisVideoPage}/wan3.0/generation`,
		title: "Wan 3.0 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with a ratio, prompt rewriting, an optional negative prompt and no request lookup, reading the clip by its task ID",
	},
	"wan3.0-video-prime": {
		page: `${toapisVideoPage}/wan3.0/generation`,
		title: "Wan 3.0 API reference",
		representative: "wan3.0-video",
		ownCheck:
			"Siluet checked Prime’s file format in one paid request. The negative prompt was not individually tested on Prime.",
	},
	// The explicit generation mode with uncorrelated recovery's verified representative (rule 3).
	"grok-video-1.5": {
		page: `${toapisVideoPage}/grok-video-1.5/generation`,
		title: "Grok Video 1.5 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with an explicit generation mode and no request lookup, reading the clip by its task ID",
		durationNote: grokDurationNote,
	},
	// The `action` wire, a `video` acknowledgement and uncorrelated recovery's verified
	// representative (rule 3).
	"happyhorse-1.1": {
		page: `${toapisVideoPage}/happyhorse/generation`,
		title: "HappyHorse 1.1 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with an action, a video acknowledgement and no request lookup, reading the clip by its task ID",
	},
	// HappyHorse's acknowledgement and recovery on a plain tier and ratio wire (rule 3); each page
	// states one output.
	"gemini-omni-flash-preview-official": {
		page: `${toapisVideoPage}/gemini-omni-flash-preview-official/generation`,
		title: "Gemini Omni Flash API reference",
		representative: "happyhorse-1.1",
		ownCheck,
	},
	"gemini-omni-1.1-flash-preview-official": {
		page: `${toapisVideoPage}/gemini-omni-1.1-flash-preview-official/generation`,
		title: "Gemini Omni 1.1 API reference",
		representative: "happyhorse-1.1",
		ownCheck,
	},
	// Wan 3.0's hedged acknowledgement and recovery, with an audio switch, on a tier and ratio wire
	// (rule 5, batch 2).
	...Object.fromEntries(
		["viduq3-pro", "viduq3-turbo"].map((model) => [
			model,
			{
				page: `${toapisVideoPage}/viduq3/generation`,
				title: "Vidu Q3 API reference",
				representative: "wan3.0-video",
				ownCheck,
			},
		]),
	),
	// The legacy Kling acknowledgement on the `mode` wire with business-ID lookup (rule 6, batch 2);
	// no Kling page documents a fallback.
	"kling-v3": {
		page: `${toapisVideoPage}/kling-v3/generation`,
		title: "Kling v3 API reference",
		representative: null,
		verifiedFor:
			"text-to-video with a Kling mode, the legacy Kling reply and request lookup, recovering the clip by Siluet's request ID",
		routing: klingModeNote,
	},
	"kling-v2-6": {
		page: `${toapisVideoPage}/kling-2-6/generation`,
		title: "Kling v2.6 API reference",
		representative: "kling-v3",
		ownCheck: ownReplyCheck,
		routing: klingModeNote,
	},
	"kling-3.0-turbo": {
		page: `${toapisVideoPage}/kling-3.0-turbo/generation`,
		title: "Kling 3.0 Turbo API reference",
		representative: "kling-v3",
		// Its `resolution` wire differs from kling-v3's `mode`; only the reply and lookup are shared.
		shares: "legacy Kling reply and request lookup",
		ownCheck: ownReplyCheck,
		routing: null,
		outputNote: klingTurboAudioNote,
	},
	// Kling v3's wire, with the hedged acknowledgement of rule 5.
	"kling-v3-omni": {
		page: `${toapisVideoPage}/kling-v3-omni/generation`,
		title: "Kling v3 Omni API reference",
		representative: "kling-v3",
		ownCheck,
		routing: klingModeNote,
	},
	// Kling's request lookup on a `resolution` wire with SDR sent, and rule 7's reply: each page
	// states `generation.task`, and each ID's own check was acknowledged with `video`.
	...Object.fromEntries(
		[
			["kling-4.0", "Kling 4.0"],
			["kling-4.0-flash", "Kling 4.0 Flash"],
		].map(([model, name]) => [
			model,
			{
				page: `${toapisVideoPage}/${model}/generation`,
				title: `${name} API reference`,
				representative: "kling-v3",
				shares: "request lookup",
				ownCheck: ownReplyCheck,
				routing: null,
				outputNote: klingTurboAudioNote,
			},
		]),
	),
	// The Seedance wire with business-ID lookup; the page documents no fallback (rule 3).
	...Object.fromEntries(
		["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max"].map((model) => [
			model,
			{
				page: `${toapisVideoPage}/minimax-h3/generation`,
				title: "MiniMax Hailuo H3 API reference",
				representative: "Seedance 2 Mini",
				ownCheck,
				routing: model === "MiniMax-H3-Max" ? h3MaxExpansionDisclosure : null,
			},
		]),
	),
};

/** Scalar choices and omissions as Review states them. */
function scalarWording(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	const offers = (wire: string) => row.fields.some((field) => field.wire === wire);
	const scalar: string[] = [];
	if (offers("metadata.negative_prompt") && !input?.metadata)
		scalar.push("Negative prompt omitted. ToAPIs does not state a default.");
	if (offers("seed")) {
		const seed = input?.seed;
		if (seed === undefined) scalar.push("Seed unset.");
		else {
			scalar.push(`Seed ${String(seed)} selected. ToAPIs gives no repeatability guarantee.`);
			if (seed === -1)
				scalar.push("ToAPIs documents no special meaning for seed -1 on this model.");
		}
	}
	// Always sent: from the page's documented default `false`, or, where a page states none (Kling
	// v2.6, v3 and v3 Omni), from `false` as the composer's explicit choice (*Unresolved defaults*).
	if (offers("watermark"))
		scalar.push(
			`Watermark is ${input?.watermark === true ? "on" : "off"}. ToAPIs does not document the watermark style.`,
		);
	return scalar;
}

/** Review on the admitted ToAPIs text rows (G11a), or none on another row. */
// Wan 3.0 generation lines 65–69 and 219–243. The only frame example uses adaptive.
// The ranges are Siluet's own shape bounds, independent of Seedance Mini's media terms.
function wanFrameStatement(input?: Readonly<Record<string, unknown>>) {
	const tier = String(input?.resolution);
	const shape = statedShape(tier);
	return [
		"ToAPIs receives the full links, including signed queries, and may review the images. Siluet never opens these links. ToAPIs states no Wan image dimensions, file formats or byte limit.",
		"The only frame example in the Wan 3.0 guide uses adaptive, which the guide links to reference assets. ToAPIs does not say whether the selected ratio or the starting frame sets the result.",
		shape &&
			`At ${tier}, Siluet expects a starting frame between ${shape.label} to fit Gallery’s limits.`,
		"A larger billable clip stays with ToAPIs.",
	]
		.filter(Boolean)
		.join(" ");
}

function admittedVideoWording(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	const admitted = admittedText[row.key.model];
	const wanFrames = row.frames && toapisWanFrame(row.key);
	if (!admitted || (!wanFrames && row.key.operation !== "text-to-video") || !row.page) return {};
	const read =
		`Options from ToAPIs’ API reference read ${row.page.accessed} (${row.page.sha256}).` +
		(row.containerNote
			? " Siluet ran its check on toapis.com. New requests go to api.toapis.com."
			: "");
	const limits = `Gallery limits the video to ${count(videoByteLimit / (1024 * 1024))} MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels.`;
	const scalarOptions = scalarWording(row, input);
	const framing = wanFrames ? wanFrameStatement(input) : admitted.framing?.(input);
	const framePath =
		wanFrames &&
		`wan3.0-video is the ToAPIs representative for ${row.key.operation} in offline fixtures. ${read} Siluet checked the file format with a paid text request on this model.`;
	return {
		samePath: framePath
			? admitted.representative
				? `Same request path as Standard. ${framePath} This mode was not individually tested on Prime.`
				: framePath
			: admitted.representative
				? `${admitted.shares ? `Same ${admitted.shares} as` : "Same request path as"} verified ${admitted.representative} on ToAPIs. ${read} ${admitted.ownCheck ?? "This model was not tested individually."}`
				: `${row.key.model} is the verified ToAPIs representative for ${admitted.verifiedFor ?? "text-to-video with seconds, a ratio in size and a fixed 720p"}. ${read}`,
		save: [saveDisclosure({ save: row.save ?? null }), admitted.durationNote, limits]
			.filter(Boolean)
			.join(" "),
		...((row.countNote !== undefined || row.containerNote !== undefined) && {
			output: [
				// A page that states one output keeps the family's sentence.
				row.countNote !== undefined ? unstatedCountDisclosure : "ToAPIs returns one video.",
				...(row.containerNote !== undefined ? [checkedContainerDisclosure] : []),
				...(admitted.outputNote ? [admitted.outputNote] : []),
			].join(" "),
		}),
		// Wan's page documents no fallback; its Review states the missing lookup instead.
		...(row.recovery === "uncorrelated" && { routing: uncorrelatedDisclosure }),
		...(admitted.routing !== undefined && { routing: admitted.routing ?? undefined }),
		...(framing && { framing }),
		...(scalarOptions.length && { scalarOptions }),
		evidence: { url: admitted.page, date: row.page.accessed, title: admitted.title },
	};
}

type MiniReferenceWording = Pick<
	DerivedVideoWording,
	"samePath" | "framing" | "routing" | "references" | "price" | "acceptance" | "evidence" | "terms"
>;

export const imageAudioTransferTerms =
	"I agree to send both complete reference links, including signed queries, to ToAPIs and accept Gallery's Save limits.";
export const unknownTotalAcceptance = "I accept the unknown total charge.";

// HappyWan generation 52, 84–95, 113, 121–132, 188–199 and 251–265. The pixel
// table applies to the selected ratio. Only the offline candidate tests this
// interpretation for frame links. Avoid Mini's fallback and frame assumptions.
function happyWanWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const pixels = happyWanFrame(input);
	const framing = [
		pixels &&
			`At ${pixels.cell.resolution} and ${pixels.cell.ratio}, Siluet expects ${count(pixels.width)} × ${count(pixels.height)} px.`,
		row.frames &&
			"ToAPIs recommends adaptive framing and shows no fixed-ratio frame example. A fixed ratio may crop or pad the input or produce a different frame that Gallery cannot save.",
		row.frames &&
			"ToAPIs receives the full links, including signed queries and fragments. Siluet never opens them and cannot check their contents.",
		row.frames &&
			"ToAPIs lists JPEG/JPG, PNG (opaque recommended), BMP, WebP, HEIC, HEIF, TIFF and GIF for reference_images, up to 30 MB each, 240–8,000 px per side and at most 8:1. It does not say whether these limits apply to image_with_roles. For GIF frames, ToAPIs uses only the first image.",
	]
		.filter(Boolean)
		.join(" ");
	const prime = row.key.model === "happywan-prime";
	return {
		samePath: `HappyWan Standard is the ToAPIs representative for ${row.key.operation} in offline fixtures. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}).${prime ? " Prime uses the same request path. Prime was not tested individually." : ""}`,
		evidence: row.page && {
			url: `${toapisVideoPage}/happywan/generation`,
			date: row.page.accessed,
			title: "HappyWan API reference",
		},
		routing:
			"After a lost or unexpected reply, ToAPIs may still charge you even if Siluet cannot find the task. ToAPIs may truncate the prompt because it does not specify how it counts the 25,000 characters.",
		framing: framing || null,
		d4: [seedreamEligibilityNote],
		output: `${unstatedCountDisclosure} MP4 and the default 24 fps give no guarantee of codec or file size.`,
		save: `Gallery saves MP4 clips up to ${row.save?.seconds} seconds plus ${saveAllowanceSeconds} second for rounding. It accepts AVC SDR with optional AAC-LC audio, up to ${count(videoByteLimit / (1024 * 1024))} MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A billable clip outside those limits stays with ToAPIs.`,
		scalarOptions: scalarWording(row, input),
		access: toapisAccessNote,
		references: null,
		price: row.unpriced ?? null,
		acceptance: unknownTotalAcceptance,
		terms:
			"I accept Gallery’s Save limits and the risk of a charge for an unsaved clip. I authorize one potentially billable submission with no uploads and no submission retries.",
	};
}

// Only offline fixtures resolve the held Muse descriptors.
function museWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	return {
		samePath: `Muse Video is under offline review. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256.slice(0, 7)}).`,
		evidence: row.page && {
			url: `${toapisVideoPage}/muse-video/generation`,
			date: row.page.accessed,
			title: "Muse Video API reference",
		},
		d4: d4Wording("toapis", row.d4) ?? [],
		routing:
			"Siluet omits the separate moderation option (metadata.nsfw_check) and error language (metadata.language). ToAPIs does not state their defaults.",
		output: "ToAPIs specifies one 720p MP4 with sound. The codecs are unspecified.",
		framing: toapisFraming(input, "Muse Video"),
		save: saveDisclosure({ save: row.save ?? null }),
		access: toapisAccessNote,
		references: row.references
			? [
					"Siluet sends the complete links to ToAPIs in the order shown, including queries and fragments. ToAPIs does not say whether it uses that order or accepts repeated links.",
					`ToAPIs may reject images over the combined ${museCombinedMiB} MiB limit. Siluet checks only the link syntax and count. It never opens the links or measures the images.`,
				]
			: null,
		price:
			"ToAPIs bills per second. Siluet has no rate for Muse Video. The rounding rules and any extra charges for references are unknown.",
		acceptance: unknownTotalAcceptance,
	};
}

// G11c: one public reference image and one public audio reference on Mini's multimodal key.
function miniImageAudioWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): MiniReferenceWording {
	return {
		samePath:
			"Standard Seedance 2 Mini is the verified ToAPIs representative for one public reference image with one public audio reference in generation.",
		evidence: row.page && { url: miniPageUrl, date: row.page.accessed },
		routing: [
			assetReviewDisclosure,
			"ToAPIs offers optional likeness and voiceprint groups for media depicting real people. Siluet omits both, and acceptance of real-person media without them is unverified.",
			fallbackPriceDisclosure,
		].join(" "),
		framing: toapisFraming(input, "an image-plus-audio result"),
		references: [
			"ToAPIs retrieves the reference image and the audio reference from their links. Siluet never opens either link and cannot check format, dimensions, duration or size.",
			"Reference image: ToAPIs lists JPEG, PNG or WebP up to 30 MB, with an aspect ratio from 2:5 to 5:2 and recommended dimensions of 300–6,000 px.",
			"Audio reference: ToAPIs lists WAV or MP3, 2–15 seconds and up to 15 MB, with a separate 100 MiB platform preparation limit.",
			"ToAPIs starts the task before reviewing both assets and reuses an earlier review of the same URL on the same account. Use a new URL when a file changes.",
			seedanceImageAudioPromptHint,
			"Generate audio requests synced output audio. ToAPIs does not guarantee that the reference audio is heard in the result.",
		],
		price:
			"ToAPIs pre-authorizes an estimated token deposit at submission and adjusts it at completion against the actual total tokens. The rate gives no audio-token quantity, charge ceiling or total. Account region can change the applicable rate. Provider billing shows the actual charge and any refund.",
		acceptance: unknownTotalAcceptance,
		terms: imageAudioTransferTerms,
	};
}

function miniReferenceWording(
	row: VideoQueueRow,
	kind: NonNullable<ReturnType<typeof seedanceReferenceKind>>,
	input?: Readonly<Record<string, unknown>>,
): MiniReferenceWording {
	if (kind === "image-audio") return miniImageAudioWording(row, input);
	const video = kind === "video";
	const links = input?.video_with_roles;
	const multipleVideos = video && Array.isArray(links) && links.length > 1;
	return {
		samePath: `Standard Seedance 2 Mini is the verified ToAPIs representative for ${video ? "one to three public video references" : "public image references"} in generation.`,
		evidence: row.page && { url: miniPageUrl, date: row.page.accessed },
		routing: miniMediaNotes,
		framing: toapisFraming(input),
		references: video
			? [
					`ToAPIs lists MP4 or MOV, 2–15 seconds and up to 50 MB per file, with a separate 100 MiB platform preparation limit. Siluet never opens the ${multipleVideos ? "links" : "link"} to check these limits.`,
					"ToAPIs recommends at most 15 seconds of combined reference duration. Siluet does not enforce this recommendation.",
					...(multipleVideos
						? [
								"Siluet sends the links in the displayed order. ToAPIs does not specify how the model numbers them. ToAPIs acceptance of repeated links is unknown.",
							]
						: []),
					"Generate audio requests synced output audio. ToAPIs does not say whether Mini uses the reference soundtrack or how that switch affects any soundtrack carried into the result.",
				]
			: [
					"ToAPIs lists JPEG, PNG or WebP up to 30 MB each, with aspect ratios from 2:5 to 5:2 and recommended dimensions of 300–6,000 px. Siluet never opens the links to check these limits.",
					"Siluet sends the links in the displayed order. ToAPIs gives no guarantee that the model assigns image numbers by position or accepts repeated links.",
				],
		price: video
			? "ToAPIs does not document how it counts reference-video tokens, so the reference contribution and total charge are unknown."
			: null,
		acceptance: unknownVideoPriceAcceptance,
	};
}

/** A model's own words on references Siluet cannot check (G8b). */
const referenceNotes: Readonly<Record<string, string>> = {
	"flux-3.1/reference-to-video":
		"Poyo.ai accepts PNG, JPEG or WebP up to 20 MB each. Siluet cannot check these links. Black Forest Labs sets a shared limit on duration and references. Poyo.ai does not publish that limit and may refuse the combination.",
	"h3-max":
		"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
};

/** A request's frame cell, read from the materialized input on the row's frame fields. */
function inputVerdict(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const fields = row.cells?.fields ?? [];
	const cell = Object.fromEntries(
		fields.map((field) => [field, input?.[field] as string | number | boolean]),
	);
	return cellVerdict(row.key.model, cell, {}, row.key.operation);
}

/** A bound's ceiling: every frame of the cell, not one frame. */
const ceiling = (frame: { readonly width: number; readonly height: number }) =>
	`${count(frame.width)} px per edge and ${count(frame.width * frame.height)} px`;

const galleryLimits = `Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px.`;
const staysWithPoyo = "A clip outside Gallery's limits is still charged and stays with Poyo.ai.";

/**
 * The maker's expected frame or a named host's ceiling.
 */
export function hostBoundStatement(
	row: Pick<VideoQueueRow, "key" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const fluxStart =
		row.key.model === "flux-3.1/image-to-video" && row.key.operation === "first-frame-to-video";
	if (row.key.operation !== "text-to-video" && !fluxStart) return null;
	const verdict = inputVerdict(row, input);
	if (
		verdict.state === "offered" &&
		verdict.basis.kind === "stated" &&
		(fluxStart ||
			row.key.model === "flux-3.1/text-to-video" ||
			row.key.model === "flux-3.1-fast/text-to-video")
	) {
		const mapping = fluxStart
			? `Siluet uses the ${input?.resolution === "720p" ? "hd" : "fhd"} dimensions for Poyo.ai’s ${input?.resolution} tier. `
			: "";
		return `${mapping}Black Forest Labs lists ${verdict.frame.width} × ${verdict.frame.height} pixels for this setting. Poyo.ai may return a different size. ${galleryLimits} ${staysWithPoyo}`;
	}
	if (verdict.state !== "offered" || verdict.basis.kind !== "bound" || !verdict.basis.host)
		return null;
	return `Poyo.ai does not state this model's frame size. ${verdict.basis.host}, which serves the same model under its name, documents its clips within ${ceiling(verdict.frame)}. ${galleryLimits} ${staysWithPoyo}`;
}

/**
 * The statements a reference request binds at Review (G8b): the frame Siluet
 * expects at the chosen tier and ratio, read from the cell's verdict, and whose documentation
 * supports the size and ratio; the order promise or caveat; the prompt's names for the references sent;
 * and the model's own note. Null on a row without references.
 */
export function referenceStatements(
	row: Pick<VideoQueueRow, "key" | "references" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const { references } = row;
	if (!references) return null;
	const verdict = inputVerdict(row, input);
	const at = [input?.resolution, input?.aspect_ratio].filter((value) => value !== undefined);
	const vendor = explicitRatios.find(
		({ model, operations, source }) =>
			model === row.key.model && operations.includes(row.key.operation) && source.kind === "vendor",
	)?.source;
	const whose =
		vendor?.kind === "vendor"
			? vendor.host
				? `${vendor.host}'s documentation, which serves the same model under its name${vendor.maker ? `, and ${vendor.maker}'s, the model maker's` : ""}`
				: "the model maker's documentation"
			: null;
	// A host's tier read by its label is not the size the host lists (Runway's 640 × 640 at 480p and
	// 1:1), so Review names whose list fits Gallery's limits rather than a nominal size; a bound is a
	// ceiling on every frame of the cell, not one frame.
	const expected =
		verdict.state !== "offered"
			? null
			: verdict.basis.kind === "label" && vendor?.kind === "vendor" && vendor.host
				? `${vendor.host}'s documentation lists a size within those limits`
				: verdict.basis.kind === "bound"
					? `Siluet expects a clip within ${ceiling(verdict.frame)}`
					: `Siluet expects a ${verdict.frame.width} × ${verdict.frame.height} clip`;
	const guidance = wanGuidance(row.key) && Array.isArray(input?.reference_video_urls);
	let frame = expected
		? `${whose ? `Siluet infers the fixed ratios for ${guidance ? "video guidance" : "image references"} from ${whose}; Poyo.ai does not state them. ` : ""}${galleryLimits} At ${at.join(" and ")}, ${expected}, but Poyo.ai does not state reference-mode frame sizes. ${staysWithPoyo}`
		: null;
	if (guidance)
		return [
			...(frame ? [frame] : []),
			wanClipLimits,
			wanIntentWarning,
			"Queue sends the complete link to Poyo.ai. The model maker documents H.264 MP4 output. Poyo.ai may pass through a MOV source. A returned MOV can still be charged and Gallery cannot save it.",
		];
	const flux =
		row.key.model === "flux-3.1/reference-to-video" && row.key.operation === "reference-to-video";
	if (flux && verdict.state === "offered") {
		const pixels = `${verdict.frame.width} × ${verdict.frame.height}`;
		const source =
			input?.resolution === "720p" && input.aspect_ratio === "16:9"
				? `Poyo.ai lists ${pixels} pixels at 720p and 16:9.`
				: `Siluet uses Black Forest Labs’ ${input?.resolution === "720p" ? "hd" : "fhd"} dimensions for Poyo.ai’s ${input?.resolution} tier. At ${input?.aspect_ratio}, Siluet expects a ${pixels} clip. Poyo.ai may return a different size.`;
		frame = `${source} ${galleryLimits} ${staysWithPoyo}`;
	}
	const sent = input?.[references.wire];
	return [
		frame,
		orderSentence(references),
		hintSentence(references, Array.isArray(sent) ? sent.length : references.min),
		referenceNotes[row.key.model] ?? null,
	].filter((statement): statement is string => !!statement);
}

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: VideoQueueRow) {
	const verified = videoVerifiedOperations.find(
		({ key }) =>
			key.provider === row.key.provider &&
			key.model === row.key.model &&
			key.operation === row.key.operation,
	);
	if (!verified || verified.classes.includes("reference video")) return null;
	// The frame and reference classes are the media themselves, not options.
	const what = verified.classes.includes("image references")
		? "image references from public links"
		: verified.classes.includes("frames")
			? verified.classes.includes("local frames")
				? "starting and ending frames from public links and local JPEG or PNG files"
				: "starting and ending frames from public links"
			: `${verified.classes.join(" and ")} options`;
	return `${row.key.model} is verified on Poyo.ai for ${what}. ${schemaSentence}`;
}

/**
 * Everything a derived video Review shows and binds besides the request and its price. `input`
 * is the materialized request read by frame and reference wording. `frame` is a local starting
 * frame's checked size (G8c).
 */
export function derivedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	if (row.key.provider === "toapis") {
		if (isHappyWanKey(row.key)) return happyWanWording(row, input);
		if (isMuseKey(row.key)) return museWording(row, input);
		const referenceKind = seedanceReferenceKind(row.key);
		return {
			samePath: `Same request path as verified Seedance 2.5 on ToAPIs. Options from ToAPIs' API reference read ${row.page?.accessed} (${row.page?.sha256.slice(0, 7)}). This model was not tested individually.`,
			routing: row.frames ? miniMediaNotes : fallbackPriceDisclosure,
			d4: [
				...(d4Wording("toapis", row.d4) ?? []),
				...(row.accountRegion ? [seedreamEligibilityNote] : []),
			],
			save: saveDisclosure({ save: row.save ?? null }),
			output: "ToAPIs returns one video. Gallery saves the verified MP4.",
			access: toapisAccessNote,
			framing: row.frames ? miniFrameStatement(input, frame) : null,
			references: null,
			price: row.unpriced ?? null,
			...(referenceKind && miniReferenceWording(row, referenceKind, input)),
			...(isMiniTextVideo(row.key) && miniTextScalarWording(row, input)),
			...admittedVideoWording(row, input),
			...(frame && {
				samePath: "Seedance 2 Mini uses the uploaded JPEG or PNG as the Starting frame.",
				acceptance: "I accept the unknown video total and Gallery’s Save limits.",
			}),
		};
	}
	const guidance = wanGuidance(row.key) && Array.isArray(input?.reference_video_urls);
	return {
		// A recorded check scopes what was tested on this model.
		samePath: guidance
			? `${wanGuidanceModel} is verified with fixtures for public video guidance on this Poyo.ai request path. ${schemaSentence}${row.key.model === wanGuidanceModel ? "" : " Prime was not tested individually."}`
			: (verifiedSentence(row) ??
				(row.samePathNote ? `${videoSamePathLead} ${row.samePathNote}` : videoSamePathSentence)),
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: row.outputNote ? `${videoOutputSentence} ${row.outputNote}` : videoOutputSentence,
		access: poyoAccessNote,
		framing: framingStatement(row, input, frame) ?? hostBoundStatement(row, input),
		references: referenceStatements(row, input),
		...(guidance && { acceptance: unknownVideoPriceAcceptance }),
		price: guidance
			? "The reference clip’s duration may affect the charge. Poyo.ai does not say how it counts or rounds billed seconds with a video source."
			: (row.unpriced ?? null),
	};
}
