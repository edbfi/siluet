import { filePlaceholder, slotPlaceholder } from "../../../shared/image-studio/file-edit";
import { sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import {
	type Mp4StageDescriptor,
	parseMp4StageDescriptor,
} from "../../../shared/media-staging/descriptor";
import { overMiniLimit } from "../../../shared/media-staging/limits";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import { seedanceReferenceLabel } from "../../../shared/video-studio/seedance-references";
import { isRecord } from "../../providers/connection-check";
import { usableUploadUrl } from "../../providers/file-upload";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import type { StageMode } from "../media-staging/stages";
import { issuedMini } from "../queue/contracts/issued-references";
import {
	type DerivedVideoRows,
	parseDerivedVideoRequest,
	resolveQueueVideo,
} from "../queue/derived-video";
import { mp4MiniMinimumSeconds } from "../video-media/limits";
import { clipDisclosure, measuredClip } from "./local-mp4";
import type { FileDispatch } from "./request";
import { frameHandles, frameUploads } from "./video-frames";

const key = { ...miniTextKey, operation: "video-reference-to-video" } as const;
const placeholderHost = new URL(filePlaceholder).hostname;
export const miniMp4Profile = "mini-mp4-avc1-optional-aac-lc-v1";
export const videoLabel = (count: number, index: number) =>
	seedanceReferenceLabel("video", index + 1, count);

export function miniSlots(stages: readonly Mp4StageDescriptor[]) {
	const slots = stages.map((stage) => ({ kind: "file", stage }) as const);
	const files = stages.map((stage, i) => ({ stage, position: i + 1 }));
	const handles = frameHandles(files);
	return handles && { slots, files, handles, uploads: frameUploads(files, handles) };
}

export function parseMiniMp4(value: unknown, action: "review" | "submit") {
	if (!isRecord(value) || !isRecord(value.draft)) return null;
	const { references } = value.draft;
	if (!Array.isArray(references) || references.length < 1 || references.length > issuedMini.video)
		return null;
	const stages: Mp4StageDescriptor[] = [];
	for (const slot of references) {
		if (!isRecord(slot) || slot.kind !== "file" || Object.keys(slot).length !== 2) return null;
		const stage = parseMp4StageDescriptor(slot.stage);
		if (!stage || stage.generation === undefined) return null;
		stages.push(stage);
	}
	// Only the local transfer requires separate consent. Keep the public parser closed.
	const { acceptTerms, ...request } = value;
	if (Object.hasOwn(value, "acceptTerms") && (action !== "submit" || acceptTerms !== true))
		return null;
	const shape = parseDerivedVideoRequest(
		{
			...request,
			draft: { ...value.draft, references: stages.map((_, i) => slotPlaceholder(i + 1)) },
		},
		action,
	);
	const grouped = miniSlots(stages);
	if (!shape || !grouped || !sameQueueKey(shape.key, key) || shape.acknowledgeD4) return null;
	const { references: _links, ...draft } = shape.draft;
	return {
		miniMp4: true,
		key,
		input: { provider: key.provider, model: key.model },
		draft,
		...grouped,
		token: shape.token,
		acceptTerms: acceptTerms === true,
		acceptUnknown: shape.acceptUnknown,
		acknowledgeD4: false,
	} as const;
}
export type MiniMp4Request = NonNullable<ReturnType<typeof parseMiniMp4>>;
export function resolveMiniMp4(live: MiniMp4Request, rows: DerivedVideoRows) {
	const resolved = resolveQueueVideo(
		{
			...live,
			derivedVideo: true,
			draft: {
				...live.draft,
				references: live.files.map(({ position }) => slotPlaceholder(position)),
			},
		},
		rows,
	);
	return resolved?.provider === "toapis" &&
		resolved.row.recovery !== "uncorrelated" &&
		resolved.row.save?.seconds === 15
		? resolved
		: null;
}
export function miniMp4Send(
	live: MiniMp4Request,
	row: VideoQueueRow,
	business: string,
): FileDispatch {
	const accepts = (position: number, url: string) =>
		position >= 1 &&
		position <= live.files.length &&
		usableUploadUrl(url, "video/mp4") &&
		new URL(url).hostname.replace(/\.$/, "") !== placeholderHost;
	return {
		input: live.input,
		files: live.files,
		slots: live.slots,
		uploads: live.uploads,
		video: "toapis",
		save: row.save?.seconds ?? null,
		accepts,
		build(urls) {
			if (urls.length !== live.files.length || !urls.every((url, i) => accepts(i + 1, url)))
				return null;
			const valid = validateDerivedVideoDraft(row, { ...live.draft, references: [...urls] });
			return valid.ok
				? {
						url: toapisVideoSubmitUrl,
						body: buildToapisDerivedVideoBody(row, valid.draft),
						business,
					}
				: null;
		},
	};
}

export const miniMp4References = [
	"ToAPIs lists 2–15 seconds and up to 50 MB per video. Siluet enforces a 15-second total, counting repeated files in every position and including longer media timelines hidden by edits.",
	"Siluet sends the videos in the displayed order. Siluet has not tested uploaded MP4 links in a live Mini generation. ToAPIs does not specify how Mini numbers them or whether it accepts repeated upload links.",
	"Generate audio requests synced output audio. ToAPIs does not say whether Mini uses the reference soundtrack or how that switch affects the result.",
];

// Staging supplies reduced seconds. Add the exact fractions once per slot, even for one shared upload.
export function miniMp4Disclosure(
	live: MiniMp4Request,
	modes: readonly Pick<StageMode, "mp4">[],
	pending?: ReadonlySet<string>,
) {
	const durations = [];
	const lines: string[] = [];
	for (const { stage, position } of live.files) {
		const label = videoLabel(live.files.length, position - 1);
		if (pending?.has(stage.handle)) {
			lines.push(`${label} will be measured when preparation finishes.`);
			continue;
		}
		const facts = modes[live.handles.findIndex((h) => h.stage.handle === stage.handle)]?.mp4;
		const length = facts?.miniDuration;
		if (!facts || !length || !measuredClip(facts, true, "mini")) return null;
		const denominator = BigInt(length.denominator);
		if (denominator <= 0n || BigInt(length.numerator) < BigInt(mp4MiniMinimumSeconds) * denominator)
			return null;
		durations.push(length);
		lines.push(...clipDisclosure(stage, facts, label));
		const counted = Number(length.numerator) / Number(length.denominator);
		if (length.longer)
			lines.push(
				label +
					" counts as " +
					(Number(counted.toFixed(3)) === counted ? counted.toFixed(3) : String(counted)) +
					" seconds toward the limit because the file contains a longer timeline.",
			);
	}
	if (overMiniLimit(durations)) return null;
	return [
		...new Set(lines),
		"Queue reuses eligible hosted copies and uploads each approved new or replacement file once. The upload cost is unknown.",
	];
}
