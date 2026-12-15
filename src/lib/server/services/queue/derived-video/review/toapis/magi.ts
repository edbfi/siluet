import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import type { DerivedVideoWording } from "../common";
import {
	toapisVideoPage,
	unknownTotalAcceptance,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";

export const magiFrameNote =
	"Match the starting frame to the selected ratio. If the ratios differ, the video may depart from the starting frame.";

export function magiWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const single = row.key.operation === "first-frame-to-video";
	return {
		samePath: `MAGI-2 is the offline ToAPIs representative for ${row.frames ? "first and last frames" : "text-to-video"}.${single ? " The starting-frame-only path was not tested individually." : ""} Offline tests do not establish live acceptance. ToAPIs API reference read ${row.page?.accessed} (${row.page?.sha256}).`,
		evidence: row.page && {
			url: `${toapisVideoPage}/magi-2/generation`,
			date: row.page.accessed,
			title: "MAGI-2 API reference",
		},
		d4: d4Wording("toapis", row.d4, row.key) ?? [],
		routing: [
			"Filtering and eligibility for model fallback are unknown.",
			input?.seed !== undefined && "A seed does not guarantee repeatability.",
			row.frames &&
				"ToAPIs receives the full links, including queries and fragments. It lists JPEG, PNG and WebP. Siluet checks only link syntax and count and never opens the images.",
		]
			.filter(Boolean)
			.join(" "),
		framing: `${videoLimits}${row.frames ? ` ${magiFrameNote}` : ""}`,
		output: `${unstatedCountDisclosure} ToAPIs specifies MP4 with optional audio. The codecs are unknown.`,
		save: saveDisclosure({ save: row.save ?? null }),
		access: toapisAccessNote,
		references: null,
		price:
			"ToAPIs bills per generated second even for silent video. It says the same billing rules apply to all modes, reference media are not billed separately and failed tasks are refunded. Siluet has no rate for MAGI-2.",
		acceptance: unknownTotalAcceptance,
	};
}
