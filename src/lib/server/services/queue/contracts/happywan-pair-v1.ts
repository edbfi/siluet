import { isDeepStrictEqual } from "node:util";
import { isRecord } from "../../../providers/connection-check";
import { generationSettings } from "./happywan-generation-v1";
import { generationV4 } from "./happywan-generation-v4";

// Frozen offline agreement. Use the reviewed single-video settings and
// evidence, but give the two originals their own roles, budgets and reader.
const { capture, exportBytes, freeBytes, preview } = generationV4.delivery;
const key = {
	provider: "toapis",
	model: "happywan",
	operation: "text-to-video",
	route: "POST /v1/videos/generations",
} as const;
const ratios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"];
const delivery = {
	capture,
	exportBytes,
	freeBytes,
	totalBytes: 2 * capture.bytes,
	video: preview,
	frame: {
		mime: "image/jpeg",
		pixels: 20_000_000,
		edge: 16_384,
		bytes: 80 * 1024 * 1024,
		orientation: "upright-or-absent",
	},
	notice:
		"Allow 512 MiB per file, up to 1 GiB for both originals, plus space for previews and exports. Keep an additional 512 MiB free. Each file saves separately. A verified preview may be unavailable even when you can export the original.",
} as const;

/** Reuse the issued capture, export and JPEG rules without exposing the frozen source. */
export function pairDeliveryV1() {
	return structuredClone(delivery);
}

export function happyWanPairProfile(settings: Readonly<Record<string, unknown>>) {
	const base = generationSettings(key.provider, key.model, 0, settings);
	if (!base || typeof settings.ratio !== "string" || !ratios.includes(settings.ratio)) return null;
	const requested = { ...base, return_last_frame: true } as const;
	if (!isDeepStrictEqual(requested, settings)) return null;
	return structuredClone({
		issuer: "shared-original",
		kind: "video-and-last-frame",
		version: 1,
		operationKey: key,
		rowDigest: generationV4.rows.toapis.happywan[key.operation],
		evidence: generationV4.providerEvidence.toapis,
		correlation: null,
		settings: requested,
		result: { count: 1, roles: ["video", "last-frame"] },
		delivery,
	} as const);
}
export type HappyWanPairProfile = NonNullable<ReturnType<typeof happyWanPairProfile>>;

export function matchesHappyWanPair(value: unknown): value is HappyWanPairProfile {
	return (
		isRecord(value) &&
		isRecord(value.settings) &&
		isDeepStrictEqual(value, happyWanPairProfile(value.settings))
	);
}
