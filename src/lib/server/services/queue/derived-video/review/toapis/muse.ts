import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { museCombinedMiB } from "../../../../../../shared/media-catalog/muse";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import type { DerivedVideoWording } from "../common";
import { toapisFraming, toapisVideoPage, unknownTotalAcceptance } from "./disclosures";

// Only offline fixtures resolve the held Muse descriptors.
export function museWording(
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
