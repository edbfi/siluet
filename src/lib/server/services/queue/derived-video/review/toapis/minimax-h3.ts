import { seedreamEligibilityNote } from "../../../../../../shared/image-studio/seedream-options";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import type { DerivedVideoWording } from "../common";
import { checkedContainerDisclosure, scalarWording, videoLimits } from "./disclosures";
import { admittedText } from "./model-pages";

export function h3FrameWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const admitted = admittedText[row.key.model];
	const paired = row.frames?.length === 2;
	const coverage =
		row.key.model === "MiniMax-H3-Max"
			? " This mode is contract-covered and was not tested individually with ToAPIs."
			: row.key.model === "MiniMax-H3"
				? ""
				: " This mode is contract-covered and was not tested individually.";
	return {
		samePath: `MiniMax-H3 Standard is the offline representative for ${row.key.operation}.${coverage} ToAPIs API reference read ${row.page?.accessed} (${row.page?.sha256}). Siluet infers MP4 only from this model’s December 9 text check at toapis.com. Siluet has no live check for frame requests or for this model at api.toapis.com. The two hosts may differ.`,
		evidence: row.page && { url: admitted.page, date: row.page.accessed, title: admitted.title },
		output: `Siluet expects one clip. ToAPIs does not state how many clips this model returns. If it returns more than one, Siluet saves none. ${checkedContainerDisclosure}`,
		routing: admitted.routing ?? undefined,
		d4: [...(d4Wording("toapis", row.d4) ?? []), seedreamEligibilityNote],
		access: toapisAccessNote,
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits} Gallery checks for SDR AVC with optional AAC-LC and limits the MP4 metadata (moov) to 4 MiB.`,
		framing: `ToAPIs automatically follows the input shape and chooses the pixels.${paired ? " Use matching shapes. ToAPIs does not explain how it handles different shapes." : ""}`,
		scalarOptions: scalarWording(row, input),
		references: [
			"ToAPIs receives the full links, including queries and fragments. Siluet never opens them and cannot verify the images. Use JPEG, PNG, WebP, HEIC or HEIF up to 30 MB each, 256–5,760 px per edge and a width-to-height ratio from 2:5 to 5:2.",
			"A model listing does not confirm entitlement or available funds. After a lost reply, Siluet can check the submission by business ID. The guide suggests this lookup works, but it may fail. Siluet never resubmits.",
		],
		price: "The bundled price list has no rate for MiniMax H3 frame requests.",
		acceptance: unknownVideoPriceAcceptance,
	};
}
