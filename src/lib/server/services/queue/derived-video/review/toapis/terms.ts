import { isExtMedia, isExtMixed } from "#lib/shared/media-catalog/seedance-ext.ts";
import { seedreamEligibilityNote } from "../../../../../../shared/image-studio/seedream-options";
import { d4Wording } from "../../../../../../shared/media-catalog/filtering";
import { isFlashFrame } from "../../../../../../shared/media-catalog/flash-frames";
import { isH3Frame } from "../../../../../../shared/media-catalog/h3-frames";
import {
	isHappyHorseFrame,
	isHappyHorseReference,
} from "../../../../../../shared/media-catalog/happyhorse";
import { isHappyWanKey } from "../../../../../../shared/media-catalog/happywan";
import { isLegacyKlingFrame } from "../../../../../../shared/media-catalog/legacy-kling-frames";
import { isMagiKey } from "../../../../../../shared/media-catalog/magi";
import { sameQueueKey, type VideoQueueRow } from "../../../../../../shared/media-catalog/queue-row";
import { toapisAccessNote } from "../../../../../../shared/media-catalog/review-evidence";
import {
	isSeedance2Frame,
	isSeedance2Text,
} from "../../../../../../shared/media-catalog/seedance-2-frames";
import { isKlingOmniMedia } from "../../../../../../shared/media-catalog/toapis-kling-omni";
import { isKling4Media } from "../../../../../../shared/media-catalog/toapis-kling4";
import { miniTextKey } from "../../../../../../shared/media-catalog/toapis-mini";
import { flashTextKey } from "../../../../../../shared/media-catalog/toapis-video-rows";
import { isWan26Frame } from "../../../../../../shared/media-catalog/toapis-wan26";
import { isViduFrame } from "../../../../../../shared/media-catalog/vidu-frames";
import { saveDisclosure } from "../../../../../../shared/video-studio/save-profile";
import { seedanceReferenceKind } from "../../../../../../shared/video-studio/seedance-references";
import {
	fallbackPriceDisclosure,
	seedanceSearchDisclosure,
	unknownVideoPriceAcceptance,
} from "../../../../../../shared/video-studio/seedance-review";
import type { CheckedFrame, DerivedVideoWording } from "../common";
import { admittedVideoWording } from "./admission";
import {
	scalarWording,
	unknownTotalAcceptance,
	unstatedCountDisclosure,
	videoLimits,
} from "./disclosures";
import { happyHorseWording } from "./happyhorse";
import { happyWanWording } from "./happywan";
import { klingMediaWording } from "./kling";
import { magiWording } from "./magi";
import { h3FrameWording } from "./minimax-h3";
import { admittedText, seedanceAdaptiveFraming } from "./model-pages";
import {
	miniFrameStatement,
	miniReferenceWording,
	miniScalarWording,
	seedance2PageUrl,
	seedance2Scalars,
	seedanceMediaNotes,
} from "./seedance-mini";
import { viduFrameWording } from "./vidu";
import { wan26FrameWording } from "./wan26";

const singleSubmissionAcceptance =
	"I accept Gallery’s Save limits and the risk of a charge for an unsaved clip. I authorize one submission with no uploads or retries.";
const seedance2Count = `${unstatedCountDisclosure} If several clips arrive, Jobs keeps no result links.`;
const frameRouting = `${seedanceMediaNotes} If the primary download is inaccessible, Gallery can try a backup link for the same clip. This does not start another generation or extend the expiry.`;
export const frameDeposit =
	"ToAPIs reserves an estimated token deposit at submission and settles on the actual total tokens used. The total charge is unknown.";
function frameSettings(input?: Readonly<Record<string, unknown>>, smart = false) {
	if (typeof input?.duration !== "number") return [];
	const duration = smart ? "Smart duration" : `${input.duration} seconds`;
	return [`${duration} · 24 fps · Audio ${input.generate_audio ? "on" : "off"}.`];
}

export function toapisWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	const terms = operationWording(row, input, frame);
	if (!row.fields.some(({ wire }) => wire === "tools")) return terms;
	const search = input?.tools !== undefined;
	const fast = isSeedance2Text(row.key) && row.key.model === "seedance-2-fast";
	const smart = input?.duration === -1 && (fast || sameQueueKey(row.key, flashTextKey));
	const deposit = smart
		? `Smart duration. BytePlus says the model chooses ${fast ? "4–15 whole" : "4–30"} seconds. The actual clip can differ. ToAPIs reserves an estimated token deposit for ${fast ? 15 : 30} seconds plus a 10% buffer and adjusts the charge to actual token usage on completion. The total charge is unknown.`
		: frameDeposit;
	return {
		...terms,
		scalarOptions: [...(terms.scalarOptions ?? []), ...seedanceSearchDisclosure(search)],
		price: search
			? `${deposit} No web search rate is published. Check provider billing for the final charge.`
			: smart
				? deposit
				: terms.price,
	};
}

function operationWording(
	row: VideoQueueRow,
	input?: Readonly<Record<string, unknown>>,
	frame?: CheckedFrame,
): DerivedVideoWording {
	if (isExtMedia(row.key)) {
		const sent = (wire: string) => {
			const list = input?.[wire];
			return Array.isArray(list) ? list.length : 0;
		};
		const mixed = isExtMixed(row.key);
		const count = sent("reference_images");
		const counted = (n: number, name: string) => n && `${n} ${name}${n === 1 ? "" : "s"}`;
		const source = admittedText[row.key.model];
		return {
			samePath: [
				"Seedance 2.5 Ext is the offline representative for image references and recovery.",
				row.key.model === "seedance-2-ext" &&
					"Seedance 2 Ext shares this path without an individual lifecycle check.",
				mixed && "Videos and audio use the same request, recovery and Save checks.",
				`ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
			]
				.filter(Boolean)
				.join(" "),
			evidence: row.page && { url: source.page, date: row.page.accessed, title: source.title },
			routing:
				"ToAPIs receives the full links, including signed queries. Siluet never opens them. After a lost reply, use Check submission in Jobs. Siluet checks the business ID and never resubmits.",
			framing: mixed
				? "The references guide the result. ToAPIs states no length, size or format for videos and audio, and does not guarantee acceptance of repeats or how the order affects the result. Siluet does not save a returned link that matches a video or audio file you submitted. If ToAPIs returns a copy of one from a new address, Siluet cannot tell it from a result and may save it as the result."
				: "Images guide the clip. ToAPIs does not guarantee acceptance of repeats or how the order affects the result.",
			scalarOptions: [
				`720p · Size ${input?.size} · ${input?.seconds} seconds · ${
					mixed
						? [
								counted(count, "image"),
								counted(sent("video_with_roles"), "video"),
								counted(sent("audio_with_roles"), "audio file"),
							]
								.filter(Boolean)
								.join(", ")
						: `${count} reference image${count === 1 ? "" : "s"}`
				}.`,
			],
			references: null,
			d4: [...(d4Wording("toapis", row.d4) ?? []), seedreamEligibilityNote],
			save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
			output: `${unstatedCountDisclosure} Multiple clips leave no links in Jobs.`,
			price: "ToAPIs gives no exact rate for this selection.",
			access: toapisAccessNote,
			acceptance: unknownTotalAcceptance,
			terms: singleSubmissionAcceptance,
		};
	}
	if (isSeedance2Text(row.key)) {
		const fast = row.key.model === "seedance-2-fast";
		const edition = fast ? "Fast" : "Standard";
		const smart = fast && input?.duration === -1;
		// The Fast guide gives the deposit for Smart. BytePlus gives the output bound.
		const save = smart && row.save ? { ...row.save, basis: "upstream" as const } : row.save;
		return {
			samePath: [
				"Siluet tested the full text-to-video request and recovery process offline on Seedance 2 Standard.",
				fast && "Fast shares this path and was not tested individually through that full process.",
				`ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
			]
				.filter(Boolean)
				.join(" "),
			evidence: row.page && { url: seedance2PageUrl, date: row.page.accessed },
			references: null,
			routing: `${fallbackPriceDisclosure} If the primary download is inaccessible, Gallery can try a backup link for the same clip without extending expiry. After a lost reply Siluet checks the business ID and never resubmits.`,
			framing:
				(fast ? seedanceAdaptiveFraming("Fast", input) : undefined) ??
				"Siluet uses BytePlus sizes to check these choices. ToAPIs may deliver different dimensions or codecs.",
			scalarOptions: [
				`Seedance 2 ${edition} · Text to video · ${input?.resolution} · ${input?.aspect_ratio}.`,
				...frameSettings(input, smart),
				...seedance2Scalars(edition, input),
			],
			d4: [seedreamEligibilityNote],
			output: seedance2Count,
			access: toapisAccessNote,
			price: `${frameDeposit} Any displayed unit rate is the advertised global rate. Your account or region may have a different rate.`,
			save: `${saveDisclosure({ save: save ?? null })} ${videoLimits}`,
			acceptance: unknownTotalAcceptance,
			terms: singleSubmissionAcceptance,
		};
	}
	if (isSeedance2Frame(row.key)) {
		const fast = row.key.model === "seedance-2-fast";
		const paired = row.key.operation === "first-and-last-frame-to-video";
		const tests = [
			"Siluet tested the full request and recovery process offline on Seedance 2 Standard with starting and ending frames.",
			(fast || !paired) &&
				"This operation uses the same path and was not tested individually through that full process.",
			fast &&
				!paired &&
				"Siluet also tested Save and offline reopen for Fast with a starting frame.",
			`ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
		];
		return {
			acceptance: unknownVideoPriceAcceptance,
			references: null,
			samePath: tests.filter(Boolean).join(" "),
			evidence: row.page && { url: seedance2PageUrl, date: row.page.accessed },
			routing: frameRouting,
			framing: `ToAPIs receives each complete link, including the signed query. ${miniFrameStatement()}`,
			scalarOptions: [
				...frameSettings(input),
				...seedance2Scalars(fast ? "Fast" : "Standard", input),
			],
			d4: [seedreamEligibilityNote],
			output: seedance2Count,
			access: toapisAccessNote,
			price: frameDeposit,
			save: saveDisclosure({ save: row.save ?? null }),
		};
	}
	if (isFlashFrame(row.key)) {
		const guide = admittedText[row.key.model];
		const paired = row.key.operation === "first-and-last-frame-to-video";
		return {
			acceptance: unknownVideoPriceAcceptance,
			references: null,
			samePath: `Siluet verified Seedance 2.5 Flash with starting and ending frames in offline fixtures.${paired ? "" : " Starting frame alone uses the same path and was not tested separately for recovery."} ToAPIs guide read ${row.page?.accessed} (${row.page?.sha256}).`,
			evidence: row.page && { url: guide.page, title: guide.title, date: row.page.accessed },
			routing: frameRouting,
			framing:
				"Adaptive · ToAPIs chooses the clip’s shape and receives each complete link, including the signed query. Use JPEG, PNG or WebP up to 30 MB each, between 2:5 and 5:2, preferably 300–6,000 px per edge. Siluet never opens frame links to check them. A mismatch between prompt and media can fail after submission.",
			scalarOptions: [...frameSettings(input), ...scalarWording(row, input)],
			d4: [seedreamEligibilityNote],
			output: unstatedCountDisclosure,
			access: toapisAccessNote,
			price: frameDeposit,
			save: `${saveDisclosure({ save: row.save ?? null })} ${videoLimits}`,
		};
	}
	if (isWan26Frame(row.key)) return wan26FrameWording(row, input);
	if (isH3Frame(row.key)) return h3FrameWording(row, input);
	if (isKlingOmniMedia(row.key) || isKling4Media(row.key) || isLegacyKlingFrame(row.key))
		return klingMediaWording(row, input);
	if (isViduFrame(row.key)) return viduFrameWording(row, input);
	if (isHappyHorseReference(row.key) || isHappyHorseFrame(row.key))
		return happyHorseWording(row, input);
	if (isHappyWanKey(row.key)) return happyWanWording(row, input);
	if (isMagiKey(row.key)) return magiWording(row, input);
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
