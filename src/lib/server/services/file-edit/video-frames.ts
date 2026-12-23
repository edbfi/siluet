import { isJpegOrPng, type StagedMediaDescriptor } from "../../../shared/media-staging/descriptor";
// Local frames on derived Poyo.ai frame rows (G8c, catalog engine spec "Local files on derived
// video rows"): a frame slot carries a public URL or a staged JPEG or PNG, and the same file may
// fill both slots. Review and the claim read each distinct stage handle once, and one upload
// serves every slot with the same digest, size and MIME.

import {
	type DisclosedFile,
	fileDisclosure,
	filePlaceholder,
	type StageDescriptor,
	slotPlaceholder,
} from "../../../shared/image-studio/file-edit";
import { parseReferenceUrl } from "../../../shared/image-studio/references";
import {
	type FrameOperation,
	type FrameRole,
	isFrameOperation,
} from "../../../shared/media-catalog/frame-roles";
import { modelLabel } from "../../../shared/media-catalog/model-name";
import { type QueueKey, sameQueueKey } from "../../../shared/media-catalog/queue-row";
import { type RowSchemas, validateBody } from "../../../shared/media-catalog/schema";
import { miniLocalFrameKey } from "../../../shared/media-catalog/toapis-video-rows";
import type { VideoQueueRow } from "../../../shared/media-catalog/video-queue";
import { parseStageDescriptor } from "../../../shared/media-staging/descriptor";
import {
	buildToapisDerivedVideoBody,
	validateDerivedVideoDraft,
} from "../../../shared/video-studio/derived-video";
import {
	frameRatio,
	frameShapeFits,
	frameShapeRefusal,
	frameTier,
} from "../../../shared/video-studio/frame-shape";
import { klingStandardFrameTier } from "../../../shared/video-studio/kling-standard";
import { isKling45 } from "../../../shared/video-studio/kling45";
import { poyoFrameLabels } from "../../../shared/video-studio/poyo-frames";
import type { PoyoVideoBody } from "../../../shared/video-studio/poyo-video";
import { usesSeedance2FrameAuto } from "../../../shared/video-studio/seedance2-auto";
import { isRecord } from "../../providers/connection-check";
import {
	firstFrameFramingFor,
	firstFrameShapeLimit,
} from "../../providers/poyo/catalog/frames/first-frame";
import { reviewedRules } from "../../providers/poyo/catalog/rules";
import { videoDispositions } from "../../providers/poyo/catalog/video/dispositions";
import { poyoVideoSubmitUrl } from "../../providers/poyo/video";
import type { ToapisFileVideoRequest } from "../../providers/toapis/file-edit";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import type { StageMode } from "../media-staging/stages";
import {
	type DerivedVideoRequest,
	type DerivedVideoRows,
	parseDerivedVideoRequest,
	redacted,
	resolveQueueVideo,
} from "../queue/derived-video";
import type { FileDispatch, OrderedReference } from "./request";

/** A frame slot as the signed draft records it: its URL, or `{kind: "file"}` with its stage beside. */
export type SignedFrame = string | { readonly kind: "file" };

/** One distinct stage handle, in first-slot order, with every 1-based slot that uses it. */
export type FrameHandle<D extends StagedMediaDescriptor = StageDescriptor> = {
	readonly stage: D;
	readonly positions: number[];
};

/**
 * One compatible upload, in role order: the slot it uploads from, every slot its hosted URL fills
 * and the index of the handle whose bytes it sends.
 */
export type FrameUpload = {
	readonly position: number;
	readonly positions: number[];
	readonly handle: number;
};

/** The shared staged slots and consent for one video file request. */
type VideoFileSlots = {
	readonly derivedVideoFile: true;
	readonly slots: OrderedReference[];
	readonly files: { position: number; stage: StageDescriptor }[];
	readonly handles: FrameHandle[];
	readonly uploads: FrameUpload[];
	readonly input: { readonly provider: "poyo" | "toapis"; readonly model: string };
	readonly acceptUnknown: boolean;
	/** Gallery Save acceptance. A pre-amendment Queue body omits it. */
	readonly acceptTerms?: true;
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

type VideoFileDraft = Pick<DerivedVideoRequest["draft"], "model" | "prompt" | "options">;

/** A derived Poyo.ai frame request with at least one local frame, parsed by shape alone. */
export type DerivedVideoFileRequest = VideoFileSlots & {
	readonly referenceFiles?: undefined;
	readonly key: QueueKey<FrameOperation>;
	readonly draft: VideoFileDraft & {
		readonly operation: FrameOperation;
		readonly frames: SignedFrame[];
	};
};

/** The exact H3 Max image-reference request, with at least one staged reference. */
export type VideoReferenceFileRequest = VideoFileSlots & {
	readonly referenceFiles: true;
	readonly key: typeof import("../../../shared/video-studio/h3-local-references").h3LocalReferenceKey;
	readonly draft: VideoFileDraft & {
		readonly operation: "reference-to-video";
		readonly references: SignedFrame[];
	};
};

/** A parsed Review or Queue request whose frames or references include staged local files. */
export type StagedVideoRequest = DerivedVideoFileRequest | VideoReferenceFileRequest;

const placeholderHost = new URL(filePlaceholder).hostname;

/** Every slot each distinct handle fills, in first-slot order; null when one handle names two copies. */
export function frameHandles<D extends StagedMediaDescriptor>(
	files: readonly { position: number; stage: D }[],
) {
	const handles: FrameHandle<D>[] = [];
	for (const { position, stage } of files) {
		const found = handles.find((entry) => entry.stage.handle === stage.handle);
		if (!found) handles.push({ stage, positions: [position] });
		else if (JSON.stringify(found.stage) !== JSON.stringify(stage)) return null;
		else found.positions.push(position);
	}
	return handles;
}

/** Use the first matching slot for each upload. Frames and H3 share one image upload contract. */
export function frameUploads<D extends StagedMediaDescriptor>(
	files: readonly { position: number; stage: D }[],
	handles: readonly FrameHandle<D>[],
): FrameUpload[] {
	const uploads: FrameUpload[] = [];
	for (const { position, stage } of files) {
		const found = uploads.find(({ handle }) => {
			const first = handles[handle].stage;
			return (
				first.digest === stage.digest && first.size === stage.size && first.mime === stage.mime
			);
		});
		if (found) found.positions.push(position);
		else
			uploads.push({
				position,
				positions: [position],
				handle: handles.findIndex((entry) => entry.stage.handle === stage.handle),
			});
	}
	return uploads;
}

/**
 * Parse a frame body whose `draft.frames` holds public URLs and `{kind: "file", stage}` slots,
 * with at least one file. Start and end may repeat a URL, a stage or a digest. A URL may not name
 * the upload placeholder's host. Everything else is G8's derived video shape.
 */
export function parseVideoFrameFiles(
	value: Record<string, unknown>,
	action: "review" | "submit",
): DerivedVideoFileRequest | null {
	const { acceptTerms, ...request } = value;
	const hasAcceptance = Object.hasOwn(value, "acceptTerms");
	if (hasAcceptance && (action !== "submit" || acceptTerms !== true)) return null;
	const key = value.operationKey;
	const draft = value.draft;
	if (!isRecord(key) || typeof key.operation !== "string" || !isFrameOperation(key.operation))
		return null;
	if (!isRecord(draft) || !Array.isArray(draft.frames)) return null;
	const slots: OrderedReference[] = [];
	for (const frame of draft.frames as unknown[]) {
		if (typeof frame === "string") {
			if (URL.parse(frame.trim())?.hostname.replace(/\.$/, "") === placeholderHost) return null;
			slots.push({ kind: "url", url: frame });
		} else if (
			isRecord(frame) &&
			frame.kind === "file" &&
			Object.keys(frame).sort().join() === "kind,stage"
		) {
			const stage = parseStageDescriptor(frame.stage);
			if (!stage || !isJpegOrPng(stage.mime)) return null;
			slots.push({ kind: "file", stage });
		} else return null;
	}
	const files = slots.flatMap((slot, index) =>
		slot.kind === "file" ? [{ position: index + 1, stage: slot.stage }] : [],
	);
	if (!files.length) return null;
	// G8's shape check reads every slot as a string: a file stands as its numbered placeholder.
	const shaped = parseDerivedVideoRequest(
		{
			...request,
			draft: {
				...draft,
				frames: slots.map((slot, index) =>
					slot.kind === "url" ? slot.url : slotPlaceholder(index + 1),
				),
			},
		},
		action,
	);
	if (!shaped || !isFrameOperation(shaped.key.operation)) return null;
	if (
		shaped.key.provider === "toapis" &&
		(!sameQueueKey(shaped.key, miniLocalFrameKey) || slots.length !== 1 || files.length !== 1)
	)
		return null;
	const handles = frameHandles(files);
	if (!handles) return null;
	return {
		derivedVideoFile: true,
		key: shaped.key as QueueKey<FrameOperation>,
		draft: {
			...(shaped.draft as Omit<DerivedVideoFileRequest["draft"], "frames">),
			operation: shaped.key.operation,
			frames: slots.map((slot) => (slot.kind === "url" ? slot.url : { kind: "file" as const })),
		},
		slots,
		files,
		handles,
		uploads: frameUploads(files, handles),
		input: { provider: shaped.key.provider, model: shaped.key.model },
		acceptUnknown: shaped.acceptUnknown,
		...(hasAcceptance && { acceptTerms: true as const }),
		acknowledgeD4: shaped.acknowledgeD4,
		token: shaped.token,
	};
}

/** The answer when a row has not qualified local frames (G8c): every file slot is refused. */
export const unqualifiedLocalFrames = {
	error: "invalid",
	reason: "class not yet qualified: local frames",
} as const;

/** The draft as G8's link path validates it: each file slot holds its numbered placeholder. */
export function placeholderRequest(live: DerivedVideoFileRequest): DerivedVideoRequest {
	return {
		derivedVideo: true,
		key: live.key,
		draft: {
			...live.draft,
			frames: live.slots.map((slot, index) =>
				slot.kind === "url" ? slot.url : slotPlaceholder(index + 1),
			),
		},
		acceptUnknown: live.acceptUnknown,
		acknowledgeD4: live.acknowledgeD4,
		token: live.token,
	};
}

/** Every slot of the handles at these indexes, as a stale answer names them. */
export const handlePositions = (
	live: Pick<StagedVideoRequest, "handles">,
	indexes: readonly number[],
) => indexes.flatMap((index) => live.handles[index]?.positions ?? []).sort((a, b) => a - b);

/** The request with each handle's reviewed descriptor in every slot it fills. */
export function withStages<T extends StagedVideoRequest>(
	live: T,
	descriptors: readonly StageDescriptor[],
): T {
	const byHandle = new Map(descriptors.map((stage) => [stage.handle, stage]));
	const current = (stage: StageDescriptor) => byHandle.get(stage.handle) ?? stage;
	return {
		...live,
		slots: live.slots.map((slot) =>
			slot.kind === "file" ? { kind: "file", stage: current(slot.stage) } : slot,
		),
		files: live.files.map(({ position, stage }) => ({ position, stage: current(stage) })),
		handles: live.handles.map(({ stage, positions }) => ({ stage: current(stage), positions })),
	};
}

/** Each slot that fills from another slot's upload, by its position: `{"2": 1}`. */
export const sharedFrames = (live: Pick<StagedVideoRequest, "uploads">) =>
	Object.fromEntries(
		live.uploads.flatMap(({ position, positions }) =>
			positions.filter((other) => other !== position).map((other) => [String(other), position]),
		),
	);

/**
 * Each frame slot as the request template types it, by its wire: a public URL, a staged image to
 * upload, or the same file as an earlier slot (G8c).
 */
export function frameTypedSlots(live: DerivedVideoFileRequest, row: Pick<VideoQueueRow, "frames">) {
	const wire = (position: number) => {
		const slot = row.frames?.[position - 1];
		return slot
			? slot.index === undefined
				? slot.wire
				: `${slot.wire}[${slot.index}]`
			: String(position);
	};
	const shared = sharedFrames(live);
	return live.slots.map((slot, index) => {
		const position = index + 1;
		const from = shared[String(position)];
		return {
			position,
			wire: wire(position),
			...(slot.kind === "url"
				? { kind: "url" }
				: from !== undefined
					? { kind: `same file as ${wire(from)}` }
					: { kind: "staged image", mime: slot.stage.mime }),
		};
	});
}

/**
 * Kling 4.5 limits both frames. On Seedance 2's Auto the sources disagree about which frame sets
 * the shape. Every other request checks the starting frame alone.
 */
export const checksBothFrames = (
	{ key }: Pick<VideoQueueRow, "key">,
	input: Readonly<Record<string, unknown>>,
) => isKling45(key) || usesSeedance2FrameAuto(key, input);

/** G8c checks a local start. Checking both frames includes a local end beside a link. */
export function shapeTier(
	row: Pick<VideoQueueRow, "key" | "following" | "fixed">,
	input: Readonly<Record<string, unknown>>,
	live: Pick<StagedVideoRequest, "slots">,
) {
	if (!checksBothFrames(row, input) && (!row.following || live.slots[0]?.kind !== "file"))
		return null;
	return klingStandardFrameTier(row.key) ?? frameTier(input, row.fixed) ?? ("invalid" as const);
}

/** The starting frame's checked size, read from the stage mode of the handle it uses. */
export function startSize(
	live: Pick<StagedVideoRequest, "handles" | "slots">,
	modes: readonly Pick<StageMode, "width" | "height">[],
) {
	const index = live.handles.findIndex(({ positions }) => positions.includes(1));
	const mode = modes[index];
	return mode
		? { width: mode.width, height: mode.height, endingLink: live.slots[1]?.kind === "url" }
		: undefined;
}

/** The tiers a row offers, in its order, as a refused frame names them. */
const offeredTiers = (row: VideoQueueRow) => [
	...new Set(
		(row.cells?.offered ?? [])
			.map((cell) => cell.resolution)
			.filter((tier): tier is string => typeof tier === "string"),
	),
];

/** Modes follow distinct handles, including a second copy with the same digest. */
export function stagedFrameRefusal(
	row: VideoQueueRow,
	input: Readonly<Record<string, unknown>>,
	tier: string,
	live: Pick<StagedVideoRequest, "handles">,
	modes: readonly Pick<StageMode, "width" | "height">[],
	pending?: ReadonlySet<string>,
) {
	for (const [index, { stage, positions }] of live.handles.entries()) {
		if (pending?.has(stage.handle)) continue;
		const position = positions[0];
		if (position !== 1 && !checksBothFrames(row, input)) continue;
		const refusal = frameShapeAnswer(row, tier, modes[index], position);
		if (refusal) return refusal;
	}
	return null;
}

/** Explain the refusal using the same row and staged size that stopped this upload. */
export function frameShapeAnswer(
	row: VideoQueueRow,
	tier: string,
	{ width, height }: { width: number; height: number },
	position = 1,
) {
	const { model, operation } = row.key;
	const shape = firstFrameShapeLimit(model, operation, tier);
	if (isKling45(row.key)) {
		if (shape && Math.min(width, height) >= 300 && frameShapeFits(tier, width, height, shape))
			return null;
		const role = poyoFrameLabels[position === 1 ? "start" : "end"];
		const message = `${role} is ${width} × ${height} px. Choose a frame with at least 300 px per side and an aspect ratio between 2:5 and 5:2.`;
		return { error: "frame-shape", position, width, height, tier, message } as const;
	}
	if (frameShapeFits(tier, width, height, shape)) return null;
	const framing = firstFrameFramingFor(model, operation);
	const message =
		shape && (framing?.kling4 || framing?.klingTurbo)
			? `At ${tier} Siluet accepts a starting frame between ${shape[1]}:${shape[0]} and ${shape[0]}:${shape[1]}.${framing.kling4 ? " Kling recommends this range." : ""} Crop your ${width} × ${height} frame (${frameRatio(width, height)}) to fit.`
			: frameShapeRefusal(
					tier,
					width,
					height,
					offeredTiers(row),
					shape,
					position === 1 ? "starting" : "ending",
				);
	return { error: "frame-shape", position, width, height, tier, message } as const;
}

/** ToAPIs' inclusive aspect ratio limit is independent of the selected output tier. */
export function miniFrameShapeAnswer({ width, height }: Pick<StageMode, "width" | "height">) {
	return width > 0 && height > 0 && Math.max(width, height) * 2 <= Math.min(width, height) * 5
		? null
		: ({ error: "frame-shape", position: 1, width, height, tier: "2:5–5:2" } as const);
}

/**
 * The upload disclosure of a frame request: one entry per upload, the frames by role, whether one
 * file fills both frames and whether a second identical copy is released unread.
 */
export function frameDisclosure(
	live: DerivedVideoFileRequest,
	modes: readonly Pick<StageMode, "rotated">[],
	price: "estimate" | "unknown",
	roles: readonly FrameRole[],
	batch = false,
) {
	const files: DisclosedFile[] = live.uploads.map(({ position, handle }) => {
		const { stage } = live.handles[handle];
		return {
			position,
			transform: stage.transform,
			rotated: stage.transform === "original" && !!modes[handle]?.rotated,
		};
	});
	return fileDisclosure(
		live.input.provider,
		files,
		price,
		{ frames: roles },
		{
			media: "video",
			shared: live.uploads.some(({ positions }) => positions.length > 1),
			unread: live.handles.length > live.uploads.length,
		},
		modelLabel(live.key),
		batch,
	);
}

/** Resolve the same exact provider request as a link frame, with its one file placeholder. */
export function resolveMiniFrame(live: DerivedVideoFileRequest, rows: DerivedVideoRows) {
	if (!sameQueueKey(live.key, miniLocalFrameKey)) return null;
	const resolved = resolveQueueVideo(placeholderRequest(live), rows);
	return resolved?.provider === "toapis" && resolved.row.localFrames ? resolved : null;
}

export function miniFrameSend(
	live: DerivedVideoFileRequest,
	row: VideoQueueRow,
	business: string,
): FileDispatch {
	const draft = placeholderRequest(live);
	const build = ([url]: readonly string[]): ToapisFileVideoRequest | null => {
		const parsed = url ? URL.parse(url) : null;
		if (
			!parsed ||
			url !== url.trim() ||
			parsed.port ||
			parsed.hostname.replace(/\.$/, "") === placeholderHost
		)
			return null;
		const validated = validateDerivedVideoDraft(row, { ...draft.draft, frames: [url] });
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
		uploads: live.uploads,
		video: "toapis",
		save: row.save?.seconds ?? null,
		build,
		accepts: (position, url) => position === 1 && build([url]) !== null,
	};
}

/**
 * What Review lists for each frame: its role and the link's host, a local file, or the same file
 * as an earlier frame. No URL or file name returns.
 */
export function frameFileLabels(live: DerivedVideoFileRequest, roles: readonly FrameRole[]) {
	const shared = sharedFrames(live);
	return live.slots.map((slot, index) => {
		const label = poyoFrameLabels[roles[index]] ?? `Frame ${index + 1}`;
		if (slot.kind === "url")
			return `${label} · ${parseReferenceUrl(slot.url)?.hostname ?? "unknown host"}`;
		const from = shared[String(index + 1)];
		return from === undefined
			? `${label} · local file`
			: `${label} · same file as the ${poyoFrameLabels[roles[from - 1]].toLowerCase()}`;
	});
}

/** The outgoing body as Review shows it: links hidden (G8) and each upload slot named by role. */
export function framePreview(
	body: PoyoVideoBody,
	row: Pick<VideoQueueRow, "frames">,
	live: Pick<DerivedVideoFileRequest, "slots">,
): PoyoVideoBody {
	const preview = redacted(body, row);
	const input: Record<string, unknown> = { ...preview.input };
	for (const [index, slot] of (row.frames ?? []).entries()) {
		if (live.slots[index]?.kind !== "file") continue;
		const shown = `[${poyoFrameLabels[slot.role]} upload]`;
		if (slot.index === undefined) input[slot.wire] = shown;
		else if (Array.isArray(input[slot.wire]))
			input[slot.wire] = (input[slot.wire] as unknown[]).map((value, at) =>
				at === slot.index ? shown : value,
			);
	}
	return { ...preview, input: input as PoyoVideoBody["input"] };
}

/**
 * The dispatcher's send for a frame job: one upload per distinct file, each hosted URL in every
 * slot its file fills, then the body checked against both schemas again before one video POST to
 * Poyo.ai's submit route. A receipt is checked in each of its slots before it is stored.
 */
export function frameSend(
	live: DerivedVideoFileRequest,
	row: Pick<VideoQueueRow, "frames">,
	schemas: RowSchemas,
	body: PoyoVideoBody,
): FileDispatch {
	const target = {
		model: live.key.model,
		operation: live.key.operation,
		dispositions: videoDispositions,
	};
	const valid = (filled: PoyoVideoBody) =>
		!validateBody(schemas, filled.input, reviewedRules, target).length;
	const fill = (urls: ReadonlyMap<number, string>): PoyoVideoBody => {
		const input: Record<string, unknown> = { ...body.input };
		for (const [index, slot] of (row.frames ?? []).entries()) {
			const url = urls.get(index + 1);
			if (url === undefined) continue;
			if (slot.index === undefined) input[slot.wire] = url;
			else if (Array.isArray(input[slot.wire]))
				input[slot.wire] = (input[slot.wire] as unknown[]).map((value, at) =>
					at === slot.index ? url : value,
				);
		}
		return { ...body, input: input as PoyoVideoBody["input"] };
	};
	return {
		input: live.input,
		// Match the validated frame URLs at handoff. Keep the original request for signed replay.
		slots: live.slots.map((slot) =>
			slot.kind === "url" ? { ...slot, url: slot.url.trim() } : slot,
		),
		files: live.files,
		uploads: live.uploads,
		video: true,
		build: (urls) => {
			const filled = fill(
				new Map(live.files.map(({ position }) => [position, urls[position - 1]])),
			);
			return valid(filled) ? { url: poyoVideoSubmitUrl, body: filled } : null;
		},
		accepts: (position, url) => valid(fill(new Map([[position, url]]))),
	};
}
