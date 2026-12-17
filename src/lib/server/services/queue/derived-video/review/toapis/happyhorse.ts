import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { isHappyHorseFrame } from "../../../../../../shared/media-catalog/happyhorse";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { unknownVideoPriceAcceptance } from "../../../../../../shared/video-studio/seedance-review";
import { type DerivedVideoWording, referenceSummary } from "../common";
import {
	checkedContainerDisclosure,
	scalarWording,
	uncorrelatedDisclosure,
	unknownTotalAcceptance,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { admittedText } from "./model-pages";

export function happyHorseWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const { page, title } = admittedText[row.key.model];
	const frame = isHappyHorseFrame(row.key);
	const mode = frame ? "starting frames" : "image references";
	const settings = referenceSummary(input, { images: input?.reference_images });
	return {
		samePath: `HappyHorse 1.1 ${mode} were verified offline. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}). Siluet infers MP4 from a text request checked at toapis.com. This operation has no live check at api.toapis.com. The two hosts may differ.`,
		routing: uncorrelatedDisclosure,
		d4: d4Wording("toapis", row.d4) ?? [],
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
		output: `Siluet expects one clip. ${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
		access: toapisAccessNote,
		framing:
			frame && input
				? `${input.resolution} · ${input.duration} seconds. ${input.prompt ? "" : "Prompt omitted. "}ToAPIs chooses the output shape and ignores the aspect ratio setting.`
				: settings
					? `${settings}. The images guide the content. ToAPIs chooses the pixels at the selected tier and ratio.`
					: null,
		references: frame
			? [
					"Siluet sends the full starting frame link to ToAPIs, including the query and fragment. Siluet never opens the link and cannot verify the image.",
					"Use a JPEG (JPG), PNG, BMP or WebP up to 10 MB, with dimensions of at least 300 px and an aspect ratio between 2:5 and 5:2.",
				]
			: [
					"Siluet sends the full links to ToAPIs in the order shown, including queries and fragments. The guide uses “image 1” in a prompt. ToAPIs does not guarantee that numbering or that it accepts repeated links.",
					"Siluet checks the links and their count. It never opens them and cannot verify the images. ToAPIs does not specify file or size limits for reference images.",
				],
		price: `Siluet has no rate for HappyHorse 1.1 ${mode}.`,
		scalarOptions: scalarWording(row, frame && input?.metadata ? { ...input, seed: 0 } : input),
		evidence: row.page && { url: page, date: row.page.accessed, title },
		acceptance: frame ? unknownVideoPriceAcceptance : unknownTotalAcceptance,
	};
}
