import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { statedShape } from "../../../../../../shared/video-studio/frame-shape";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import type { DerivedVideoWording } from "../common";
import {
	checkedContainerDisclosure,
	scalarWording,
	uncorrelatedDisclosure,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText, viduMetadataDisclosure } from "./model-pages";

export function viduFrameWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const { model, operation } = row.key;
	const admitted = admittedText[model];
	const pair = operation === "first-and-last-frame-to-video";
	const tier = String(input?.resolution);
	const range = statedShape(tier);
	const settings = input
		? ` · ${input.duration} ${input.duration === 1 ? "second" : "seconds"} · audio ${input.audio ? "on" : "off"}`
		: "";
	const coverage =
		model === "viduq3-pro"
			? ""
			: " Turbo is contract-covered. It has no individual browser journey.";
	return {
		samePath: `${model}${settings} · ${pair ? "2 frames" : "1 frame"}`,
		evidence: row.page && { url: admitted.page, date: row.page.accessed, title: admitted.title },
		routing: `Vidu Q3 Pro is the offline representative for ${operation}.${coverage} ${viduMetadataDisclosure} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}). Only this model’s December 9 text check at toapis.com supports the MP4 inference. Neither frame mode has been tested live on either host. Equivalence with api.toapis.com is unconfirmed.`,
		output: `Siluet expects one clip. ${unstatedCountDisclosure} ${checkedContainerDisclosure} A lost or invalid reply can leave a charged job untracked. ${uncorrelatedDisclosure}`,
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits} Gallery checks the delivered MP4 for SDR AVC with optional AAC-LC and limits its metadata (moov) to 4 MiB.`,
		framing: `ToAPIs chooses the pixels and does not specify whether the requested ratio or starting image sets the shape.${range ? ` At ${tier}, Siluet recommends a starting frame between ${range.label}.` : ""}${pair ? " Use matching shapes. ToAPIs gives no mismatch rule." : ""}`,
		scalarOptions: [...scalarWording(row, input), "ToAPIs gives no seed bounds."],
		d4: d4Wording("toapis", row.d4) ?? [],
		access: toapisAccessNote,
		references: [
			"ToAPIs receives the full links, including queries and fragments. Siluet never opens them and cannot verify their contents or continued availability.",
			"Use public HTTPS links up to 2,048 UTF-8 bytes each. ToAPIs gives no image format, file size or shape limits.",
		],
		price:
			"A listing does not confirm entitlement or available funds. Price depends on the model, resolution and generation type. The bundled price list has no rate for these requests.",
		acceptance: unknownVideoPriceAcceptance,
	};
}
