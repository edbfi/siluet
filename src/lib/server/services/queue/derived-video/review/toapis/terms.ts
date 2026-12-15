import { seedreamEligibilityNote } from "../../../../../../shared/image-studio/seedream-options";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { isH3Frame } from "../../../../../../shared/media-catalog/h3-frames";
import { isHappyHorseReference } from "../../../../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../../../../shared/media-catalog/happywan";
import { isLegacyKlingFrame } from "../../../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../../../shared/media-catalog/magi";
import { isMuseKey } from "../../../../../../shared/media-catalog/muse";
import type { VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import { isViduFrame } from "../../../../../../shared/media-catalog/vidu-frames";
import { isMiniTextVideo } from "../../../../../../shared/video-studio/derived-video";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { seedanceReferenceKind } from "../../../../../../shared/video-studio/seedance-references";
import { fallbackPriceDisclosure } from "../../../../../../shared/video-studio/seedance-review";
import type { CheckedFrame, DerivedVideoWording } from "../common";
import { admittedVideoWording } from "./admission";
import { happyHorseReferenceWording } from "./happyhorse";
import { happyWanWording } from "./happywan";
import { klingFrameWording } from "./kling";
import { magiWording } from "./magi";
import { h3FrameWording } from "./minimax-h3";
import { museWording } from "./muse";
import {
	miniFrameStatement,
	miniMediaNotes,
	miniReferenceWording,
	miniTextScalarWording,
} from "./seedance-mini";
import { viduFrameWording } from "./vidu";

export function toapisWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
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
		routing: row.frames ? miniMediaNotes : fallbackPriceDisclosure,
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
		...(isMiniTextVideo(row.key) && miniTextScalarWording(row, input)),
		...admittedVideoWording(row, input),
		...(frame && {
			samePath: "Seedance 2 Mini uses the uploaded JPEG or PNG as the Starting frame.",
			acceptance: "I accept the unknown video total and Gallery’s Save limits.",
		}),
	};
}
