import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import {
	extensionMp4Profile,
	type Mp4Facts,
	parseMp4StageDescriptor,
} from "../../../shared/media-staging/descriptor";
import type { InventoryKey } from "../../../shared/providers/inventory";
import { validExtensionTotal } from "../../../shared/video-studio/seedance-extension";
import {
	inputPictureFits,
	mp4InputMaximumSeconds,
	mp4MiniMinimumSeconds,
} from "../video-media/limits";
import type { FileStages, StageScope } from "./stages";

// The two terms come from the verified track’s unsigned 32-bit display fields.
function displayFits(ratio: { numerator: string; denominator: string }) {
	if (
		typeof ratio?.numerator !== "string" ||
		typeof ratio.denominator !== "string" ||
		!/^[1-9]\d{0,9}$/.test(ratio.numerator) ||
		!/^[1-9]\d{0,9}$/.test(ratio.denominator)
	)
		return false;
	const width = BigInt(ratio.numerator);
	const height = BigInt(ratio.denominator);
	return (
		width <= 0xffffffffn &&
		height <= 0xffffffffn &&
		2n * width <= 5n * height &&
		2n * height <= 5n * width
	);
}

/** The same measurements gate Review, first claim and the final filled body. */
export function measuredExtension(mp4: Mp4Facts | undefined, model: string, total: unknown) {
	if (
		!mp4?.extension ||
		mp4.extension.profile !== extensionMp4Profile ||
		mp4.extension.model !== model ||
		mp4.flash !== undefined ||
		mp4.miniDuration !== undefined ||
		mp4.codec !== "avc1" ||
		(mp4.audio !== undefined && mp4.audio !== "aac-lc") ||
		!Number.isInteger(mp4.width) ||
		!Number.isInteger(mp4.height) ||
		!inputPictureFits(mp4.width, mp4.height) ||
		!(mp4.duration >= mp4MiniMinimumSeconds && mp4.duration <= mp4InputMaximumSeconds) ||
		!displayFits(mp4.extension.displayRatio) ||
		!validExtensionTotal(mp4.extension.counted, total)
	)
		return null;
	return { ...mp4, extension: mp4.extension };
}

/** Offline M8a. Return the server-only source terms for a later signed Review.
 * The caller supplies the authenticated scope. Measurements never come from the request. */
export async function reviewExtensionSource(
	stages: FileStages,
	readCleaning: () => Promise<CleaningSetting>,
	{ owner, session, draft }: StageScope,
	{ provider, route, model, operation }: InventoryKey,
	source: unknown,
	total: unknown,
) {
	if (
		provider !== "toapis" ||
		route !== "POST /v1/videos/generations" ||
		operation !== "video-extension" ||
		(model !== "seedance-2-5" && model !== "seedance-2-5-flash")
	)
		return null;
	const expected = parseMp4StageDescriptor(source);
	if (!expected?.generation || expected.draft !== draft) return null;
	const scope = { owner, session, draft };
	const candidate = stages.inspectExtension(scope, expected);
	if (!candidate) return null;
	const mp4 = measuredExtension(candidate.mp4, model, total);
	if (!mp4 || typeof total !== "number") return null;
	const { enabled, revision } = await readCleaning();
	if (revision !== candidate.revision || enabled !== (expected.transform === "none")) return null;
	const stage = await candidate.verifyAndRenew(async () => {
		const current = await readCleaning();
		return current.revision === revision && current.enabled === enabled;
	});
	if (!stage) return null;
	return {
		scope,
		key: { provider, route, model, operation },
		role: "reference_video",
		stage,
		mp4,
		cleaning: { enabled, revision },
		total,
	} as const;
}

export type ExtensionSource = NonNullable<Awaited<ReturnType<typeof reviewExtensionSource>>>;
