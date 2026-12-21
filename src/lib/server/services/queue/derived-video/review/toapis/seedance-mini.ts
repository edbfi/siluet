import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { labelFrameLimits } from "../../../../../../shared/video-studio/frame-limits";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import {
	seedanceImageAudioPromptHint,
	type seedanceReferenceKind,
} from "../../../../../../shared/video-studio/seedance-references";
import {
	assetReviewDisclosure,
	fallbackPriceDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../../../../shared/video-studio/seedance-review";
import { type CheckedFrame, count, type DerivedVideoWording } from "../common";
import { toapisFraming, unknownTotalAcceptance, videoLimits } from "./disclosures";

/** Seedance text generation guides checked on 2026-12-21. */
export function seedanceSearchDisclosure(requested: boolean) {
	return [
		requested
			? "Web search requested. ToAPIs may use your prompt for external queries. Recipients, retention, query count, citations and additional cost are unknown. Requesting search does not guarantee a search."
			: "Web search omitted.",
		"ToAPIs does not document the web search default. Siluet verified nested objects offline on MiniMax-Hailuo-02 using the schema read on 2026-12-14. Web search was not tested individually. Siluet checked the Seedance schema on 2026-12-21.",
	];
}

export const seedanceMediaNotes = [
	assetReviewDisclosure,
	"ToAPIs offers an optional verified likeness group for media depicting real people. Siluet omits it, and portrait acceptance without it is unknown.",
	fallbackPriceDisclosure,
].join(" ");

export function miniFrameStatement(frame?: CheckedFrame) {
	const check = frame
		? `Siluet checked the staged Starting frame at ${frame.width} × ${frame.height} px after accounting for its orientation.`
		: "Siluet never opens frame links to check those properties.";
	return `ToAPIs lists JPEG, PNG or WebP images up to 30 MB each, with aspect ratios from 2:5 to 5:2 and recommended dimensions of 300–6,000 px. ${check} ToAPIs does not say whether the selected ratio or the starting frame sets this clip's shape. Gallery checks the completed MP4 against its limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A larger billable clip stays with ToAPIs.`;
}

export const seedance2PageUrl =
	"https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation";

export function seedance2Scalars(
	edition: "Mini" | "Standard" | "Fast",
	input?: Readonly<Record<string, unknown>>,
) {
	const seed = input?.seed;
	const watermark = input?.watermark;
	const scalar: string[] = [];
	if (seed === undefined) scalar.push("Seed unset.");
	else {
		scalar.push(`Seed ${String(seed)} selected. ToAPIs gives no repeatability guarantee.`);
		if (seed === -1) scalar.push(`ToAPIs documents no special meaning for seed -1 on ${edition}.`);
	}
	if (watermark === undefined)
		scalar.push(`Watermark unset. ToAPIs leaves ${edition}'s watermark default unspecified.`);
	else if (watermark === true)
		scalar.push("Watermark is on. ToAPIs does not document the watermark style.");
	else scalar.push("Watermark is off.");
	return scalar;
}

export function miniScalarWording(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	const scalar = seedance2Scalars("Mini", input);
	if (row.key.operation !== "text-to-video") return { scalarOptions: scalar };
	const save = saveDisclosure({ save: row.save ?? null });
	return {
		samePath: `Standard Seedance 2 Mini is the verified ToAPIs representative for optional seed and watermark on text-to-video. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}).`,
		scalarOptions: scalar,
		save: [save, videoLimits].filter(Boolean).join(" "),
		evidence: row.page && { url: seedance2PageUrl, date: row.page.accessed },
	};
}

type MiniReferenceWording = Pick<
	DerivedVideoWording,
	"samePath" | "framing" | "routing" | "references" | "price" | "acceptance" | "evidence" | "terms"
>;

const imageAudioTransferTerms =
	"I agree to send both complete reference links, including signed queries, to ToAPIs and accept Gallery's Save limits.";

// G11c sends two ordered groups. Preserve the signed wording for one audio link.
function miniImageAudioWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): MiniReferenceWording {
	const sounds = Array.isArray(input?.audio_with_roles) && input.audio_with_roles.length > 1;
	const multiple =
		sounds || (Array.isArray(input?.image_with_roles) && input.image_with_roles.length > 1);
	return {
		samePath: sounds
			? "Standard Seedance 2 Mini is the verified ToAPIs representative for combining image and audio links." +
				(row.references && row.references.max > 10
					? " Siluet verified requests with more than ten links on HappyWan Standard."
					: "")
			: multiple
				? "Standard Seedance 2 Mini is the verified ToAPIs representative for up to nine public reference images with one public audio reference in generation."
				: "Standard Seedance 2 Mini is the verified ToAPIs representative for one public reference image with one public audio reference in generation.",
		evidence: row.page && { url: seedance2PageUrl, date: row.page.accessed },
		routing: [
			assetReviewDisclosure,
			"ToAPIs offers optional likeness and voiceprint groups for media depicting real people. Siluet omits both, and acceptance of real-person media without them is unverified.",
			fallbackPriceDisclosure,
		].join(" "),
		framing: toapisFraming(input),
		references: [
			sounds
				? "ToAPIs retrieves the images and sounds from their links. Siluet never opens these links and cannot check format, dimensions, duration or size."
				: multiple
					? "ToAPIs retrieves the reference images and the audio reference from their links. Siluet never opens these links and cannot check format, dimensions, duration or size."
					: "ToAPIs retrieves the reference image and the audio reference from their links. Siluet never opens either link and cannot check format, dimensions, duration or size.",
			...(multiple
				? [
						sounds
							? "Siluet sends each group in the displayed order. ToAPIs does not guarantee numbering or acceptance of repeated links."
							: "Siluet sends the images in the displayed order. ToAPIs does not guarantee image numbering or acceptance of repeated links.",
					]
				: []),
			"Reference image: ToAPIs lists JPEG, PNG or WebP up to 30 MB each, with an aspect ratio from 2:5 to 5:2 and recommended dimensions of 300–6,000 px.",
			sounds
				? "Each audio reference must be a WAV or MP3, 2–15 seconds and up to 15 MB. The platform has a separate 100 MiB preparation limit."
				: "Audio reference: ToAPIs lists WAV or MP3, 2–15 seconds and up to 15 MB, with a separate 100 MiB platform preparation limit.",
			"ToAPIs starts the task before reviewing the assets and reuses an earlier review of the same URL on the same account. Use a new URL when a file changes.",
			seedanceImageAudioPromptHint,
			sounds
				? "Generate audio requests synced output audio. ToAPIs does not guarantee which sounds will be heard in the result."
				: "Generate audio requests synced output audio. ToAPIs does not guarantee that the reference audio is heard in the result.",
		],
		price:
			"ToAPIs pre-authorizes an estimated token deposit at submission and adjusts it at completion against the actual total tokens. The rate gives no audio-token quantity, charge ceiling or total. Account region can change the applicable rate. Provider billing shows the actual charge and any refund.",
		acceptance: unknownTotalAcceptance,
		terms: multiple
			? "I agree to send all complete reference links, including signed queries, to ToAPIs and accept Gallery's Save limits."
			: imageAudioTransferTerms,
	};
}

export function miniReferenceWording(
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
		evidence: row.page && { url: seedance2PageUrl, date: row.page.accessed },
		routing: seedanceMediaNotes,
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
