import {
	type ExtMediaCounts,
	isExtMedia,
	isExtMediaCounts,
	isExtMixed,
	isExtReference,
	issuedExtLimit,
} from "#lib/shared/media-catalog/seedance-ext.ts";
import { isFrameOperation, operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import { isGrokMedia, isGrokReference } from "../../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniMedia,
	isKlingOmniReference,
} from "../../../../shared/media-catalog/toapis-kling-omni";
import {
	isKling4Media,
	isKling4Reference,
	kling4LinkIdentity,
} from "../../../../shared/media-catalog/toapis-kling4";
import { isWan26Frame } from "../../../../shared/media-catalog/toapis-wan26";
import type { reviewSigner } from "../review-signature";
import { issuedExtMixed, issuedReferenceLimit } from "./issued-references";
import { mediaFile } from "./media-file";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type FrameKey = { provider?: string; model?: string; route?: string; operation?: string | null };

// Operations other than Ext that sign every image link in order. Ext does too, but is handled
// separately because its claims carry their issued limit.
export const signsReferences = (key: FrameKey | undefined) =>
	isKlingOmniReference(key) || isKling4Reference(key) || isGrokReference(key);

// HTTP inputs can be returned with an HTTPS upgrade. Bind every position in order.
function orderedInputs(key: FrameKey) {
	return (
		isExtMedia(key) ||
		isGrokMedia(key) ||
		isWan26Frame(key) ||
		isKlingOmniMedia(key) ||
		isKling4Media(key)
	);
}

export function requiresInputProof(key: FrameKey | undefined) {
	return !!key && (orderedInputs(key) || isGeminiOmniFrame(key));
}

function tagFor(sign: Sign, id: string, url: URL, key: FrameKey) {
	if (isKling4Reference(key)) return sign("toapis-frame-input-v1", id, kling4LinkIdentity(url));
	// Media requests include the signed query but never the fragment.
	url.hash = "";
	if (orderedInputs(key) && url.protocol === "http:") url.protocol = "https:";
	return sign("toapis-frame-input-v1", id, url.href);
}

// A clip or a file linked as a sound can pass the MP4 check, so a returned one is matched by its
// file. An image cannot, and keeps the exact comparison.
const fileTag = (sign: Sign, id: string, url: URL) =>
	sign("toapis-ext-media-file-v1", id, mediaFile(url));

type Issued = {
	mediaCounts?: unknown;
	referenceLimit?: unknown;
	rowDigest?: unknown;
	revision?: unknown;
};
const digest = /^[0-9a-f]{64}$/;
/** The mixed Ext claim's role counts, once its digest, revision and counts all have their issued form. */
function mixedCounts(key: FrameKey, issued: Issued | undefined): ExtMediaCounts | undefined {
	return isExtMixed(key) &&
		typeof issued?.rowDigest === "string" &&
		digest.test(issued.rowDigest) &&
		typeof issued.revision === "string" &&
		digest.test(issued.revision) &&
		isExtMediaCounts(issued.mediaCounts, issuedExtMixed)
		? issued.mediaCounts
		: undefined;
}
function bind(sign: Sign, id: string, key: FrameKey, tags: readonly string[], issued?: Issued) {
	if (isExtReference(key))
		return sign(
			"toapis-ext-reference-v1",
			id,
			key.provider,
			key.model,
			key.route,
			key.operation,
			issued?.rowDigest,
			issued?.revision,
			issued?.referenceLimit,
			tags,
		);
	if (isExtMixed(key)) {
		const { image, video, audio } = (issued?.mediaCounts ?? {}) as Partial<ExtMediaCounts>;
		return sign(
			"toapis-ext-mixed-v1",
			id,
			key.provider,
			key.model,
			key.route,
			key.operation,
			issued?.rowDigest,
			issued?.revision,
			[image, video, audio],
			tags,
		);
	}
	const roles =
		key.operation && isFrameOperation(key.operation) ? operationRoles[key.operation] : [];
	return sign(
		"toapis-frame-binding-v1",
		id,
		key.provider,
		key.model,
		key.route,
		key.operation,
		signsReferences(key)
			? tags
			: orderedInputs(key)
				? roles.map((role, i) => [role, tags[i]])
				: tags[0],
	);
}

export function frameInputProof(
	sign: Sign,
	id: string,
	key: FrameKey,
	inputs: readonly string[],
	issued?: Issued,
) {
	const ordered = orderedInputs(key);
	const images = mixedCounts(key, issued)?.image ?? inputs.length;
	const tags = inputs.map((input, i) =>
		i < images ? tagFor(sign, id, new URL(input), key) : fileTag(sign, id, new URL(input)),
	);
	const binding = bind(sign, id, key, tags, issued);
	return ordered ? { tags, binding } : { tag: tags[0], binding };
}

// Verify separately so a changed Review key or damaged tag cannot make an echo look distinct.
function verifiedTags(
	sign: Sign | undefined,
	id: string,
	key: FrameKey,
	proof: unknown,
	referenceCount?: unknown,
	issued?: Issued,
) {
	if (!sign || !proof || typeof proof !== "object" || !("binding" in proof) || !key.operation)
		return;
	const ordered = orderedInputs(key);
	const mixed = mixedCounts(key, issued);
	if (isExtMixed(key) && !mixed) return;
	// Every ordered position is signed, including repeated URLs. Match the count kept for Jobs.
	const ext = isExtReference(key);
	if (
		ext &&
		(!issuedExtLimit(key.model, issued?.referenceLimit) ||
			typeof issued?.rowDigest !== "string" ||
			!/^[0-9a-f]{64}$/.test(issued.rowDigest))
	)
		return;
	const limit = ext
		? Number(issued?.referenceLimit)
		: signsReferences(key)
			? issuedReferenceLimit(key)
			: undefined;
	const count = mixed
		? mixed.image + mixed.video + mixed.audio
		: limit !== undefined
			? typeof referenceCount === "number" && referenceCount >= 1 && referenceCount <= limit
				? referenceCount
				: undefined
			: isFrameOperation(key.operation)
				? operationRoles[key.operation].length
				: undefined;
	const tags = ordered ? "tags" in proof && proof.tags : "tag" in proof && [proof.tag];
	if (
		!Array.isArray(tags) ||
		tags.length !== count ||
		!tags.every((tag) => typeof tag === "string" && /^[0-9a-f]{64}$/.test(tag)) ||
		proof.binding !== bind(sign, id, key, tags, issued)
	)
		return;
	const images = mixed?.image ?? tags.length;
	return { tags: tags.slice(0, images), files: tags.slice(images) };
}

/** Whether a returned link is none of the submitted ones. Without intact proof there is no answer. */
export function distinctFrameOutput(
	...input: Parameters<typeof verifiedTags>
): ((value: unknown) => boolean) | undefined {
	const [sign, id, key] = input;
	const inputs = verifiedTags(...input);
	if (!sign || !inputs) return;
	return (value) => {
		const url = typeof value === "string" && URL.parse(value);
		return (
			!!url &&
			!(inputs.files.length && inputs.files.includes(fileTag(sign, id, url))) &&
			!inputs.tags.includes(tagFor(sign, id, url, key))
		);
	};
}

/** Whether a returned link is a submitted clip or sound, so Jobs can say why nothing was saved. */
export function submittedFile(
	...input: Parameters<typeof verifiedTags>
): ((value: unknown) => boolean) | undefined {
	const [sign, id] = input;
	const files = verifiedTags(...input)?.files;
	if (!sign || !files?.length) return;
	return (value) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && files.includes(fileTag(sign, id, url));
	};
}
