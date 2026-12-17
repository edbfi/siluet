import { isFrameOperation, operationRoles } from "../../../../shared/media-catalog/frame-roles";
import { isGrokFrame } from "../../../../shared/media-catalog/toapis-grok-frames";
import type { reviewSigner } from "../review-signature";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type FrameKey = { provider?: string; model?: string; route?: string; operation?: string };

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
		isGrokFrame(key) ? roles.map((role, i) => [role, tags[i]]) : tags[0],
	);
}

export function frameInputProof(sign: Sign, id: string, key: FrameKey, inputs: readonly string[]) {
	const grok = isGrokFrame(key);
	const tags = inputs.map((input) => tagFor(sign, id, new URL(input), grok));
	const binding = bind(sign, id, key, tags);
	return grok ? { tags, binding } : { tag: tags[0], binding };
}

// Verify separately so a changed Review key or damaged tag cannot make an echo look distinct.
export function distinctFrameOutput(
	sign: Sign | undefined,
	id: string,
	key: FrameKey,
	proof: unknown,
) {
	if (
		!sign ||
		!proof ||
		typeof proof !== "object" ||
		!("binding" in proof) ||
		!key.operation ||
		!isFrameOperation(key.operation)
	)
		return;
	const grok = isGrokFrame(key);
	const tags = grok ? "tags" in proof && proof.tags : "tag" in proof && [proof.tag];
	if (
		!Array.isArray(tags) ||
		tags.length !== operationRoles[key.operation].length ||
		!tags.every((tag) => typeof tag === "string" && /^[0-9a-f]{64}$/.test(tag)) ||
		proof.binding !== bind(sign, id, key, tags)
	)
		return;
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && !tags.includes(tagFor(sign, id, url, grok));
	};
}
