import { isFilePlaceholderHost, slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { parseReferenceUrl } from "../../../shared/image-studio/references";
import { sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import {
	parseWavStageDescriptor,
	type WavFacts,
	type WavStageDescriptor,
} from "../../../shared/media-staging/descriptor";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import {
	hiddenSeedanceReference,
	seedanceImageAudioPromptHint,
	seedanceReferenceLabel,
} from "../../../shared/video-studio/seedance-references";
import { isRecord } from "../../providers/connection-check";
import { usableUploadUrl } from "../../providers/file-upload";
import type { ToapisFileVideoRequest } from "../../providers/toapis/file-edit";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import { issuedMini } from "../queue/contracts/issued-references";
import {
	type DerivedVideoRequest,
	type DerivedVideoRows,
	parseDerivedVideoRequest,
	resolveQueueVideo,
} from "../queue/derived-video";
import { receiptDestination } from "./receipt";
import type { FileDispatch } from "./request";

export type MiniWavRequest = {
	readonly wav: true;
	readonly referenceFiles?: undefined;
	readonly key: typeof miniImageAudioKey;
	readonly input: { provider: "toapis"; model: string };
	readonly draft: Omit<
		DerivedVideoRequest["draft"],
		"references" | "referenceAudio" | "referenceAudioUrls" | "audioCount"
	>;
	readonly slots: readonly [
		...{ kind: "url"; url: string }[],
		{ kind: "file"; stage: WavStageDescriptor },
	];
	readonly files: readonly [{ position: number; stage: WavStageDescriptor }];
	readonly handles: readonly [{ stage: WavStageDescriptor; positions: readonly [number] }];
	readonly acceptTerms?: true;
	readonly acceptUnknown: boolean;
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

function stageSlots(images: string[], stage: WavStageDescriptor) {
	const position = images.length + 1;
	return {
		slots: [...images.map((url) => ({ kind: "url" as const, url })), { kind: "file", stage }],
		files: [{ position, stage }],
		handles: [{ stage, positions: [position] }],
	} as const satisfies Pick<MiniWavRequest, "slots" | "files" | "handles">;
}

const imageUrls = (live: MiniWavRequest) =>
	live.slots.flatMap((slot) => (slot.kind === "url" ? [slot.url] : []));

// Use the public parser's explicit audio role only for the checked template.
// The signed W1 request retains its ordered URLs and tagged file slot.
const template = (images: string[]) => ({
	references: images,
	referenceAudio: slotPlaceholder(images.length + 1),
});

export function parseMiniWav(value: unknown, action: "review" | "submit"): MiniWavRequest | null {
	if (!isRecord(value) || !isRecord(value.draft)) return null;
	const references = value.draft.references;
	if (
		Object.hasOwn(value.draft, "referenceAudio") ||
		!Array.isArray(references) ||
		references.length < 2 ||
		references.length > issuedMini.image + 1
	)
		return null;
	const audio = references.at(-1);
	const images = references.slice(0, -1);
	if (
		images.some(
			(link) => typeof link !== "string" || isFilePlaceholderHost(URL.parse(link.trim())?.hostname),
		) ||
		!isRecord(audio) ||
		audio.kind !== "file" ||
		Object.keys(audio).sort().join() !== "kind,stage"
	)
		return null;
	const stage = parseWavStageDescriptor(audio.stage);
	if (!stage) return null;
	const shape = parseDerivedVideoRequest(
		{ ...value, draft: { ...value.draft, ...template(images) } },
		action,
	);
	if (
		!shape ||
		!sameQueueKey(shape.key, miniImageAudioKey) ||
		shape.acknowledgeD4 ||
		(Object.hasOwn(value, "acceptTerms") && shape.acceptTerms !== true)
	)
		return null;
	const { references: _references, referenceAudio: _audio, ...draft } = shape.draft;
	return {
		wav: true,
		key: miniImageAudioKey,
		draft,
		...stageSlots(
			images.map((link: string) => link.trim()),
			stage,
		),
		input: { provider: "toapis", model: shape.key.model },
		...(shape.acceptTerms && { acceptTerms: true }),
		acceptUnknown: shape.acceptUnknown,
		acknowledgeD4: false,
		token: shape.token,
	};
}

export const withWavStage = (live: MiniWavRequest, stage: WavStageDescriptor): MiniWavRequest => ({
	...live,
	...stageSlots(imageUrls(live), stage),
});

export function resolveMiniWav(live: MiniWavRequest, rows: DerivedVideoRows) {
	const resolved = resolveQueueVideo(
		{
			...live,
			derivedVideo: true,
			draft: { ...live.draft, ...template(imageUrls(live)) },
		},
		rows,
	);
	return resolved?.provider === "toapis" &&
		resolved.row.recovery !== "uncorrelated" &&
		resolved.row.save
		? resolved
		: null;
}

export function miniWavSend(
	live: MiniWavRequest,
	row: NonNullable<ReturnType<typeof resolveMiniWav>>["row"],
	business: string,
): FileDispatch {
	const images = imageUrls(live);
	const position = live.files[0].position;
	const destinations = images.map(receiptDestination);
	const build = (urls: readonly string[]): ToapisFileVideoRequest | null => {
		const url = urls.at(-1);
		if (
			urls.length !== position ||
			images.some((image, index) => urls[index] !== image) ||
			!usableUploadUrl(url, "audio/wav") ||
			isFilePlaceholderHost(new URL(url).hostname) ||
			destinations.includes(receiptDestination(url))
		)
			return null;
		const validated = validateDerivedVideoDraft(row, { ...live.draft, references: urls });
		return validated.ok
			? {
					url: toapisVideoSubmitUrl,
					body: buildToapisDerivedVideoBody(row, validated.draft),
					business,
				}
			: null;
	};
	return {
		input: live.input,
		slots: live.slots,
		files: live.files,
		video: "toapis",
		save: row.save?.seconds ?? null,
		build,
		accepts: (slot, url) => slot === position && build([...images, url]) !== null,
	};
}

export const wavReferenceLabels = (live: MiniWavRequest) => [
	...imageUrls(live).map(
		(url, i) =>
			`${seedanceReferenceLabel("image-audio", i + 1, live.slots.length)} · ${parseReferenceUrl(url)?.hostname}`,
	),
	"Audio reference · local WAV",
];

export const wavPreview = (
	body: NonNullable<ReturnType<typeof resolveMiniWav>>["body"],
	total: number,
) => ({
	...body,
	image_with_roles: Array.from({ length: total - 1 }, (_, i) => ({
		role: "reference_image",
		url: hiddenSeedanceReference("image-audio", i + 1, total),
	})),
	audio_with_roles: [{ role: "reference_audio", url: "[Audio reference WAV upload]" }],
});

export const wavTransferTerms =
	"I agree to send the complete reference image link, including any signed query, and let ToAPIs use the reviewed WAV. I accept Gallery's Save limits.";

export function wavWording(live: MiniWavRequest) {
	const count = live.slots.length - 1;
	const many = count > 1;
	const images = many ? `${count} public reference images` : "a public reference image";
	return {
		samePath: `Standard Seedance 2 Mini uses ${images} and a local WAV.`,
		references: [
			many
				? "ToAPIs retrieves the reference images from their links. Siluet never opens them. ToAPIs does not say whether it accepts repeated images."
				: "ToAPIs retrieves the reference image from its link. Siluet never opens it.",
			"ToAPIs lists JPEG, PNG or WebP up to 30 MB per image, with an aspect ratio from 2:5 to 5:2 and recommended dimensions of 300–6,000 px.",
			"The audio reference is a PCM WAV, 2–15 seconds, up to 15 MB sent.",
			seedanceImageAudioPromptHint,
			"ToAPIs reviews the assets before generation. Generate audio requests synced output audio. ToAPIs does not guarantee that the reference audio is heard in the result.",
		],
		terms: many
			? "I agree to send all complete reference image links, including signed queries, and let ToAPIs use the reviewed WAV. I accept Gallery's Save limits."
			: wavTransferTerms,
	};
}

export function wavDisclosure(stage: WavStageDescriptor, facts: WavFacts, batch = false) {
	const { duration, sampleRate, bitsPerSample, channels } = facts;
	const mode =
		stage.transform === "original"
			? "The WAV was checked and will be sent unchanged, including its metadata."
			: "The WAV was cleaned and verified. Its PCM samples are unchanged.";
	return [
		batch
			? "Queue reuses the hosted WAV or uploads one copy if approved. The cost of a new upload is unknown."
			: "Queue uploads one prepared WAV to ToAPIs. The upload cost is unknown.",
		`Audio reference · ${duration.toFixed(3)} seconds · ${stage.size.toLocaleString("en-US")} bytes · ${sampleRate.toLocaleString("en-US")} Hz · ${bitsPerSample}-bit PCM · ${channels === 1 ? "mono" : "stereo"}.`,
		mode,
	];
}
