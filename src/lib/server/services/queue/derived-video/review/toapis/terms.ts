import { seedreamEligibilityNote } from "../../../../../../shared/image-studio/seedream-options";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { isFlashFrame } from "../../../../../../shared/media-catalog/flash-frames";
import { isH3Frame } from "../../../../../../shared/media-catalog/h3-frames";
import { isHappyHorseReference } from "../../../../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../../../../shared/media-catalog/happywan";
import { isLegacyKlingFrame } from "../../../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../../../shared/media-catalog/magi";
import { isMuseKey } from "../../../../../../shared/media-catalog/muse";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { miniTextKey } from "../../../../../../shared/media-catalog/toapis-mini";
import { isViduFrame } from "../../../../../../shared/media-catalog/vidu-frames";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { seedanceReferenceKind } from "../../../../../../shared/video-studio/seedance-references";
import {
	fallbackPriceDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../../../../shared/video-studio/seedance-review";
import type { CheckedFrame, DerivedVideoWording } from "../common";
import { admittedVideoWording } from "./admission";
import { scalarWording, unstatedCountDisclosure, videoLimits } from "./disclosures";
import { happyHorseReferenceWording } from "./happyhorse";
import { happyWanWording } from "./happywan";
import { klingFrameWording } from "./kling";
import { magiWording } from "./magi";
import { h3FrameWording } from "./minimax-h3";
import { admittedText } from "./model-pages";
import { museWording } from "./muse";
import {
	miniFrameStatement,
	miniReferenceWording,
	miniScalarWording,
	seedanceMediaNotes,
} from "./seedance-mini";
import { viduFrameWording } from "./vidu";

export function toapisWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	if (isFlashFrame(row.key)) {
		const guide = admittedText[row.key.model];
		const paired = row.key.operation === "first-and-last-frame-to-video";
		return {
			acceptance: unknownVideoPriceAcceptance,
			references: null,
			samePath: `Siluet verified Seedance 2.5 Flash with starting and ending frames in offline fixtures.${paired ? "" : " Starting frame alone uses the same path and was not tested separately for recovery."} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
			evidence: row.page && { url: guide.page, title: guide.title, date: row.page.accessed },
			routing: `${seedanceMediaNotes} If the primary download is inaccessible, Gallery can try a backup link for the same clip. This does not start another generation or extend the expiry.`,
			framing:
				"Adaptive · ToAPIs chooses the clip’s shape and receives each complete link, including the signed query. Use JPEG, PNG or WebP up to 30 MB each, between 2:5 and 5:2, preferably 300–6,000 px per edge. Siluet never opens frame links to check them. A mismatch between prompt and media can fail after submission.",
			scalarOptions: [
				...(typeof input?.duration === "number"
					? [`${input.duration} seconds · 24 fps · Audio ${input.generate_audio ? "on" : "off"}.`]
					: []),
				...scalarWording(row, input),
			],
			d4: [seedreamEligibilityNote],
			output: unstatedCountDisclosure,
			access: toapisAccessNote,
			price:
				"ToAPIs reserves an estimated token deposit at submission and settles on the actual total tokens used. The total charge is unknown.",
			save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
		};
	}
	if (isH3Frame(row.key)) return h3FrameWording(row, input);
	if (isLegacyKlingFrame(row.key)) return klingFrameWording(row, input);
	if (isViduFrame(row.key)) return viduFrameWording(row, input);
	if (isHappyHorseReference(row.key)) return happyHorseReferenceWording(row, input);
	if (isHappyWanKey(row.key)) return happyWanWording(row, input);
	if (isMagiKey(row.key)) return magiWording(row, input);
	if (isMuseKey(row.key)) return museWording(row, input);
	const referenceKind = seedanceReferenceKind(row.key);
	return {
		samePath: `Same request path as verified Seedance 2.5 on ToAPIs. Options from ToAPIs' API reference read ${row.page?.accessed} (${row.page?.sha256.slice(0, 7)}). This model was not tested individually.`,
		routing: row.frames ? seedanceMediaNotes : fallbackPriceDisclosure,
		d4: [
			...(d4Wording("toapis", row.d4) ?? []),
			...(row.accountRegion ? [seedreamEligibilityNote] : []),
		],
		save: saveDisclosure({ save: row.save ?? null }),
		output: "ToAPIs returns one video. Gallery saves the verified MP4.",
		access: toapisAccessNote,
		framing: row.frames ? miniFrameStatement(frame) : null,
		references: null,
		price: row.unpriced ?? null,
		...(referenceKind && miniReferenceWording(row, referenceKind, input)),
		...(row.key.model === miniTextKey.model && miniScalarWording(row, input)),
		...admittedVideoWording(row, input),
		...(frame && {
			samePath: "Seedance 2 Mini uses the uploaded JPEG or PNG as the Starting frame.",
			acceptance: "I accept the unknown video total and Gallery’s Save limits.",
		}),
	};
}
