import {
	firstFrameBasis,
	firstFrameFraming,
	hailuoFrameNote,
	kling21FrameNote,
	klingTurboFrameNote,
} from "#lib/server/providers/poyo/catalog/frames/first-frame.ts";
import {
	klingO3Framing,
	klingO3StartFraming,
} from "#lib/server/providers/poyo/catalog/video/kling30-pair.ts";
import { flashEditAdmission, flashEditBlocker } from "#lib/server/providers/toapis/flash-edit.ts";
import {
	flashFrameCandidates,
	flashFrameEvidenceProblem,
} from "#lib/server/providers/toapis/video/flash-frames.ts";
import {
	happyHorseCandidate,
	happyHorseEvidenceProblem,
	happyHorseFrameCandidate,
} from "#lib/server/providers/toapis/video/happyhorse.ts";
import {
	happyWanCandidates,
	happyWanEvidenceProblem,
} from "#lib/server/providers/toapis/video/happywan.ts";
import {
	klingFrameCandidates,
	klingFrameEvidenceProblem,
} from "#lib/server/providers/toapis/video/kling-frames.ts";
import { magiCandidates, magiEvidenceProblem } from "#lib/server/providers/toapis/video/magi.ts";
import {
	h3FrameCandidates,
	h3FrameEvidenceProblem,
} from "#lib/server/providers/toapis/video/minimax-h3.ts";
import { isDerivedSeedanceText } from "#lib/server/providers/toapis/video/seedance-2-text.ts";
import { toapisVideoQueueRowFor } from "#lib/server/providers/toapis/video-rows.ts";
import {
	localExtensionQualified,
	localFlashMp4Qualified,
	localMiniMp4Qualified,
	localMp4AudioQualified,
	localMp4Qualified,
} from "#lib/server/services/file-edit/mp4-qualification.ts";
import {
	kling4ImageHint,
	kling4ReferenceGuide,
	klingFrameHints,
	klingOmniReferenceHints,
} from "#lib/server/services/queue/derived-video/review/toapis/kling.ts";
import { magiFrameNote } from "#lib/server/services/queue/derived-video/review/toapis/magi.ts";
import { extensionHolds } from "#lib/server/services/video-studio/extension-holds.ts";
import { priceCopy } from "#lib/shared/image-studio/price-copy.ts";
import { isFlashFrame } from "#lib/shared/media-catalog/flash-frames.ts";
import { isGeminiOmniFrame } from "#lib/shared/media-catalog/gemini-omni.ts";
import { hailuo02Key, hailuo23Key, isHailuoFrame } from "#lib/shared/media-catalog/hailuo.ts";
import { isHappyHorseFrame } from "#lib/shared/media-catalog/happyhorse.ts";
import { isKlingNegativePrompt } from "#lib/shared/media-catalog/legacy-kling-frames.ts";
import { isMagiKey } from "#lib/shared/media-catalog/magi.ts";
import {
	modelGroups,
	parsePickerToken,
	queuedVideoChoices,
	type ReviewOnlyRow,
	reviewOnlyVideoRows,
} from "#lib/shared/media-catalog/picker.ts";
import type {
	VideoComposerRow,
	VideoQueueOperation,
	VideoQueueRow,
} from "#lib/shared/media-catalog/queue-row.ts";
import { releasedVideoOperations, seedanceOperation } from "#lib/shared/media-catalog/registry.ts";
import {
	isSeedance2FrameModel,
	seedance2FrameModels,
} from "#lib/shared/media-catalog/seedance-2-frames.ts";
import { isExtReference } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isGrokFrame } from "#lib/shared/media-catalog/toapis-grok-frames.ts";
import {
	geminiOmni11TextKey,
	geminiOmniFrames,
	geminiOmniTextKey,
} from "#lib/shared/media-catalog/toapis-video-rows.ts";
import { isWan26Frame, isWan26Generation } from "#lib/shared/media-catalog/toapis-wan26.ts";
import type * as videoQueue from "#lib/shared/media-catalog/video-queue.ts";
import { isViduFrame, viduModels } from "#lib/shared/media-catalog/vidu-frames.ts";
import {
	localImageLimit,
	maxMp4AttachedBytes,
	maxMp4SentBytes,
} from "#lib/shared/media-staging/limits.ts";
import { providerIds, providerNames } from "#lib/shared/providers/connections.ts";
import { imageFrameHints } from "#lib/shared/video-studio/keyframes.ts";
import { kling21StartTier } from "#lib/shared/video-studio/kling21.ts";
import { klingO3PairTier, klingO3StartTier } from "#lib/shared/video-studio/kling30-pair.ts";
import { klingTurboStartTier } from "#lib/shared/video-studio/kling30-turbo.ts";
import {
	frameUploadGuidance,
	poyoFrameHint,
	poyoFrameNote,
} from "#lib/shared/video-studio/poyo-frames.ts";
import { isPoyoHailuoStart } from "#lib/shared/video-studio/poyo-hailuo.ts";
import { referenceHints } from "#lib/shared/video-studio/reference-hints.ts";
import { unknownVideoPriceAcceptance } from "#lib/shared/video-studio/seedance-review.ts";
import {
	editAcceptance,
	flashSourceHint,
	sourceClipHint,
} from "#lib/shared/video-studio/source-edit.ts";
import ledger from "../../../../../docs/media-catalog.v1.json";
import {
	extMixedComposer,
	extReferenceRows,
} from "../../../shared/media-catalog/toapis-video-rows";
import { isMuseVideoStart } from "../../../shared/video-studio/muse-video";
import {
	grokFrameCandidates,
	grokFrameEvidenceProblem,
	grokReferenceCandidate,
	grokReferenceEvidenceProblem,
} from "../../providers/toapis/video/grok";
import {
	klingOmniFrameCandidates,
	klingOmniMediaEvidenceProblem,
	klingOmniReferenceCandidate,
} from "../../providers/toapis/video/kling-omni-frames";
import {
	kling4MediaEvidenceProblem,
	kling4ReferenceCandidates,
	klingFlashFrameCandidate,
} from "../../providers/toapis/video/kling4-media";
import {
	extDescriptorFor,
	extEvidenceProblem,
	extMixedRow,
	qualifiedExtReferences,
} from "../../providers/toapis/video/seedance-ext";
import { wan26Hints } from "../queue/derived-video/review/toapis/wan26";

const operationNames: Record<VideoQueueOperation, string> = {
	"text-to-video": "Text to video",
	"first-frame-to-video": "Animate a still",
	"first-and-last-frame-to-video": "First and last frame",
	"reference-to-video": "Guide with reference images",
	"image-reference-to-video": "Guide with reference images",
	"video-reference-to-video": "Guide with reference videos",
	"multimodal-reference-to-video": "Guide with images and audio",
};

/** Operations that take more or fewer kinds of input than their usual name says. */
const modeNames: Partial<Record<string, string>> = {
	[`${extMixedComposer.key.model} ${extMixedComposer.key.operation}`]:
		"Guide with images, videos and audio",
};

const flashMp4 = localMp4Qualified && localFlashMp4Qualified;
const miniMp4 = localMp4Qualified && localMp4AudioQualified && localMiniMp4Qualified;
const mp4Limits = `Attach up to ${maxMp4AttachedBytes / 1_000_000} MB per file. Each prepared copy must fit ${maxMp4SentBytes / 1_000_000} MB.`;
const releasedFamilies = ["seedance", "hailuo"];
// A derived row is listed once, in its own Queue or Review-only group. A model with a
// shipped operation keeps its route here; its derived frame operations are its modes (G8).
const shipped = new Set(releasedVideoOperations.map(({ key }) => `${key.provider} ${key.model}`));
const videoChoices = queuedVideoChoices
	.filter(({ provider, model }) => provider !== "poyo" || !shipped.has(`${provider} ${model}`))
	.map(({ provider, model }) => ({ provider, model }));
const poyoSeedance = [...queuedVideoChoices, ...reviewOnlyVideoRows].find(
	({ provider, model }) => provider === "poyo" && model === "seedance-2.5",
);
// The note beside ToAPIs describes the Poyo.ai choices in picker order.
function poyoVideoHint(rows: typeof videoQueue.videoComposerRows) {
	if (!poyoSeedance) return "";
	const { queue, operations, reason } = poyoSeedance;
	if (!queue?.length) return `Poyo.ai Seedance 2.5 is Review only: ${reason}.`;
	const modes = new Intl.ListFormat("en").format(
		rows
			.filter(({ key }) => key.provider === "poyo" && key.model === "seedance-2.5")
			.map(({ key }) => operationNames[key.operation]),
	);
	return `Poyo.ai Seedance 2.5 can queue ${modes}.${operations.length > queue.length ? ` Its other modes are Review only: ${reason}.` : ""}`;
}
const queueNotes = {
	price: priceCopy,
	files: {
		mp4: "The MP4 to upload exceeds 50 MB. Choose a smaller clip.",
		wav: "The WAV to upload exceeds 15 MB. Attach a smaller file or turn on metadata removal in Settings.",
		image: "exceeds Siluet's 10,000,000-byte prepared-file limit. Choose a smaller JPEG or PNG.",
		frame: "The Starting frame exceeds ToAPIs’ 30 MB upload limit. Choose a smaller file.",
		shape: "Choose a file with an aspect ratio between 2:5 and 5:2.",
		links: "This model does not take local frames yet. Use public links instead.",
	},
	seed: [
		"Use a whole number from -1 to 4,294,967,295 or leave this blank.",
		"Invalid seed. Enter a whole number from -1 to 4,294,967,295.",
	],
	access: [
		"Poyo.ai confirms account access through your balance check.",
		"access for this key is unverified until Poyo.ai accepts a request.",
	],
	cooldown: [
		"Nothing sent. Provider cooldown until ",
		". Retry this reviewed request after that time.",
	],
	listRates:
		"Public list rates can differ from the charge on your account. Task credits and wallet changes appear in Jobs.",
	unconfirmed: "The retry could not be confirmed. Check Jobs before queuing.",
	earlier: "Check Jobs for the earlier request.",
	newTotal: "Choose a new total longer than the replacement clip.",
	total: "Total length includes the source clip.",
	clipLimit: "The videos exceed 15 seconds in total. Choose shorter clips.",
	estimate: "I accept the estimate and Gallery Save limitations.",
	maximum: "I accept the maximum and Gallery Save limitations.",
	retry:
		"Retry sends the same Queue request. If it was already accepted, Retry returns the original job.",
	beforeQueue: "Review the prompt and settings before queuing one request.",
	unknown: "I accept that the generation price is unknown.",
	tooShort: "Choose a total longer than the new clip, then review the request.",
	expired: "Review expired. Review the request again before queuing.",
	expiredRetry:
		"The reviewed rates expired. Retry the interrupted request or check Jobs before reviewing again.",
	expiredRates: "The reviewed rates expired. Review the request again before queuing.",
	tooLarge: "This request exceeds 512 KiB. Shorten the links or prompt and review again.",
	notQueued: "The interrupted request was never queued. Nothing was sent.",
	retryFailed:
		"The retry could not be confirmed. Sign in again if needed, then check Jobs before queuing.",
	reviewAgain:
		"The interrupted request was never queued. Nothing was sent. Review the request again before queuing.",
	terms: "Review the current request and its terms again.",
	interrupted: "The Queue response was interrupted. Retry the same reviewed request or check Jobs.",
	unavailable: "Review is unavailable. Try again.",
};
const derived = new Set(
	[...queuedVideoChoices, ...reviewOnlyVideoRows]
		.map(({ provider, model }) => `${provider} ${model}`)
		.filter((key) => !shipped.has(key)),
);
const reviewRows = [
	...reviewOnlyVideoRows,
	...extensionHolds.filter(
		({ provider, model }) =>
			!shipped.has(`${provider} ${model}`) && !derived.has(`${provider} ${model}`),
	),
];
const firstFrameGuidance = new Map(
	Object.entries(firstFrameFraming).map(([model, framing]) => [
		model,
		{
			hold: framing.hold,
			kling4: framing.kling4,
			reviewDetail: framing.source
				? `${firstFrameBasis(framing)} Siluet has a starting-frame range at ${framing.tiers.join(" and ")}.`
				: undefined,
		},
	]),
);
const hints = {
	wan26: { link: wan26Hints.link, note: wan26Hints.note },
	miniLimit: `Choose a ${localImageLimit}. Its staged copy must fit ToAPIs’ 30 MB upload limit and 2:5 to 5:2 aspect range.`,
	magiNote: magiFrameNote,
	kling: Object.fromEntries(
		[...klingFrameCandidates, klingFlashFrameCandidate, ...klingOmniFrameCandidates].map(
			({ key }) => [key.model, klingFrameHints(key.model)],
		),
	),
	followingNote: "ToAPIs automatically follows the input shape.",
	grok: {
		link: "Public HTTP or HTTPS image link, up to 2,048 UTF-8 bytes. Siluet never opens it.",
		note: "Use JPEG, PNG, WebP or ICO up to 25 MiB, at least 8 px per side and 512 pixels total. Your account and mode can limit the duration and available ratios.",
	},
	flash: {
		link: "Public HTTP or HTTPS link to a JPEG, PNG or WebP image up to 30 MB. Links can use up to 2,048 UTF-8 bytes. Siluet never opens them.",
		note: "Adaptive · ToAPIs chooses the clip’s shape. Use images with an aspect ratio between 2:5 and 5:2, preferably 300–6,000 px per edge.",
	},
	h3Link:
		"Public HTTPS image URL, up to 2,048 UTF-8 bytes. ToAPIs accepts JPEG, PNG, WebP, HEIC and HEIF. Siluet never opens the link.",
	happyHorse: {
		link: "Public HTTPS link to a JPEG, PNG, BMP or WebP up to 10 MB. Use up to 2,048 UTF-8 bytes. Siluet never opens the link.",
		note: "Use dimensions of at least 300 px and an aspect ratio between 2:5 and 5:2. ToAPIs chooses the output shape. A prompt is optional and can guide motion and style.",
	},
	hailuoLink:
		"Public HTTPS link to a JPEG, PNG or WebP under 20 MB. Use up to 2,048 UTF-8 bytes per link. Siluet never opens it.",
	hailuoStart:
		"Use a short edge above 300 px and an aspect ratio between 2:5 and 5:2. ToAPIs chooses the output shape.",
	hailuoPair:
		"Use a short edge above 300 px and an aspect ratio between 2:5 and 5:2. ToAPIs follows the starting frame and crops a differently sized ending frame.",
	geminiNote:
		"ToAPIs uses the image to guide the video. It does not promise to reproduce the image as the first frame.",
	viduLink: "Public HTTPS link to a still image, up to 2,048 UTF-8 bytes. Siluet never opens it.",
	magiLink:
		"Public HTTPS image URL, up to 2,048 UTF-8 bytes. ToAPIs lists JPEG, PNG and WebP. Siluet never opens the link.",
	miniNote:
		"ToAPIs does not say whether the selected ratio or the starting frame sets the clip's shape.",
};
function frameGuidance(row: VideoComposerRow) {
	if (isPoyoHailuoStart(row.key)) return { link: poyoFrameHint, note: hailuoFrameNote };
	if (klingO3StartTier(row.key)) return { link: poyoFrameHint, note: klingO3StartFraming };
	if (klingO3PairTier(row.key)) return { link: poyoFrameHint, note: klingO3Framing };
	if (kling21StartTier(row.key)) return { link: poyoFrameHint, note: kling21FrameNote };
	if (klingTurboStartTier(row.key)) return { link: poyoFrameHint, note: klingTurboFrameNote };
	if (isMuseVideoStart(row.key))
		return {
			link: poyoFrameHint,
			note: "By default, Poyo.ai chooses the closest supported ratio to the starting frame. Choose a ratio to lock it.",
		};
	const firstFrame = firstFrameGuidance.get(row.key.model);
	if (row.key.provider === "poyo")
		return {
			link: poyoFrameHint,
			note:
				firstFrame?.kling4 && firstFrame.reviewDetail
					? firstFrame.reviewDetail
					: poyoFrameNote(row),
		};
	if (isHailuoFrame(row.key))
		return { link: hints.hailuoLink, note: row.following ? hints.hailuoPair : hints.hailuoStart };
	if (isWan26Frame(row.key)) return hints.wan26;
	if (isHappyHorseFrame(row.key)) return hints.happyHorse;
	if (isGeminiOmniFrame(row.key)) return { link: hints.viduLink, note: hints.geminiNote };
	if (isGrokFrame(row.key)) return hints.grok;
	if (isFlashFrame(row.key)) return hints.flash;
	if (isViduFrame(row.key)) return { link: hints.viduLink, note: hints.miniNote };
	if (isMagiKey(row.key)) return { link: hints.magiLink, note: hints.magiNote };
	const kling = hints.kling[row.key.model];
	if (kling) return kling;
	return row.following
		? { link: hints.h3Link, note: hints.followingNote }
		: { link: referenceHints.image, note: hints.miniNote };
}
const routes = ledger.families
	.filter((family) => releasedFamilies.includes(family.id))
	.map((family) => ({
		label: family.label,
		routes: family.models.flatMap((model) =>
			providerIds.flatMap((provider) =>
				model[provider].flatMap((id) => {
					if (derived.has(`${provider} ${id}`)) return [];
					// Each provider record answers for itself, so ToAPIs H3 Max never borrows Poyo's route.
					const operation = releasedVideoOperations.find(
						(entry) => entry.key.provider === provider && entry.key.model === id,
					);
					return {
						id,
						label: `${model.label} · ${providerNames[provider]}`,
						reason: operation
							? null
							: `Not available on ${providerNames[provider]} in this release`,
					};
				}),
			),
		),
	}));

// A changed shared source holds the whole model. A stale per-key note leaves its siblings live.
function sourceHolds<Row extends Pick<VideoQueueRow, "key">>(
	rows: readonly Row[],
	problem: (row: Row) => string | null,
) {
	const holds: ReviewOnlyRow[] = [];
	for (const row of rows) {
		const reason = problem(row)?.replace(/\.$/, "");
		if (!reason) continue;
		const existing = holds.find((hold) => hold.model === row.key.model && hold.reason === reason);
		if (existing) existing.operations.push(row.key.operation);
		else
			holds.push({
				provider: row.key.provider,
				model: row.key.model,
				media: "video",
				operations: [row.key.operation],
				reason,
			});
	}
	return holds;
}

// Only 2.5 Ext has this 30-position descriptor. Projection expansion preserves
// the table objects by identity. Do not mutate them or target unrelated rows.
function liveProjection(
	projection: typeof videoQueue.toapisVideoComposer,
	rows: typeof videoQueue.videoComposerRows,
) {
	const ext = rows.find(({ key }) => isExtReference(key) && key.model === "seedance-2.5-ext");
	const table = projection.tables?.references;
	if (!ext?.references || !table) return projection;
	const offered = qualifiedExtReferences(ext);
	if (offered === ext) return projection;
	return {
		...projection,
		tables: {
			...projection.tables,
			references: table.map((entry) => (entry === ext.references ? offered.references : entry)),
		},
	};
}

/** Select the requested model on the server and send only the compact projections to the page. */
export function prepareVideoComposer(
	{ poyoVideoComposer, toapisVideoComposer, videoComposerRows }: typeof videoQueue,
	requested: string | null,
) {
	const flashEditAvailable = flashEditBlocker(flashEditAdmission) === null;
	const selected = requested ? parsePickerToken(requested) : null;
	const initialReleased = releasedVideoOperations.find(
		({ key }) =>
			key.model === (selected?.model ?? requested) &&
			(!selected || key.provider === selected.provider),
	);
	const held: ReviewOnlyRow[] = [];
	// Text stays available when only a media operation has lost its evidence.
	const operationHolds = [
		...sourceHolds(extReferenceRows, ({ key }) => {
			const row = extDescriptorFor(key);
			return row ? extEvidenceProblem(row) : "Seedance Ext image references are on hold.";
		}),
		...sourceHolds([extMixedComposer], () => {
			const row = extMixedRow();
			return row
				? extEvidenceProblem(row)
				: "Seedance 2.5 Ext requests with videos or audio are on hold.";
		}),
		...sourceHolds([grokReferenceCandidate], grokReferenceEvidenceProblem),
		...sourceHolds(grokFrameCandidates, grokFrameEvidenceProblem),
		...sourceHolds(flashFrameCandidates, flashFrameEvidenceProblem),
		...sourceHolds(
			videoComposerRows.filter(
				({ key }) => isDerivedSeedanceText(key) && !isSeedance2FrameModel(key.model),
			),
			({ key }) =>
				toapisVideoQueueRowFor(key) ? null : "Seedance text requests require current evidence",
		),
		...sourceHolds(
			happyWanCandidates.filter((row) => row.references),
			happyWanEvidenceProblem,
		),
		...sourceHolds([happyHorseCandidate, happyHorseFrameCandidate], happyHorseEvidenceProblem),
		...sourceHolds(
			h3FrameCandidates.filter(({ key }) => key.model !== "MiniMax-H3-Max"),
			h3FrameEvidenceProblem,
		),
		...sourceHolds(
			[...klingOmniFrameCandidates, klingOmniReferenceCandidate],
			klingOmniMediaEvidenceProblem,
		),
		...sourceHolds(
			[klingFlashFrameCandidate, ...kling4ReferenceCandidates],
			kling4MediaEvidenceProblem,
		),
		...sourceHolds(klingFrameCandidates, klingFrameEvidenceProblem),
		...sourceHolds(
			videoComposerRows.filter(
				({ key }) => key.operation === "text-to-video" && isKlingNegativePrompt(key),
			),
			({ key }) =>
				toapisVideoQueueRowFor(key) ? null : "Kling text requests require current evidence",
		),
	];
	function checkModel<Row extends Pick<VideoQueueRow, "key">>(
		rows: readonly Row[],
		problem: (row: Row) => string | null,
	) {
		const holds = sourceHolds(rows, problem);
		const [first] = holds;
		if (first && first.operations.length === rows.length) held.push(first);
		else operationHolds.push(...holds);
	}
	for (const { provider, model } of [hailuo02Key, hailuo23Key])
		checkModel(
			videoComposerRows.filter(({ key }) => key.provider === provider && key.model === model),
			({ key }) =>
				toapisVideoQueueRowFor(key)
					? null
					: "Hailuo requests require current evidence for these operations",
		);
	for (const model of seedance2FrameModels)
		checkModel(
			videoComposerRows.filter(({ key }) => key.provider === "toapis" && key.model === model),
			({ key }) =>
				toapisVideoQueueRowFor(key)
					? null
					: "Seedance 2 requires current evidence for this operation",
		);
	checkModel(
		videoComposerRows.filter(({ key }) => isWan26Generation(key)),
		({ key }) =>
			toapisVideoQueueRowFor(key)
				? null
				: "Wan 2.6 requests for this operation require current evidence",
	);
	checkModel(magiCandidates, magiEvidenceProblem);
	for (const key of [geminiOmniTextKey, geminiOmni11TextKey])
		checkModel(
			[{ key }, ...geminiOmniFrames.filter((row) => row.key.model === key.model)],
			({ key }) =>
				toapisVideoQueueRowFor(key)
					? null
					: "Gemini Omni requests for these operations require current evidence",
		);
	// Text and frames share each guide but carry independent descriptor pins.
	for (const model of ["MiniMax-H3-Max", ...viduModels]) {
		const label = model === "MiniMax-H3-Max" ? "MiniMax H3 Max" : "Vidu Q3";
		checkModel(
			videoComposerRows.filter(({ key }) => key.provider === "toapis" && key.model === model),
			({ key }) =>
				toapisVideoQueueRowFor(key)
					? null
					: `${label} requests require current evidence for these operations`,
		);
	}
	const selectedHold = held.find(
		({ provider, model }) => selected?.provider === provider && selected.model === model,
	);
	const initialDerived =
		selected && !initialReleased && !selectedHold
			? videoComposerRows.find(
					({ key }) =>
						key.provider === selected.provider &&
						key.model === selected.model &&
						!operationHolds.some(
							(hold) =>
								hold.provider === key.provider &&
								hold.model === key.model &&
								hold.operations.includes(key.operation),
						),
				)?.key
			: undefined;
	const initialReviewOnly =
		selectedHold ??
		(!initialReleased && !initialDerived
			? reviewRows.find(
					({ provider, model, operations }) =>
						provider === (selected?.provider ?? "poyo") &&
						model === (selected?.model ?? requested) &&
						operations.includes("video-extension"),
				)
			: undefined);
	const queueVideoModels = held.length
		? videoChoices.filter(
				({ provider, model }) =>
					!held.some((row) => row.provider === provider && row.model === model),
			)
		: videoChoices;
	const reviews = held.length ? [...reviewRows, ...held] : reviewRows;
	return {
		operationNames,
		modeNames,
		operationHolds,
		referenceHints,
		frameHints: {
			poyoUploads: Object.fromEntries(
				videoComposerRows
					.filter((row) => row.key.provider === "poyo" && row.localFrames)
					.map(({ key }) => [key.model, frameUploadGuidance(key.model)]),
			),
			byRow: Object.fromEntries(
				videoComposerRows
					.filter((row) => row.frames)
					.map(
						(row) =>
							[
								`${row.key.provider}/${row.key.model}/${row.key.operation}`,
								frameGuidance(row),
							] as const,
					),
			),
			imageFrameHints,
			wanAudio: wan26Hints.audio,
			imageReferences: Object.fromEntries<{ link: string; guide?: string }>([
				["grok-video-1.5", { link: hints.grok.link }],
				[klingOmniReferenceCandidate.key.model, klingOmniReferenceHints],
				...kling4ReferenceCandidates.map(
					({ key }) => [key.model, { link: kling4ImageHint, guide: kling4ReferenceGuide }] as const,
				),
				...extReferenceRows.map(
					({ key }) =>
						[
							key.model,
							{
								link: referenceHints.image,
								guide: `${key.model === "seedance-2-ext" ? "The ToAPIs example uses ‘image 1’." : "Name images ‘image 1’, ‘image 2’ and so on in array order."} For one image ToAPIs lists JPEG, PNG or WebP, aspect ratio 2:5–5:2, and recommends 300–6,000 px.`,
							},
						] as const,
				),
			]),
			miniLimit: hints.miniLimit,
		},
		localMp4Qualified,
		localMp4AudioQualified: localMp4Qualified && localMp4AudioQualified,
		localMiniMp4Qualified: miniMp4,
		localFlashMp4Qualified: flashMp4,
		mp4Hints: {
			extension: localExtensionQualified
				? `Source clip · Choose a 2–15 second H.264 MP4 with optional AAC-LC audio at 24–60 fps. ${mp4Limits}`
				: "",
			source: localMp4Qualified
				? `Attaching a file clears the link. Choose H.264 video ${localMp4AudioQualified ? "with optional AAC-LC audio" : "without audio"}, 4–15 seconds at 24–60 fps. ${mp4Limits}`
				: "",
			flash: flashMp4
				? `Source clip · Choose an H.264 MP4 without audio, 4–15 seconds at 24–60 fps. Generate audio applies to the edited video. ${mp4Limits}`
				: "",
			mini: miniMp4
				? `Add 1 to 3 H.264 MP4 files with optional AAC-LC audio, 2–15 seconds each at 24–60 fps. Repeats count toward the 15-second total. ${mp4Limits}`
				: "",
		},
		flashEditAvailable,
		sourceEditCopy: {
			extension:
				"ToAPIs chooses the framing. Describe how to extend the source clip in your prompt.",
			flashEdit: "Edit length follows the source clip. ToAPIs chooses the framing.",
			regularEdit: "Edit length and framing follow the source clip.",
			still: "BytePlus says the video keeps the starting frame’s aspect ratio.",
			regularHint: sourceClipHint,
			flashHint: flashSourceHint,
			regularAcceptance: editAcceptance,
			unknownPrice: unknownVideoPriceAcceptance,
		},
		modelGroups: modelGroups("video", routes, queueVideoModels, reviews),
		initialModel: initialReleased?.key ?? seedanceOperation.key,
		initialDerived,
		initialReviewOnly,
		queueVideoModels,
		// Serve each compact composer projection with the authenticated Video page.
		poyoVideoComposer,
		toapisVideoComposer: liveProjection(toapisVideoComposer, videoComposerRows),
		poyoVideoHint: poyoVideoHint(videoComposerRows),
		queueNotes,
		extensionHolds,
		firstFrameGuidance,
		reviewOnlyVideoRows: reviews,
	};
}
