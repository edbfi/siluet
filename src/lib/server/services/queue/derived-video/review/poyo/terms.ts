import { slotPlaceholder } from "../../../../../../shared/image-studio/file-edit";
import {
	missingKlingReferenceClass,
	namedSubjectsClass,
	videoVerifiedOperations,
} from "../../../../../../shared/media-catalog/derived-verified";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { grokStartKey } from "../../../../../../shared/media-catalog/grok-frame";
import {
	isHappyWanReference,
	isPoyoHappyWan,
} from "../../../../../../shared/media-catalog/poyo-happywan";
import { sameQueueKey, type VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { poyoAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import {
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../../../../../../shared/media-catalog/video-queue";
import {
	klingCounts,
	klingReferences,
} from "../../../../../../shared/video-studio/kling-references";
import { hasSubjectClip } from "../../../../../../shared/video-studio/kling-subjects";
import { isKling45 } from "../../../../../../shared/video-studio/kling45";
import { omniClips } from "../../../../../../shared/video-studio/omni-clips";
import { isPixverseV7 } from "../../../../../../shared/video-studio/pixverse";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import { isSeedance26Text } from "../../../../../../shared/video-studio/seedance26";
import { wanGuidance, wanGuidanceModel } from "../../../../../../shared/video-studio/wan-guidance";
import { isPoyoKling4 } from "../../../../../providers/poyo/catalog/video/kling4";
import { isVeoImage } from "../../../../../providers/poyo/catalog/video/schemas";
import { isPoyoInput, isPoyoInputV2 } from "../../../contracts/poyo-input";
import type { CheckedFrame, DerivedVideoWording } from "../common";
import { documentedFrame, framingStatement } from "./frames";
import { referenceStatements } from "./references";

const schemaSentence = `Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`;

const videoSamePathLead = `Same request path as verified H3 Max on Poyo.ai. ${schemaSentence}`;

/** The family's verified representative, named on every derived video Review of an untested row. */
export const videoSamePathSentence = `${videoSamePathLead} This model was not tested individually.`;

/** What one derived video request returns and how Gallery keeps it. */
const videoOutputSentence =
	"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.";

const publicLinkNote =
	"For each public link you provide, Queue sends the full URL to Poyo.ai, including its query and fragment.";

function hasPublicLink(input?: Readonly<Record<string, unknown>>) {
	if (typeof input?.start_image_url === "string" && input.start_image_url !== slotPlaceholder(1))
		return true;
	return [input?.image_urls, input?.reference_image_urls, input?.reference_video_urls].some(
		(urls) => Array.isArray(urls) && urls.some((url, index) => url !== slotPlaceholder(index + 1)),
	);
}

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: VideoQueueRow) {
	if (klingReferences(row.key))
		return missingKlingReferenceClass()
			? null
			: `Offline fixtures cover Kling 4.0 with a starting frame and image subjects beside public reference images. Live acceptance is unverified. ${schemaSentence}`;
	const verified = videoVerifiedOperations.find(({ key }) => sameQueueKey(key, row.key));
	if (
		!verified ||
		verified.classes.includes("reference video") ||
		verified.classes.includes(namedSubjectsClass)
	)
		return null;
	if (isHappyWanReference(row.key))
		return `HappyWan Standard is verified with fixtures for up to 50 public image links and one optional audio link on Poyo.ai. ${schemaSentence}`;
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

/** Named subjects on a Kling 3.0 Standard pair, or null on any other request. */
function subjectRouting(row: VideoQueueRow, input?: Readonly<Record<string, unknown>>) {
	if (!row.subjects || !Array.isArray(input?.kling_elements)) return null;
	const clip = hasSubjectClip(input);
	return [
		...input.kling_elements.map(
			({ name, element_input_urls: views }) =>
				`@${name} · ${views ? `${views.length} views` : "video"}.`,
		),
		"Queue sends each subject’s complete links and description to Poyo.ai. Siluet does not open the links.",
		"Poyo.ai accepts JPG or PNG images up to 10 MB each, or one MP4 or MOV video up to 50 MB.",
		"Kling’s element guide says subjects must appear in the starting or ending frame. Poyo.ai does not confirm this.",
		clip &&
			"Kling’s page limits video subjects to kling-video-o3 and later models. Poyo.ai’s manual lists them for kling-3.0/standard, and nobody has confirmed that it accepts them.",
		clip &&
			"Kling asks for a video of 3–8 seconds at 1080p in 16:9 or 9:16 that shows realistic people only. It says speech may customize a voice. Poyo.ai confirms none of this.",
		"The limits of three subjects and 100 characters per description come from Kling. Poyo.ai states neither.",
	]
		.filter(Boolean)
		.join(" ");
}

function billingNote(
	row: VideoQueueRow,
	happy: boolean,
	guidance: boolean,
	clips?: boolean,
	subjectClip?: boolean,
) {
	if (subjectClip)
		return "A subject’s video may affect the charge. Poyo.ai does not say whether it adds billed seconds.";
	if (clips)
		return omniClips(row.key)?.ignores
			? "With a clip, Poyo.ai charges one price per request at any output length."
			: "Poyo.ai bills the requested duration. Clips do not change the estimate.";
	if (isSeedance26Text(row.key))
		return "Estimates use requested seconds. Poyo.ai bills the output duration.";
	if (sameQueueKey(grokStartKey, row.key))
		return "Poyo.ai bills one starting image plus each second of the final output. There is no guaranteed maximum. A request rejected under xAI’s terms may still be charged without a refund.";
	if (happy)
		return "Poyo.ai charges by output second. The requested duration does not establish the final billed seconds or rounding.";
	if (guidance)
		return "The reference clip’s duration may affect the charge. Poyo.ai does not say how it counts or rounds billed seconds with a video source.";
	return row.unpriced ?? null;
}

function klingRoles(input?: Readonly<Record<string, unknown>>) {
	if (!Array.isArray(input?.reference_image_urls)) return;
	const start = Array.isArray(input.image_urls);
	const views = Array.isArray(input.kling_elements)
		? input.kling_elements.map((subject) => subject.element_input_urls.length)
		: [];
	const { links, assets } = klingCounts(input.reference_image_urls.length, Number(start), views);
	return [
		start && "One starting frame.",
		...views.map((n, i) => `@Element${i + 1} · ${n} views, frontal view first.`),
		`${links} of 10 public links · ${assets} of 15 provider assets. Each subject counts once.`,
		views.length && "Poyo.ai gives no separate size or dimension limits for subject views.",
		"Reference images guide content. Your selected ratio sets the framing. Siluet sends the full links to Poyo.ai without opening them.",
	]
		.filter(Boolean)
		.join(" ");
}

export function poyoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	const happy = isPoyoHappyWan(row.key);
	const protectedMedia = isPoyoInputV2(row.key);
	const linkedStart =
		row.frames && Array.isArray(input?.image_urls) && input.image_urls[0] !== slotPlaceholder(1);
	const guidance = wanGuidance(row.key) && Array.isArray(input?.reference_video_urls);
	const clips = !!omniClips(row.key) && Array.isArray(input?.reference_video_urls);
	const subjects = subjectRouting(row, input);
	const subjectClip = !!subjects && !!input && hasSubjectClip(input);
	return {
		...(input &&
			isVeoImage(row.key) && {
				routing: `${input.duration} seconds · Sound ${input.sound ? "on" : "off"}.`,
			}),
		// A recorded check scopes what was tested on this model.
		samePath: subjects
			? `Offline fixtures cover named subjects with Kling 3.0 Standard paired frames. Live acceptance is unverified. ${schemaSentence}`
			: clips
				? `${wanGuidanceModel} is verified with fixtures for public video guidance on this Poyo.ai request path. ${schemaSentence} This model was not tested individually.`
				: guidance
					? `${wanGuidanceModel} is verified with fixtures for public video guidance on this Poyo.ai request path. ${schemaSentence}${row.key.model === wanGuidanceModel ? "" : " Prime was not tested individually."}`
					: (verifiedSentence(row) ??
						(row.samePathNote
							? `${videoSamePathLead} ${row.samePathNote}`
							: videoSamePathSentence)),
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: [
			videoOutputSentence,
			row.outputNote,
			isSeedance26Text(row.key) &&
				"Poyo.ai does not specify the codec at 720p. You may still be charged for a clip Gallery cannot save.",
			isPoyoInput(row.key) && !isPixverseV7(row.key) && hasPublicLink(input) && publicLinkNote,
			isPoyoInput(row.key) &&
				`Siluet blocks result links that match a submitted ${protectedMedia ? "media" : "image"} or upload address. It cannot identify copies at other addresses.`,
		]
			.filter(Boolean)
			.join(" "),
		access: klingReferences(row.key)
			? "Siluet checks the key against Poyo.ai’s balance endpoint. Poyo.ai does not publish per-key model access."
			: poyoAccessNote,
		framing: framingStatement(row, input, frame) ?? documentedFrame(row, input, frame),
		references: referenceStatements(row, input),
		...(isKling45(row.key) && {
			routing: [
				input?.resolution === "480p" && "480p Draft.",
				!row.frames &&
					"Poyo.ai defaults to auto. Siluet sends the selected ratio because auto has no documented size limit.",
				"Audio is built in. Generating a clip and upgrading a draft are separate charges. Siluet does not submit upgrades.",
				"The API allows 52,000 Unicode code points. Poyo.ai’s playground shows a 16,000-character limit. Acceptance beyond about 16,000 tokens is unverified.",
				"Estimates use requested seconds. Poyo.ai says it bills the final output and refunds failed tasks. A completed clip can still be charged if it exceeds 64 MiB or Save fails.",
			]
				.filter(Boolean)
				.join(" "),
		}),
		...(isPixverseV7(row.key) && {
			routing: [
				row.references &&
					input &&
					`Poyo.ai defaults to auto. Siluet sends the selected ratio (${input.aspect_ratio}) because auto has no documented size bound.`,
				linkedStart &&
					"Use a JPEG, PNG or WebP up to 20 MiB and 10,000 px per side. The guide lists 20 MB. Siluet cannot check linked frames.",
				(row.references || linkedStart) && publicLinkNote,
				"Long clips, especially at 1080p, may exceed Gallery’s 64 MiB limit. You can still be charged if Save fails.",
			]
				.filter(Boolean)
				.join(" "),
		}),
		...(isPoyoKling4(row.key) && {
			routing: [
				input && `${input.duration} seconds · SDR.`,
				row.frames &&
					(row.frames.length === 1
						? "One starting frame."
						: "Two frames, starting frame first and ending frame second."),
				"Kling’s direct API sets a prompt budget of English characters / 26,000 + other characters / 11,000 ≤ 1. Poyo.ai allows 26,000 characters.",
				(row.frames || row.references) &&
					`Kling recommends JPEG or PNG up to 30 MB, at least 300 px per edge and an aspect ratio between 2:5 and 5:2${row.references ? " for frames and reference images" : ""}. Siluet cannot check linked files.`,
				row.references && klingRoles(input),
			]
				.filter(Boolean)
				.join(" "),
		}),
		...(happy && {
			routing: [
				"Queue sends one potentially billable request to Poyo.ai with no uploads.",
				(row.frames || row.references) &&
					"Queue sends the full links to Poyo.ai. Siluet never opens them. Each image must be directly downloadable as JPEG, JPG, PNG, BMP, WebP, HEIC, HEIF, TIFF or GIF (first frame only), 240–8,000 px per side, up to 8:1 and 30 MB.",
			]
				.filter(Boolean)
				.join(" "),
		}),
		...(subjects && { routing: subjects }),
		...((guidance || happy || subjectClip) && { acceptance: unknownVideoPriceAcceptance }),
		price: billingNote(row, happy, guidance, clips, subjectClip),
	};
}
