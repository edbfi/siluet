import { isGeminiOmniFrame } from "../../../../../../shared/media-catalog/gemini-omni";
import { isHailuoFrame } from "../../../../../../shared/media-catalog/hailuo";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import {
	isGrokMedia,
	isGrokReference,
} from "../../../../../../shared/media-catalog/toapis-grok-frames";
import { statedShape } from "../../../../../../shared/video-studio/frame-shape";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import { toapisWanFrame } from "../../../../../../shared/video-studio/wan-frames";
import {
	checkedContainerDisclosure,
	scalarWording,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText } from "./model-pages";

// Wan 3.0 generation lines 69–73 and 223–247. The only frame example uses adaptive.
// The ranges are Siluet's own shape bounds, independent of Seedance Mini's media terms.
function wanFrameStatement(input?: Readonly<Record<string, unknown>>) {
	const tier = String(input?.resolution);
	const shape = statedShape(tier);
	return [
		"ToAPIs receives the full links, including signed queries, and may review the images. Siluet never opens these links. ToAPIs states no Wan image dimensions, file formats or byte limit.",
		"The only frame example in the Wan 3.0 guide uses adaptive, which the guide links to reference assets. ToAPIs does not say whether the selected ratio or the starting frame sets the result.",
		shape && `At ${tier}, Siluet recommends a starting frame between ${shape.label}.`,
		"A larger billable clip stays with ToAPIs.",
	]
		.filter(Boolean)
		.join(" ");
}

/** Text operations with reviewed API pages and Wan frame variants. */
export function admittedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
) {
	const admitted = admittedText[row.key.model];
	const hailuo = isHailuoFrame(row.key);
	const grok = isGrokMedia(row.key);
	const references =
		isGrokReference(row.key) && Array.isArray(input?.reference_images)
			? input.reference_images.length
			: 0;
	const gemini = isGeminiOmniFrame(row.key);
	const wanFrames = row.frames && toapisWanFrame(row.key);
	if (
		!admitted ||
		(!grok && !gemini && !hailuo && !wanFrames && row.key.operation !== "text-to-video") ||
		!row.page
	)
		return {};
	const read =
		`Options from ToAPIs’ API reference read ${row.page.accessed} (${row.page.sha256}).` +
		(row.containerNote
			? " Siluet ran its check on toapis.com. New requests go to api.toapis.com."
			: "");
	if (gemini) {
		const representative = "gemini-omni-1.1-flash-preview-official";
		return {
			samePath: [
				`Siluet tested image-to-video and recovery offline on ${representative}.`,
				row.key.model !== representative &&
					"This edition shares that path and did not undergo the full lifecycle individually.",
				"The earlier MP4 check used a text request on this model. It did not test images or sampling settings.",
				read,
			]
				.filter(Boolean)
				.join(" "),
			framing:
				"ToAPIs receives the complete image link, including the signed query. Siluet never opens it. Image-to-video uses the image as guidance. ToAPIs does not promise to reproduce it as the first frame.",
			scalarOptions: [
				`${input?.duration} seconds · ${input?.resolution} · ${input?.aspect_ratio} · Native synchronized audio.`,
			],
			output: `ToAPIs returns one video. ${checkedContainerDisclosure}`,
			routing: `${uncorrelatedDisclosure} Gallery can try a backup link for the same clip without generating another video. Siluet omits the previous interaction ID because ToAPIs does not explain where to get one or when it applies.`,
			save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
			acceptance: unknownVideoPriceAcceptance,
			evidence: { url: admitted.page, date: row.page.accessed, title: admitted.title },
		};
	}
	const scalarOptions = scalarWording(row, input);
	const framing = grok
		? [
				references &&
					`${references} reference image${references === 1 ? "" : "s"} · ${input?.resolution} · ${input?.aspect_ratio}. These images guide the result without setting a starting frame. ToAPIs does not guarantee that it accepts repeated links or how the image order affects the result.`,
				`${input?.duration} seconds. ToAPIs receives each complete link, including the signed query. Siluet never opens these links and cannot verify the images. Use JPEG, PNG, WebP or ICO up to 25 MiB, at least 8 px per side and 512 pixels total.`,
				"Availability depends on your account. The selected mode can limit the ratios. Image guidance can vary with mode and content.",
				row.key.operation === "first-and-last-frame-to-video" &&
					"ToAPIs can reject an unsupported ending frame. Siluet will not retry without it.",
			]
				.filter(Boolean)
				.join(" ")
		: hailuo
			? hailuoFrameStatement(row, input)
			: wanFrames
				? wanFrameStatement(input)
				: admitted.framing?.(input);
	const framePath =
		wanFrames &&
		`wan3.0-video is the ToAPIs representative for ${row.key.operation} in offline fixtures. ${read} Siluet checked the file format with a paid text request on this model.`;
	return {
		...((grok || hailuo) && { acceptance: unknownVideoPriceAcceptance }),
		samePath:
			grok || hailuo
				? [
						references
							? "Siluet tested the full request and recovery process offline on Grok Video 1.5 with image references."
							: `Siluet tested the full request and recovery process offline on ${grok ? "Grok Video 1.5" : "MiniMax-Hailuo-02"} with starting and ending frames.`,
						row.key.operation === "first-frame-to-video" &&
							"Starting frames alone share this path without a separate full recovery test.",
						row.key.model === "MiniMax-Hailuo-2.3" &&
							"Siluet also tested Save and offline reopen for 2.3 with a starting frame.",
						"The earlier MP4 check used a text request on this model.",
						read,
					]
						.filter(Boolean)
						.join(" ")
				: framePath
					? admitted.representative
						? `Same request path as Standard. ${framePath} This mode was not individually tested on Prime.`
						: framePath
					: admitted.representative
						? `${admitted.shares ? `Same ${admitted.shares} as` : "Same request path as"} verified ${admitted.representative} on ToAPIs. ${read} ${admitted.ownCheck ?? "This model was not tested individually."}`
						: `${row.key.model} is the verified ToAPIs representative for ${admitted.verifiedFor ?? "text-to-video with seconds, a ratio in size and a fixed 720p"}. ${read}`,
		save: [saveDisclosure({ save: row.save ?? null }), admitted.durationNote, videoLimits]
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
		...(row.recovery === "uncorrelated" && {
			routing:
				hailuo || grok
					? uncorrelatedDisclosure +
						" If the primary download fails, Gallery can try a backup link for the same clip without generating another video."
					: uncorrelatedDisclosure,
		}),
		...(admitted.routing !== undefined && { routing: admitted.routing ?? undefined }),
		...(framing && { framing }),
		...(scalarOptions.length && { scalarOptions }),
		evidence: { url: admitted.page, date: row.page.accessed, title: admitted.title },
	};
}

function hailuoFrameStatement(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	return [
		input?.duration !== undefined && `${input.duration} seconds.`,
		`ToAPIs receives each complete link, including the signed query. Siluet never opens these links and cannot verify the images. Use JPEG, PNG or WebP under 20 MB, with the short edge above 300 px and an aspect ratio between 2:5 and 5:2.`,
		row.following
			? "ToAPIs follows the starting frame and crops a differently sized ending frame."
			: "ToAPIs chooses the clip’s shape.",
		row.refusedTier &&
			input?.duration === 6 &&
			input.resolution === "512P" &&
			"ToAPIs refused a 512P, 6-second text request, gave no reason and may have charged for it. Acceptance with an image is unconfirmed.",
	]
		.filter(Boolean)
		.join(" ");
}
