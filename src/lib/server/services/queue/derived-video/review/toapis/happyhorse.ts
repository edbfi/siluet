import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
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

export function happyHorseReferenceWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
): DerivedVideoWording {
	const { page, title } = admittedText[row.key.model];
	const settings = referenceSummary(input, { images: input?.reference_images });
	return {
		samePath: `HappyHorse 1.1 image references were verified offline. Options from ToAPIs’ API reference read ${row.page?.accessed} (${row.page?.sha256}). Siluet infers MP4 from a text request checked at toapis.com. This operation has no live check at api.toapis.com. The two hosts may differ.`,
		routing: uncorrelatedDisclosure,
		d4: d4Wording("toapis", row.d4) ?? [],
		save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
		output: `Siluet expects one clip. ${unstatedCountDisclosure} ${checkedContainerDisclosure}`,
		access: toapisAccessNote,
		framing: settings
			? `${settings}. The images guide the content. ToAPIs chooses the pixels at the selected tier and ratio.`
			: null,
		references: [
			"Siluet sends the full links to ToAPIs in the order shown, including queries and fragments. The guide uses “image 1” in a prompt. ToAPIs does not guarantee that numbering or that it accepts repeated links.",
			"Siluet checks the links and their count. It never opens them and cannot verify the images. ToAPIs does not specify file or size limits for reference images.",
		],
		price: "Siluet has no rate for HappyHorse 1.1 image references.",
		scalarOptions: scalarWording(row, input),
		evidence: row.page && { url: page, date: row.page.accessed, title },
		acceptance: unknownTotalAcceptance,
	};
}
