import { slotPlaceholder } from "../../../shared/image-studio/file-edit";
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
import { hiddenSeedanceReference } from "../../../shared/video-studio/seedance-references";
import { isRecord } from "../../providers/connection-check";
import type { ToapisFileVideoRequest } from "../../providers/toapis/file-edit";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import {
	type DerivedVideoRequest,
	type DerivedVideoRows,
	parseDerivedVideoRequest,
	resolveQueueVideo,
} from "../queue/derived-video";
import type { FileDispatch } from "./request";

const wavPlaceholder = slotPlaceholder(2);
const placeholderHost = new URL(wavPlaceholder).hostname;
const position = 2;

function placeholderHostUsed(url: string) {
	return URL.parse(url)?.hostname.replace(/\.$/, "") === placeholderHost;
}

export type MiniWavRequest = {
	readonly wav: true;
	readonly referenceFiles?: undefined;
	readonly key: typeof miniImageAudioKey;
	readonly input: { provider: "toapis"; model: string };
	readonly draft: Omit<DerivedVideoRequest["draft"], "references">;
	readonly slots: readonly [
		{ kind: "url"; url: string },
		{ kind: "file"; stage: WavStageDescriptor },
	];
	readonly files: readonly [{ position: 2; stage: WavStageDescriptor }];
	readonly handles: readonly [{ stage: WavStageDescriptor; positions: readonly [2] }];
	readonly acceptTerms?: true;
	readonly acceptUnknown: boolean;
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

const stageSlots = (image: string, stage: WavStageDescriptor) =>
	({
		slots: [
			{ kind: "url", url: image },
			{ kind: "file", stage },
		],
		files: [{ position, stage }],
		handles: [{ stage, positions: [position] }],
	}) as const satisfies Pick<MiniWavRequest, "slots" | "files" | "handles">;

export function parseMiniWav(value: unknown, action: "review" | "submit"): MiniWavRequest | null {
	if (!isRecord(value) || !isRecord(value.draft)) return null;
	const references = value.draft.references;
	if (!Array.isArray(references) || references.length !== 2) return null;
	const [image, audio] = references;
	if (
		typeof image !== "string" ||
		!isRecord(audio) ||
		audio.kind !== "file" ||
		Object.keys(audio).sort().join() !== "kind,stage"
	)
		return null;
	const stage = parseWavStageDescriptor(audio.stage);
	if (!stage || placeholderHostUsed(image)) return null;
	const shape = parseDerivedVideoRequest(
		{ ...value, draft: { ...value.draft, references: [image, wavPlaceholder] } },
		action,
	);
	if (
		!shape ||
		!sameQueueKey(shape.key, miniImageAudioKey) ||
		shape.acknowledgeD4 ||
		(Object.hasOwn(value, "acceptTerms") && shape.acceptTerms !== true)
	)
		return null;
	const { references: _references, ...draft } = shape.draft;
	return {
		wav: true,
		key: miniImageAudioKey,
		draft,
		...stageSlots(image.trim(), stage),
		input: { provider: "toapis", model: shape.key.model },
		...(shape.acceptTerms && { acceptTerms: true }),
		acceptUnknown: shape.acceptUnknown,
		acknowledgeD4: false,
		token: shape.token,
	};
}

export const withWavStage = (live: MiniWavRequest, stage: WavStageDescriptor): MiniWavRequest => ({
	...live,
	...stageSlots(live.slots[0].url, stage),
});

export function resolveMiniWav(live: MiniWavRequest, rows: DerivedVideoRows) {
	const resolved = resolveQueueVideo(
		{
			...live,
			derivedVideo: true,
			draft: { ...live.draft, references: [live.slots[0].url, wavPlaceholder] },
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
	const image = live.slots[0].url;
	const build = ([paired, url]: readonly string[]): ToapisFileVideoRequest | null => {
		const parsed = url && parseReferenceUrl(url);
		if (
			paired !== image ||
			!parsed ||
			url !== url.trim() ||
			!/^https:\/\//i.test(url) ||
			/^https:\/\/[^/?#]*:\d+(?:[/?#]|$)/i.test(url) ||
			placeholderHostUsed(url) ||
			new URL(url).href === new URL(image).href
		)
			return null;
		const validated = validateDerivedVideoDraft(row, { ...live.draft, references: [image, url] });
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
		build,
		accepts: (slot, url) => slot === position && build([image, url]) !== null,
	};
}

export const wavReferenceLabels = (live: MiniWavRequest) => [
	`Reference image · ${parseReferenceUrl(live.slots[0].url)?.hostname}`,
	"Audio reference · local WAV",
];

export const wavPreview = (body: NonNullable<ReturnType<typeof resolveMiniWav>>["body"]) => ({
	...body,
	image_with_roles: [{ role: "reference_image", url: hiddenSeedanceReference("image-audio", 1) }],
	audio_with_roles: [{ role: "reference_audio", url: "[Audio reference WAV upload]" }],
});

export const wavTransferTerms =
	"I agree to send the complete reference image link, including any signed query, and let ToAPIs use the reviewed WAV. I accept Gallery's Save limits.";

export const wavReferences = [
	"ToAPIs retrieves the reference image from its link. Siluet never opens it.",
	"Reference image: ToAPIs lists JPEG, PNG or WebP up to 30 MB, with an aspect ratio from 2:5 to 5:2 and recommended dimensions of 300–6,000 px.",
	"Audio reference: PCM WAV, 2–15 seconds, up to 15 MB sent.",
	"ToAPIs reviews both assets before generation. Generate audio requests synced output audio. ToAPIs does not guarantee that the reference audio is heard in the result.",
];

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
