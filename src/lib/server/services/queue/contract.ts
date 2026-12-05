// The recoverable contract a claimed Poyo.ai job stores (catalog engine spec, "Claims and
// replay"): enough to dispatch, recover and save from storage after a re-pin removes its row.

import { createHash } from "node:crypto";
import type { DerivedRequest, ToapisDerivedRequest } from "../../../shared/image-studio/derived";
import {
	referenceCap,
	type SlotSources,
	validSources,
} from "../../../shared/image-studio/references";
import { expectedImageType } from "../../../shared/media-catalog/formats";
import type { FrameRole } from "../../../shared/media-catalog/frame-roles";
import { queueRevision, toapisProjection } from "../../../shared/media-catalog/image-queue";
import { videoQueueRevision } from "../../../shared/media-catalog/video-queue";

const toapisRevision = createHash("sha256")
	.update(`${JSON.stringify(toapisProjection)}\n`)
	.digest("hex");

/** The Poyo.ai image adapter this build reads: its submit, status route and result envelope. */
export const poyoImageAdapter = "poyo-image-v1";
/** The Poyo.ai video adapter this build reads for derived text-to-video jobs. */
export const poyoVideoAdapter = "poyo-video-v1";
export const toapisImageAdapter = "toapis-image-v1";

const statusRoute = "GET /api/generate/status/{task_id}";
const toapisStatusRoute = "GET /v1/images/generations/{task_id}";

type OperationKey = {
	readonly provider: string;
	readonly model: string;
	readonly route: string;
	readonly operation: string;
};

/** The output format on the exact provider request Queue will send. */
export function derivedImageFormat(request: DerivedRequest | ToapisDerivedRequest) {
	const format =
		request.url === "https://api.poyo.ai/api/generate/submit"
			? request.body.input.output_format
			: (request.body.output_format ?? request.body.metadata?.output_format);
	return typeof format === "string" ? format : undefined;
}

/**
 * The contract JSON for one image claim. A shipped operation has no projection row, so its row
 * digest is null; a derived row binds its queue row's contract digest. An edit with a second-role
 * input also stores its ordered role counts last (G6b), so Jobs names each slot by role; every
 * other contract stays as it was.
 */
export function imageJobContract(
	operationKey: OperationKey,
	rowDigest: string | null,
	sentFormat: string | undefined,
	sources?: SlotSources,
) {
	const toapis = operationKey.provider === "toapis";
	return JSON.stringify({
		v: 1,
		operationKey,
		revision: toapis ? toapisRevision : queueRevision,
		rowDigest,
		adapter: toapis ? toapisImageAdapter : poyoImageAdapter,
		statusRoute: toapis ? toapisStatusRoute : statusRoute,
		result: { envelope: toapis ? toapisImageAdapter : poyoImageAdapter, responseModel: "none" },
		formats: {
			sent: sentFormat ?? null,
			expected: expectedImageType(sentFormat, operationKey)?.type ?? null,
		},
		...(sources && { sources: { references: sources.references, guides: sources.guides } }),
	});
}

/**
 * The role counts a stored contract holds, or undefined, never throwing, for a NULL or unreadable
 * contract, a missing or malformed value, or counts that do not sum to the job's `total`
 * references (`image_job.file_references`). Jobs then names slots by position.
 */
export function contractSources(contract: string | null, total: number | null) {
	if (contract === null) return undefined;
	try {
		const sources = validSources((JSON.parse(contract) as { sources?: unknown } | null)?.sources);
		return sources && sources.references + sources.guides === total ? sources : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The contract JSON for one derived video claim, bound to its queue row's contract digest. A frame
 * claim also stores its frames' roles (G8), and a local-frame claim whose file fills more than one
 * frame stores the share map last (G8c), `{"2": 1}`, so Jobs names each frame after a restart; a
 * reference claim stores how many references it sent after the frames (G8b). Older contracts read
 * unchanged.
 */
export function videoJobContract(
	operationKey: OperationKey,
	rowDigest: string,
	frames?: readonly FrameRole[],
	shared?: Readonly<Record<string, number>>,
	references?: number,
) {
	return JSON.stringify({
		v: 1,
		operationKey,
		revision: videoQueueRevision,
		rowDigest,
		adapter: poyoVideoAdapter,
		statusRoute,
		result: { envelope: poyoVideoAdapter, responseModel: "none" },
		...(frames?.length && { frames }),
		...(references && { references }),
		...(shared && Object.keys(shared).length && { shared }),
	});
}

/** How many references a stored video contract sent (G8b), or undefined, never throwing. */
export function contractReferences(contract: string | null): number | undefined {
	if (contract === null) return undefined;
	try {
		const references = (JSON.parse(contract) as { references?: unknown } | null)?.references;
		return Number.isSafeInteger(references) &&
			(references as number) >= 1 &&
			(references as number) <= referenceCap
			? (references as number)
			: undefined;
	} catch {
		return undefined;
	}
}

/** The frame roles a stored video contract holds, or undefined, never throwing. */
export function contractFrames(contract: string | null): FrameRole[] | undefined {
	if (contract === null) return undefined;
	try {
		const frames = (JSON.parse(contract) as { frames?: unknown } | null)?.frames;
		return Array.isArray(frames) &&
			frames.length > 0 &&
			frames.length <= 2 &&
			frames.every((role) => role === "start" || role === "end")
			? (frames as FrameRole[])
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * The share map a local-frame video contract holds (G8c): each frame filled from another frame's
 * upload, `{"2": 1}`. Undefined, never throwing, for anything else.
 */
export function contractShared(contract: string | null): Record<string, number> | undefined {
	if (contract === null) return undefined;
	try {
		const shared = (JSON.parse(contract) as { shared?: unknown } | null)?.shared;
		if (!shared || typeof shared !== "object" || Array.isArray(shared)) return undefined;
		const entries = Object.entries(shared);
		return entries.length > 0 && entries.every(([target, from]) => target === "2" && from === 1)
			? (shared as Record<string, number>)
			: undefined;
	} catch {
		return undefined;
	}
}

const adapters = { image: poyoImageAdapter, video: poyoVideoAdapter } as const;

/**
 * How a stored contract is read, by the job's media: NULL keeps the shipped adapter paths (H3 Max
 * included), the current version of that media's adapter reads Poyo.ai's status route, and any
 * other version is held unread.
 */
export function contractReader(
	contract: string | null,
	media: keyof typeof adapters,
	provider = "poyo",
): "shipped" | "current" | "held" {
	if (contract === null) return "shipped";
	try {
		const parsed = JSON.parse(contract) as { v?: unknown; adapter?: unknown };
		if (provider === "toapis" && media !== "image") return "held";
		return parsed.v === 1 &&
			parsed.adapter === (provider === "toapis" ? toapisImageAdapter : adapters[media])
			? "current"
			: "held";
	} catch {
		return "held";
	}
}
