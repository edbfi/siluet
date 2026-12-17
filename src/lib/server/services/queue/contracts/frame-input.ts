import { isFrameOperation, operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { isGeminiOmniFrame } from "../../../../shared/media-catalog/gemini-omni";
import {
	grokReferenceLimit,
	isGrokMedia,
	isGrokReference,
} from "../../../../shared/media-catalog/toapis-grok-frames";
import { isKlingFlashFrame } from "../../../../shared/media-catalog/toapis-kling-flash";
import { isKlingOmniFrame } from "../../../../shared/media-catalog/toapis-kling-omni";
import { isWan26Frame } from "../../../../shared/media-catalog/toapis-wan26";
import type { reviewSigner } from "../review-signature";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type FrameKey = { provider?: string; model?: string; route?: string; operation?: string | null };

// HTTP inputs can be returned with an HTTPS upgrade. Bind every position in order.
function orderedInputs(key: FrameKey) {
	return isGrokMedia(key) || isWan26Frame(key) || isKlingOmniFrame(key) || isKlingFlashFrame(key);
}

export function requiresInputProof(key: FrameKey | undefined) {
	return !!key && (orderedInputs(key) || isGeminiOmniFrame(key));
}

function tagFor(sign: Sign, id: string, url: URL, upgrade: boolean) {
	// Media requests include the signed query but never the fragment.
	url.hash = "";
	if (upgrade && url.protocol === "http:") url.protocol = "https:";
	return sign("toapis-frame-input-v1", id, url.href);
}

function bind(sign: Sign, id: string, key: FrameKey, tags: readonly string[]) {
	const roles =
		key.operation && isFrameOperation(key.operation) ? operationRoles[key.operation] : [];
	return sign(
		"toapis-frame-binding-v1",
		id,
		key.provider,
		key.model,
		key.route,
		key.operation,
		isGrokReference(key)
			? tags
			: orderedInputs(key)
				? roles.map((role, i) => [role, tags[i]])
				: tags[0],
	);
}

export function frameInputProof(sign: Sign, id: string, key: FrameKey, inputs: readonly string[]) {
	const ordered = orderedInputs(key);
	const tags = inputs.map((input) => tagFor(sign, id, new URL(input), ordered));
	const binding = bind(sign, id, key, tags);
	return ordered ? { tags, binding } : { tag: tags[0], binding };
}

// Verify separately so a changed Review key or damaged tag cannot make an echo look distinct.
export function distinctFrameOutput(
	sign: Sign | undefined,
	id: string,
	key: FrameKey,
	proof: unknown,
	referenceCount?: unknown,
) {
	if (!sign || !proof || typeof proof !== "object" || !("binding" in proof) || !key.operation)
		return;
	const ordered = orderedInputs(key);
	// Every ordered position is signed, including repeated URLs. Match the count kept for Jobs.
	const count = isGrokReference(key)
		? typeof referenceCount === "number" &&
			referenceCount >= 1 &&
			referenceCount <= grokReferenceLimit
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
		proof.binding !== bind(sign, id, key, tags)
	)
		return;
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.includes(tagFor(sign, id, url, ordered));
	};
}
