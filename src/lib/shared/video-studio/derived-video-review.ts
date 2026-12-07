// What a derived video Review states and binds (catalog engine spec, "Families and
// admission", condition 5 and D6). Review shows each part, and the Review terms bind them, so a
// change to any of them makes an unclaimed Review stale.
import { orderSentence } from "../image-studio/derived-review";
import { seedreamEligibilityNote } from "../image-studio/seedream-options";
import { derivedVerifiedOperations } from "../media-catalog/derived-verified";
import { poyoAccessNote, toapisAccessNote } from "../media-catalog/eligibility";
import { d4Wording } from "../media-catalog/filtering";
import {
	type VideoQueueRow,
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../media-catalog/video-queue";
import { isMiniTextVideo } from "./derived-video";
import { labelFrameLimits } from "./frame-limits";
import { frameAt, statedShape } from "./frame-shape";
import { cellVerdict } from "./frames";
import { keyframeDisclosures } from "./keyframes";
import { hintSentence } from "./poyo-references";
import { saveDisclosure } from "./save-profile";
import { seedanceReferenceKind } from "./seedance-references";

const schemaSentence = `Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived video Review of an untested row. */
export const videoSamePathSentence = `Same request path as verified H3 Max on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** What one derived video request returns and how Gallery keeps it. */
export const videoOutputSentence =
	"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.";

export type DerivedVideoWording = {
	readonly samePath: string;
	/** Provider routing, access and retention terms bound by Review. */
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
	 * On an input-following frame request, Siluet's framing expectation at the chosen tier (G8,
	 * decision 4); null on every other request.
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
	readonly scalarOptions?: readonly string[];
	readonly acceptance?: string;
	readonly evidence?: { readonly url: string; readonly date: string };
};

const count = (value: number) => value.toLocaleString("en-US");

/** A local starting frame's pixel size, as Siluet checked it before upload (G8c). */
export type CheckedFrame = { readonly width: number; readonly height: number };

/**
 * The framing statement an input-following frame request binds at Review: the tier's stated
 * shape, and that Poyo.ai states no image-mode frame size. An explicit ratio takes the ratio-row
 * sentence first; a quoted `auto`, or a row with no ratio, says framing follows the frame. A local
 * starting frame states the size Siluet checked; a link says Siluet cannot check it.
 */
export function framingStatement(
	row: Pick<VideoQueueRow, "following">,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
) {
	if (!row.following) return null;
	const tier = typeof input?.resolution === "string" ? input.resolution : null;
	const shape = tier ? statedShape(tier) : null;
	if (!tier || !shape) return null;
	const ratio = typeof input?.aspect_ratio === "string" && /^\d+:\d+$/.test(input.aspect_ratio);
	const first = ratio
		? "Poyo.ai does not say whether the ratio or the starting frame sets this clip's shape."
		: "Framing follows the starting frame.";
	return `${first} Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${tier}, Siluet expects a starting frame between ${shape.label} to fit, but Poyo.ai does not state image-mode frame sizes. ${frame ? `Siluet checked this starting frame: ${frame.width} × ${frame.height}.` : "Siluet does not open frame links, so it cannot check this one."} A clip Poyo.ai returns larger is still charged and stays with Poyo.ai.`;
}

// The Mini API reference lists the same image limits for both roles. See the page and digest
// bound by providers/toapis/video-rows.ts.
const miniFrameRouting = [
	keyframeDisclosures[0],
	keyframeDisclosures[1],
	"ToAPIs offers an optional verified likeness group for frames depicting real people. Siluet omits it, and portrait acceptance without it is unknown.",
	"ToAPIs keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.",
].join(" ");

function miniFrameStatement(input?: Readonly<Record<string, unknown>>) {
	const tier = input?.resolution;
	return `ToAPIs lists JPEG, PNG or WebP images up to 30 MB each, with aspect ratios from 2:5 to 5:2 and recommended dimensions of 300–6,000 px. Siluet never opens frame links to check those properties. ToAPIs does not say whether the selected ratio or the starting frame sets this clip's shape. At ${tier}, Siluet expects a starting frame within that shape range to produce a clip that fits Gallery's limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. Gallery checks the completed MP4. A larger billable clip stays with ToAPIs.`;
}

const miniPageUrl = "https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation";
const miniRetention =
	"ToAPIs keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.";

function miniReferenceFraming(input?: Readonly<Record<string, unknown>>) {
	const tier = input?.resolution;
	const ratio = input?.aspect_ratio;
	if (typeof tier !== "string" || typeof ratio !== "string") return null;
	const [width, height] = ratio.split(":").map(Number);
	const frame = frameAt(tier, width / height);
	return `At ${tier} and ${ratio}, Siluet expects a ${count(frame.width)} × ${count(frame.height)} clip. ToAPIs does not state exact pixel sizes for reference generation. Gallery checks the completed MP4 against its limits of ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels. A larger billable clip stays with ToAPIs.`;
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
	return {
		samePath: `Standard Seedance 2 Mini is the verified ToAPIs representative for optional seed and watermark on text-to-video. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}).`,
		scalarOptions: scalar,
		save: save
			? `${save} Gallery limits the video to 64 MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels.`
			: `Gallery limits the video to 64 MiB, ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} total pixels.`,
		evidence: row.page && { url: miniPageUrl, date: row.page.accessed },
	};
}

function miniReferenceWording(
	row: VideoQueueRow,
	kind: NonNullable<ReturnType<typeof seedanceReferenceKind>>,
	input?: Readonly<Record<string, unknown>>,
): Pick<
	DerivedVideoWording,
	"samePath" | "framing" | "routing" | "references" | "price" | "acceptance" | "evidence"
> {
	const video = kind === "video";
	const links = input?.video_with_roles;
	const multipleVideos = video && Array.isArray(links) && links.length > 1;
	const sharing = video
		? [
				multipleVideos
					? "Queue sends your prompt and each complete video reference URL, including signed queries, to ToAPIs. ToAPIs and its upstream processors can access those complete URLs and retrieve the full clips, including their soundtracks and metadata."
					: "Queue sends your prompt and the complete video reference URL, including its signed query, to ToAPIs. ToAPIs and its upstream processors can retrieve the full clip, including its soundtrack and metadata.",
				"Their access, retention and fetch timing are unknown. Signed links can expire while fetched copies persist. Use a new URL when the clip changes.",
			].join(" ")
		: "Queue sends your prompt and each complete image reference URL, including signed queries, to ToAPIs and possibly its upstream processors. Their access, retention and fetch timing are unknown. Signed links can expire while fetched copies persist. Use a new URL when an image changes.";
	const likeness =
		"ToAPIs offers an optional verified likeness group for media depicting real people. Siluet omits it, and portrait acceptance without it is unknown.";
	return {
		samePath: `Standard Seedance 2 Mini is the verified ToAPIs representative for ${video ? "one to three public video references" : "public image references"} in generation.`,
		evidence: row.page && { url: miniPageUrl, date: row.page.accessed },
		routing: [
			sharing,
			keyframeDisclosures[1],
			likeness,
			miniRetention,
			keyframeDisclosures[3],
		].join(" "),
		framing: miniReferenceFraming(input),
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
		acceptance: video
			? `I accept the unknown charge, sharing the complete video reference URL${multipleVideos ? "s" : ""} with ToAPIs and its upstream processors, and Gallery’s Save limits.`
			: "I accept the unknown charge, sharing the complete image reference URLs with ToAPIs and its upstream processors, and Gallery’s Save limits.",
	};
}

/** A model's own words on references Siluet cannot check (G8b). */
const referenceNotes: Readonly<Record<string, string>> = {
	"h3-max":
		"H3 Max accepts reference images shaped 1:1, 4:3, 3:4, 16:9, 9:16, 5:2 or 2:5. Siluet does not open reference links, so it cannot check their shape, format or file size, and Poyo.ai may refuse them. Poyo.ai rejects a request whose references it cannot use, and Siluet does not resend it.",
};

/**
 * The statements a reference request binds at Review (G8b): the frame Siluet
 * expects at the chosen tier and ratio, read from the cell's verdict, and that Poyo.ai states no
 * reference-mode frame size; the order promise or caveat; the prompt's names for the references
 * sent; and the model's own note. Null on a row without references.
 */
export function referenceStatements(
	row: Pick<VideoQueueRow, "key" | "references" | "cells">,
	input?: Readonly<Record<string, unknown>>,
) {
	const { references } = row;
	if (!references) return null;
	const fields = row.cells?.fields ?? [];
	const cell = Object.fromEntries(
		fields.map((field) => [field, input?.[field] as string | number | boolean]),
	);
	const verdict = cellVerdict(row.key.model, cell, {}, row.key.operation);
	const at = [input?.resolution, input?.aspect_ratio].filter((value) => value !== undefined);
	const frame =
		verdict.state === "offered"
			? `Gallery saves clips up to ${count(labelFrameLimits.edge)} px per edge and ${count(labelFrameLimits.area)} px. At ${at.join(" and ")}, Siluet expects a ${verdict.frame.width} × ${verdict.frame.height} clip, but Poyo.ai does not state reference-mode frame sizes. A clip outside Gallery's limits is still charged and stays with Poyo.ai.`
			: null;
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
	const verified = derivedVerifiedOperations.find(
		({ key }) =>
			key.provider === row.key.provider &&
			key.model === row.key.model &&
			key.operation === row.key.operation,
	);
	if (!verified) return null;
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
		const referenceKind = seedanceReferenceKind(row.key);
		return {
			samePath: `Same request path as verified Seedance 2.5 on ToAPIs. Options from ToAPIs' API reference read ${row.page?.accessed} (${row.page?.sha256.slice(0, 7)}). This model was not tested individually.`,
			routing: row.frames
				? miniFrameRouting
				: "The prompt is sent to ToAPIs for one potentially billable submission. ToAPIs may send it to upstream processors and keeps API call logs for 90 days by default. Generated video results are documented for 30 days, but original links may fail sooner. Fallback availability and price are unknown.",
			d4: [
				...(d4Wording("toapis", row.d4) ?? []),
				...(row.accountRegion ? [seedreamEligibilityNote] : []),
			],
			save: saveDisclosure({ save: row.save ?? null }),
			output: "ToAPIs returns one video. Gallery saves the verified MP4.",
			access: toapisAccessNote,
			framing: row.frames ? miniFrameStatement(input) : null,
			references: null,
			price: row.unpriced ?? null,
			...(referenceKind && miniReferenceWording(row, referenceKind, input)),
			...(isMiniTextVideo(row.key) && miniTextScalarWording(row, input)),
		};
	}
	return {
		samePath: verifiedSentence(row) ?? videoSamePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: videoOutputSentence,
		access: poyoAccessNote,
		framing: framingStatement(row, input, frame),
		references: referenceStatements(row, input),
		price: row.unpriced ?? null,
	};
}
