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
};

/** A verified representative's own sentence: the classes it was verified for. */
function verifiedSentence(row: VideoQueueRow) {
	const verified = derivedVerifiedOperations.find(
		({ key }) => key.model === row.key.model && key.operation === row.key.operation,
	);
	if (!verified) return null;
	return `${row.key.model} is verified on Poyo.ai for ${verified.classes.join(" and ")} options. ${schemaSentence}`;
}

/** Everything a derived video Review shows and binds besides the request and its price. */
export function derivedVideoWording(row: VideoQueueRow): DerivedVideoWording {
	return {
		samePath: verifiedSentence(row) ?? videoSamePathSentence,
		d4: d4Wording("poyo", row.d4) ?? [],
		save: saveDisclosure({ save: row.save ?? null }),
		output: videoOutputSentence,
		access: poyoAccessNote,
	};
}
