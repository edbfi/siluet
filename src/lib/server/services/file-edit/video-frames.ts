// Local frames on derived Poyo.ai frame rows (G8c, catalog engine spec "Local files on derived
// video rows"): a frame slot carries a public URL or a staged JPEG or PNG, and the same file may
// fill both slots. Review and the claim read each distinct stage handle once, and one upload
// serves every slot that carries its digest.
import {
	filePlaceholder,
	type StageDescriptor,
	slotPlaceholder,
} from "../../../shared/image-studio/file-edit";
import { type FrameOperation, isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import { parseStageDescriptor } from "../../../shared/media-staging/descriptor";
import { isRecord } from "../../providers/connection-check";
import { parseDerivedVideoRequest } from "../queue/derived-video";
import type { OrderedReference } from "./request";

/** A frame slot as the signed draft records it: its URL, or `{kind: "file"}` with its stage beside. */
export type SignedFrame = string | { readonly kind: "file" };

/** One distinct stage handle, in first-slot order, with every 1-based slot that uses it. */
export type FrameHandle = { readonly stage: StageDescriptor; readonly positions: number[] };

/**
 * One distinct digest, in role order: the slot it uploads from, every slot its hosted URL fills
 * and the index of the handle whose bytes it sends.
 */
export type FrameUpload = {
	readonly position: number;
	readonly positions: number[];
	readonly handle: number;
};

/** A derived Poyo.ai frame request with at least one local frame, parsed by shape alone. */
export type DerivedVideoFileRequest = {
	readonly derivedVideoFile: true;
	readonly key: QueueKey<FrameOperation>;
	readonly draft: {
		readonly model: string;
		readonly operation: FrameOperation;
		readonly prompt: string;
		readonly options: Record<string, string | number | boolean>;
		readonly frames: SignedFrame[];
	};
	readonly slots: OrderedReference[];
	/** Every file slot with its stage, in role order; a shared file appears in each of its slots. */
	readonly files: { position: number; stage: StageDescriptor }[];
	readonly handles: FrameHandle[];
	readonly uploads: FrameUpload[];
	readonly input: { readonly provider: "poyo"; readonly model: string };
	readonly acceptUnknown: boolean;
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

const placeholderHost = new URL(filePlaceholder).hostname;

/** Every slot each distinct handle fills, in first-slot order; null when one handle names two copies. */
export function frameHandles(files: readonly { position: number; stage: StageDescriptor }[]) {
	const handles: FrameHandle[] = [];
	for (const { position, stage } of files) {
		const found = handles.find((entry) => entry.stage.handle === stage.handle);
		if (!found) handles.push({ stage, positions: [position] });
		else if (JSON.stringify(found.stage) !== JSON.stringify(stage)) return null;
		else found.positions.push(position);
	}
	return handles;
}

/** One upload per distinct digest, in role order, from the first slot that carries it. */
export function frameUploads(
	files: readonly { position: number; stage: StageDescriptor }[],
	handles: readonly FrameHandle[],
): FrameUpload[] {
	const uploads: (FrameUpload & { digest: string })[] = [];
	for (const { position, stage } of files) {
		const found = uploads.find((entry) => entry.digest === stage.digest);
		if (found) found.positions.push(position);
		else
			uploads.push({
				digest: stage.digest,
				position,
				positions: [position],
				handle: handles.findIndex((entry) => entry.stage.handle === stage.handle),
			});
	}
	return uploads.map(({ digest: _digest, ...upload }) => upload);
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
			const stage = parseStageDescriptor(frame.stage) as StageDescriptor | null;
			if (!stage) return null;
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
			...value,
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
		input: { provider: "poyo", model: shaped.key.model },
		acceptUnknown: shaped.acceptUnknown,
		acknowledgeD4: shaped.acknowledgeD4,
		token: shaped.token,
	};
}
