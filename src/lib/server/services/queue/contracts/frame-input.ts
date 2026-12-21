import { isExtReference, issuedExtLimit } from "#lib/shared/media-catalog/seedance-ext.ts";
import { isFrameOperation, operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import {
	grokReferenceLimit,
	isGrokMedia,
	isGrokReference,
} from "../../../../shared/media-catalog/toapis-grok-frames";
import {
	isKlingOmniMedia,
	isKlingOmniReference,
	klingOmniReferenceLimit,
} from "../../../../shared/media-catalog/toapis-kling-omni";
import {
	isKling4Media,
	isKling4Reference,
	kling4LinkIdentity,
	kling4ReferenceLimit,
} from "../../../../shared/media-catalog/toapis-kling4";
import { isWan26Frame } from "../../../../shared/media-catalog/toapis-wan26";
import type { reviewSigner } from "../review-signature";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type FrameKey = { provider?: string; model?: string; route?: string; operation?: string | null };

// Jobs and delivery use the same cap. Ext claims carry their issued limit separately.
export function fixedReferenceLimit(key: FrameKey | undefined) {
	if (isKlingOmniReference(key)) return klingOmniReferenceLimit;
	if (isKling4Reference(key)) return kling4ReferenceLimit;
	if (isGrokReference(key)) return grokReferenceLimit;
}

// HTTP inputs can be returned with an HTTPS upgrade. Bind every position in order.
function orderedInputs(key: FrameKey) {
	return (
		isExtReference(key) ||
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

type Issued = { referenceLimit?: unknown; rowDigest?: unknown; revision?: unknown };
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
	const roles =
		key.operation && isFrameOperation(key.operation) ? operationRoles[key.operation] : [];
	return sign(
		"toapis-frame-binding-v1",
		id,
		key.provider,
		key.model,
		key.route,
		key.operation,
		fixedReferenceLimit(key) !== undefined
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
	const tags = inputs.map((input) => tagFor(sign, id, new URL(input), key));
	const binding = bind(sign, id, key, tags, issued);
	return ordered ? { tags, binding } : { tag: tags[0], binding };
}

// Verify separately so a changed Review key or damaged tag cannot make an echo look distinct.
export function distinctFrameOutput(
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
	// Every ordered position is signed, including repeated URLs. Match the count kept for Jobs.
	const ext = isExtReference(key);
	if (
		ext &&
		(!issuedExtLimit(key.model, issued?.referenceLimit) ||
			typeof issued?.rowDigest !== "string" ||
			!/^[0-9a-f]{64}$/.test(issued.rowDigest))
	)
		return;
	const limit = ext ? Number(issued?.referenceLimit) : fixedReferenceLimit(key);
	const count =
		limit !== undefined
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
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.includes(tagFor(sign, id, url, key));
	};
}
