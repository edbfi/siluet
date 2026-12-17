import type { reviewSigner } from "../review-signature";

type Sign = Awaited<ReturnType<typeof reviewSigner>>;
type FrameKey = { provider?: string; model?: string; route?: string; operation?: string };

function tagFor(sign: Sign, id: string, url: URL) {
	// Media requests include the signed query but never the fragment.
	url.hash = "";
	return sign("toapis-frame-input-v1", id, url.href);
}

function bind(sign: Sign, id: string, key: FrameKey, tag: string) {
	return sign(
		"toapis-frame-binding-v1",
		id,
		key.provider,
		key.model,
		key.route,
		key.operation,
		tag,
	);
}

export function frameInputProof(sign: Sign, id: string, key: FrameKey, input: string) {
	const tag = tagFor(sign, id, new URL(input));
	return { tag, binding: bind(sign, id, key, tag) };
}

// Verify separately so a changed Review key or damaged tag cannot make an echo look distinct.
export function distinctFrameOutput(
	sign: Sign | undefined,
	id: string,
	key: FrameKey,
	proof: unknown,
) {
	if (!sign || !proof || typeof proof !== "object" || !("tag" in proof) || !("binding" in proof))
		return;
	const { tag, binding } = proof;
	if (
		typeof tag !== "string" ||
		!/^[0-9a-f]{64}$/.test(tag) ||
		binding !== bind(sign, id, key, tag)
	)
		return;
	return (value: unknown) => {
		const url = typeof value === "string" && URL.parse(value);
		return !!url && tagFor(sign, id, url) !== tag;
	};
}
