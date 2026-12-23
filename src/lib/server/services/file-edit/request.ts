import { allowsBriaGif } from "../../../shared/image-studio/bria-gif";
import type { DerivedDraft, DerivedReference } from "../../../shared/image-studio/derived";
import {
	filePlaceholder,
	isFilePlaceholderHost,
	type StageDescriptor,
	slotPlaceholder,
} from "../../../shared/image-studio/file-edit";
import { isBriaWebpKey, isQwenWebpKey } from "../../../shared/image-studio/local-webp";
import {
	type ElementSources,
	parseReferenceUrl,
	referenceCap,
} from "../../../shared/image-studio/references";
import { buildSeedreamRequest } from "../../../shared/image-studio/seedream";
import { isFrameOperation } from "../../../shared/media-catalog/frame-roles";
import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import {
	isJpegOrPng,
	parseStageDescriptor,
	type StagedMediaDescriptor,
} from "../../../shared/media-staging/descriptor";
import { isH3LocalReference } from "../../../shared/video-studio/h3-local-references";
import { isRecord } from "../../providers/connection-check";
import type { ReviewedImageRequest } from "../../providers/image-job";
import type { VideoFileRequest } from "../../providers/poyo/file-edit";
import type { ToapisFileVideoRequest } from "../../providers/toapis/file-edit";
import { continuedShape } from "../queue/derived";
import { parseQueueRequest } from "../queue/request";
import type { ResolvedDraft } from "./draft-identity";
import type { NanoFileDispatch } from "./image/nano";
import { parseVideoFrameFiles, type StagedVideoRequest } from "./video-frames";
import { parseVideoReferenceFiles } from "./video-references";

/**
 * What a file request sends once its uploads return: the edit with every slot's URL, in slot
 * order, or null when the filled body no longer validates. A request may also check each upload
 * receipt against its slot's constraint before the receipt is stored.
 */
export type FileSend = {
	readonly build: (urls: readonly string[]) => ReviewedImageRequest | null;
	readonly accepts?: (position: number, url: string) => boolean;
};

/**
 * One upload of a claimed job: the slot it uploads from, every slot its hosted URL fills, and the
 * index of the claimed stage whose bytes it sends.
 */
export type PlannedUpload = {
	readonly position: number;
	readonly positions: readonly number[];
	readonly handle: number;
};

/** What the dispatcher reads of a claimed file request: its slots, files, provider and send. */
export type FileDispatch = {
	readonly elements?: ElementSources;
	readonly input: { readonly provider: FileRequest["input"]["provider"] };
	readonly slots: readonly DispatchSlot[];
	readonly files: readonly { position: number; stage: StagedMediaDescriptor }[];
	/** Group compatible slots by digest, size and MIME. Otherwise upload each file separately. */
	readonly uploads?: readonly PlannedUpload[];
} & (
	| (FileSend & { readonly video?: undefined; readonly nano?: NanoFileDispatch })
	| {
			/** A frame job submits one video through Poyo.ai's video adapter (G8c). */
			readonly video: true;
			readonly nano?: never;
			readonly referenceFiles?: true;
			readonly validateTemplate?: () => boolean;
			readonly positionOfHandle?: (handle: number) => number | undefined;
			readonly build: (urls: readonly string[]) => VideoFileRequest | null;
			readonly accepts?: (position: number, url: string) => boolean;
	  }
	| {
			readonly video: "toapis";
			readonly nano?: never;
			/** The Save limit in seconds that the claim records. */
			readonly save: number | null;
			readonly matchesExtension?: (
				draft: ResolvedDraft,
				body: ToapisFileVideoRequest["body"],
			) => boolean;
			readonly build: (urls: readonly string[]) => ToapisFileVideoRequest | null;
			readonly accepts: (position: number, url: string) => boolean;
	  }
);

/** Seedream's builder: its reviewed edit with each slot's URL in place. */
const seedreamSend = (input: Parameters<typeof buildSeedreamRequest>[0]): FileSend => ({
	build: (urls) => buildSeedreamRequest(input, (_reference, index) => urls[index]),
});

/** One ordered reference: a public URL as typed, or a staged local file. */
export type OrderedReference =
	{ kind: "url"; url: string } | { kind: "file"; stage: StageDescriptor };
export type DispatchSlot = OrderedReference | { kind: "file"; stage: StagedMediaDescriptor };

const sortedOptions = (options: unknown) =>
	Object.fromEntries(
		Object.entries(isRecord(options) ? options : {}).sort(([a], [b]) => a.localeCompare(b)),
	);

/** Validate the exact edit options with `urls` as the references, as a URL edit would. */
function editRequest(
	request: Record<string, unknown>,
	draft: Record<string, unknown>,
	urls: string[],
	action: "review" | "submit",
) {
	const live = parseQueueRequest(
		{
			...request,
			draft: { ...draft, references: urls.map((url) => ({ kind: "url", url })) },
		},
		action,
	);
	if (live?.entry.mode !== "edit" || live.count !== 1 || live.retryLimit !== 0) return null;
	const { input } = live;
	if (input.model !== "seedream-5.5" && input.model !== "doubao-seedream-5-5") return null;
	return { ...live, input };
}

/** Positions sharing a trimmed URL, a stage handle or a verified digest. */
function duplicatePositions(slots: OrderedReference[]) {
	const seen = new Map<string, number>();
	const positions = new Set<number>();
	for (const [index, slot] of slots.entries()) {
		const keys =
			slot.kind === "url"
				? [`url ${slot.url}`]
				: [`handle ${slot.stage.handle}`, `digest ${slot.stage.digest}`];
		for (const key of keys) {
			const first = seen.get(key);
			if (first === undefined) seen.set(key, index + 1);
			else positions.add(first).add(index + 1);
		}
	}
	return [...positions].sort((a, b) => a - b);
}

/**
 * The single-file body R1b's Review issued (version 2): the flat URL-edit wire format with
 * the bare upload placeholder as its only reference and a top-level stage. Queue parses it
 * only to replay a claimed job or to answer an unused Review `stale`.
 */
function parseR1bBody(value: Record<string, unknown>, action: "review" | "submit") {
	const { stage, ...request } = value;
	const parsed = parseStageDescriptor(stage);
	const draft = request.draft;
	if (!parsed || !isJpegOrPng(parsed.mime) || !isRecord(draft) || !Array.isArray(draft.references))
		return null;
	const [ref] = draft.references;
	if (
		draft.references.length !== 1 ||
		!isRecord(ref) ||
		Object.keys(ref).length !== 2 ||
		ref.kind !== "upload" ||
		ref.url !== filePlaceholder
	)
		return null;
	const live = editRequest(request, draft, [filePlaceholder], action);
	if (!live) return null;
	return {
		...live,
		...seedreamSend(live.input),
		version: 2 as const,
		draft: {
			operation: draft.operation,
			provider: draft.provider,
			prompt: draft.prompt,
			references: [{ kind: "upload", url: filePlaceholder }],
			options: sortedOptions(draft.options),
		},
		slots: [{ kind: "file", stage: parsed }] as OrderedReference[],
		files: [{ position: 1, stage: parsed }],
	};
}

/**
 * A derived Poyo.ai edit with at least one local file, parsed by shape alone: Review and a new
 * claim resolve its row and template, and a claimed job replays without one. Its draft signs
 * each file slot by position (`{kind: "file"}`); the stages are signed beside it. Any guides
 * follow the references, so `slots` and `files` count positions across both.
 */
export type DerivedFileRequest = {
	readonly derived: true;
	readonly continues?: string;
	readonly version: 3;
	readonly key: QueueKey;
	readonly draft: DerivedDraft;
	readonly slots: OrderedReference[];
	readonly files: { position: number; stage: StageDescriptor }[];
	readonly input: { readonly provider: "poyo" | "toapis"; readonly model: string };
	readonly acceptUnknown: boolean;
	/** The closed-absent acknowledgement (D4), present only as `true` on a submit. */
	readonly acknowledgeD4: boolean;
	readonly token: unknown;
};

/** The slots of an ordered body: public URLs and staged files, in order. */
function orderedSlots(references: unknown[], urlKeys: readonly string[]) {
	const slots: OrderedReference[] = [];
	for (const reference of references) {
		if (!isRecord(reference)) return null;
		const keys = Object.keys(reference).sort().join();
		if (reference.kind === "url" && typeof reference.url === "string") {
			if (!urlKeys.includes(keys)) return null;
			if (reference.hostname !== undefined && typeof reference.hostname !== "string") return null;
			slots.push({ kind: "url", url: reference.url.trim() });
		} else if (reference.kind === "file" && keys === "kind,stage") {
			const stage = parseStageDescriptor(reference.stage);
			if (!stage) return null;
			slots.push({ kind: "file", stage });
		} else return null;
	}
	return slots;
}

/** Slots with at least one file, no repeat and no URL standing in for an upload. */
function checkedSlots(
	slots: OrderedReference[],
): { files: { position: number; stage: StageDescriptor }[] } | Duplicate | null {
	const files = slots.flatMap((slot, index) =>
		slot.kind === "file" ? [{ position: index + 1, stage: slot.stage }] : [],
	);
	if (!files.length) return null;
	const duplicates = duplicatePositions(slots);
	if (duplicates.length) return { error: "duplicate", positions: duplicates };
	// A URL slot may never stand in for a file's upload.
	for (const slot of slots)
		if (slot.kind === "url" && isFilePlaceholderHost(URL.parse(slot.url)?.hostname)) return null;
	return { files };
}

function parseDerivedFile(
	value: Record<string, unknown>,
	action: "review" | "submit",
): DerivedFileRequest | Duplicate | null {
	const shape = continuedShape(
		value,
		action,
		(references, guides = []) =>
			// The row's ranges and the local-file cap are checked at Review and Queue, so more files
			// than Poyo.ai uploads in one request still parse and answer `uploads`.
			Array.isArray(references) && Array.isArray(guides) && references.length >= 1,
	);
	if (
		!shape ||
		shape.key.operation === "localized-mask-image-edit" ||
		(shape.continues && shape.key.operation !== "reference-image-edit")
	)
		return null;
	// Guides follow the references in one position space: slots, files and repeats are global.
	const own = (shape.draft.references ?? []) as unknown[];
	const guides = shape.draft.guides as unknown[] | undefined;
	const references = [...own, ...(guides ?? [])];
	const slots = orderedSlots(references, ["kind,url"]);
	if (!slots) return null;
	// Each URL slot is sent as it stands, so it must already be the public URL the draft checks.
	for (const reference of references)
		if (
			isRecord(reference) &&
			reference.kind === "url" &&
			parseReferenceUrl(String(reference.url))?.url !== reference.url
		)
			return null;
	const checked = checkedSlots(slots);
	if (!checked || "error" in checked) return checked;
	if (
		checked.files.some(({ stage }) => stage.mime === "image/webp") &&
		(!(isBriaWebpKey(shape.key) || isQwenWebpKey(shape.key)) ||
			slots.length !== 1 ||
			own.length !== 1)
	)
		return null;
	if (
		checked.files.some(
			({ stage }) =>
				stage.mime === "image/gif" &&
				!allowsBriaGif(shape.key, stage.size, own.length === 1 ? slots.length : 0),
		)
	)
		return null;
	const signed = slots.map(
		(slot): DerivedReference =>
			slot.kind === "url" ? { kind: "url", url: slot.url } : { kind: "file" },
	);
	return {
		derived: true,
		version: 3,
		key: shape.key,
		...(shape.continues && { continues: shape.continues }),
		draft: {
			...shape.draft,
			references: signed.slice(0, own.length),
			...(guides && { guides: signed.slice(own.length) }),
		},
		slots,
		files: checked.files,
		input: { provider: shape.key.provider, model: shape.key.model },
		acceptUnknown: value.acceptUnknown as boolean,
		acknowledgeD4: shape.acknowledgeD4,
		token: value.token,
	};
}

/**
 * Parse a file Review or Queue body: one edit with ordered references, each a public URL
 * or a staged file, at least one file, one request and zero retries. Each file slot carries its
 * own seven-key stage. A body whose draft names its model is a derived edit; any other is a
 * Seedream edit. A Seedream body's duplicates answer with their positions before any URL is
 * parsed; a derived body's URL slots must first be canonical public URLs. A derived frame body
 * (G8c) carries its frames instead, and its start and end may repeat one file or URL.
 */
export function parseFileRequest(
	value: unknown,
	action: "review" | "submit" = "review",
):
	| FileRequest
	| DerivedFileRequest
	| StagedVideoRequest
	| Duplicate
	| ReturnType<typeof parseVideoReferenceFiles> {
	if (!isRecord(value)) return null;
	const key = value.operationKey;
	if (isRecord(key) && isH3LocalReference(key)) return parseVideoReferenceFiles(value, action);
	// A Seedream body carries its released key too; only a derived draft names its model.
	if ("operationKey" in value && isRecord(value.draft) && "model" in value.draft)
		return isRecord(value.operationKey) &&
			typeof value.operationKey.operation === "string" &&
			isFrameOperation(value.operationKey.operation)
			? parseVideoFrameFiles(value, action)
			: parseDerivedFile(value, action);
	if ("stage" in value) return parseR1bBody(value, action);
	const draft = value.draft;
	if (!isRecord(draft) || !Array.isArray(draft.references)) return null;
	const references: unknown[] = draft.references;
	if (references.length < 1 || references.length > referenceCap) return null;
	const slots = orderedSlots(references, ["kind,url", "hostname,kind,url"]);
	if (!slots) return null;
	const checked = checkedSlots(slots);
	if (!checked || "error" in checked) return checked;
	if (checked.files.some(({ stage }) => !isJpegOrPng(stage.mime))) return null;
	return orderedRequest(value, draft, slots, checked.files, action);
}

function orderedRequest(
	value: Record<string, unknown>,
	draft: Record<string, unknown>,
	slots: OrderedReference[],
	files: { position: number; stage: StageDescriptor }[],
	action: "review" | "submit",
) {
	const live = editRequest(
		value,
		draft,
		slots.map((slot, index) => (slot.kind === "url" ? slot.url : slotPlaceholder(index + 1))),
		action,
	);
	if (!live) return null;
	return {
		...live,
		...seedreamSend(live.input),
		version: 3 as const,
		draft: {
			operation: draft.operation,
			provider: draft.provider,
			prompt: draft.prompt,
			references: slots.map((slot) =>
				slot.kind === "url" ? { kind: "url", url: slot.url } : { kind: "file" },
			),
			options: sortedOptions(draft.options),
		},
		slots,
		files,
	};
}
type Duplicate = { error: "duplicate"; positions: number[] };
export type FileRequest = NonNullable<
	ReturnType<typeof parseR1bBody> | ReturnType<typeof orderedRequest>
>;
