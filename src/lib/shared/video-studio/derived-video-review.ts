// What a derived Poyo.ai text-to-video Review states and binds (catalog engine spec, "Families and
// admission", condition 5 and D6). Review shows each part, and the Review terms bind them, so a
// change to any of them makes an unclaimed Review stale.
import { derivedVerifiedOperations } from "../media-catalog/derived-verified";
import { poyoAccessNote } from "../media-catalog/eligibility";
import { d4Wording } from "../media-catalog/filtering";
import {
	type VideoQueueRow,
	videoQueueRevision,
	videoQueueRevisionDate,
} from "../media-catalog/video-queue";
import { labelFrameLimits } from "./frame-limits";
import { statedShape } from "./frame-shape";
import { saveDisclosure } from "./save-profile";

const schemaSentence = `Options from Poyo.ai's schema dated ${videoQueueRevisionDate} (${videoQueueRevision.slice(0, 7)}).`;

/** The family's verified representative, named on every derived video Review of an untested row. */
export const videoSamePathSentence = `Same request path as verified H3 Max on Poyo.ai. ${schemaSentence} This model was not tested individually.`;

/** What one derived video request returns and how Gallery keeps it. */
export const videoOutputSentence =
	"Poyo.ai returns one video for this request. Gallery saves it only as a complete MP4 file.";

export type DerivedVideoWording = {
	readonly samePath: string;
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

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: VideoQueueRow) {
	const verified = derivedVerifiedOperations.find(
		({ key }) => key.model === row.key.model && key.operation === row.key.operation,
	);
	if (!verified) return null;
	// The frame classes are the frames themselves, not options.
	const what = verified.classes.includes("frames")
		? verified.classes.includes("local frames")
			? "starting and ending frames from public links and local JPEG or PNG files"
			: "starting and ending frames from public links"
		: `${verified.classes.join(" and ")} options`;
	return `${row.key.model} is verified on Poyo.ai for ${what}. ${schemaSentence}`;
}

/**
 * Everything a derived video Review shows and binds besides the request and its price. `input`
 * is the request a frame row's statement reads; text rows ignore it. `frame` is a local starting
 * frame's checked size (G8c).
 */
export function derivedVideoWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	return {
		samePath: verifiedSentence(row) ?? videoSamePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: videoOutputSentence,
		access: poyoAccessNote,
		framing: framingStatement(row, input, frame),
	};
}
