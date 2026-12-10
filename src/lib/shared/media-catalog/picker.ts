import type { PickerProvider, ReviewOnlyRow } from "./picker-row";
import poyoProjection from "./poyo-picker.json";
import { expandRows, type Tabulated } from "./projection-tables";
import toapisProjection from "./toapis-picker.json";
import { toapisVideoRows } from "./toapis-video-rows";

export type { PickerProvider, ReviewOnlyRow } from "./picker-row";

/** Every derived Poyo.ai row the picker lists, expanded once from its compact projection. */
export const poyoPickerRows = expandRows<ReviewOnlyRow>(poyoProjection as unknown as Tabulated);

/** Every derived row the picker lists: Poyo.ai's, then ToAPIs' image rows (G10a). */
export const pickerRows: readonly ReviewOnlyRow[] = [
	...poyoPickerRows,
	...expandRows<ReviewOnlyRow>(toapisProjection as unknown as Tabulated),
];

const providerNames: Record<PickerProvider, string> = { poyo: "Poyo.ai", toapis: "ToAPIs" };

/** The contract family a derived row belongs to, as the picker groups it. */
export const reviewOnlyFamily = (
	media: ReviewOnlyRow["media"],
	provider: PickerProvider = "poyo",
) => `${providerNames[provider]} ${media}`;

/**
 * A derived row's picker value, `provider:model`: two providers may list the same exact ID. No
 * provider name contains a colon, so the token splits at the first one.
 */
export const pickerToken = (row: Pick<ReviewOnlyRow, "provider" | "model">) =>
	`${row.provider}:${row.model}`;

/** The provider and model a picker value names, or null for a released choice's bare ID. */
export function parsePickerToken(token: string) {
	const at = token.indexOf(":");
	const provider = token.slice(0, at);
	if (at < 0 || !Object.hasOwn(providerNames, provider)) return null;
	return { provider: provider as PickerProvider, model: token.slice(at + 1) };
}

/** The picker's groups of derived rows: by media, with an operation that can Queue or none. */
export function pickerGroups(rows: readonly ReviewOnlyRow[]) {
	const group = (media: ReviewOnlyRow["media"], queues: boolean) =>
		rows.filter((row) => row.media === media && !!row.queue?.length === queues);
	return {
		queueImageRows: group("image", true),
		reviewOnlyImageRows: group("image", false),
		queueVideoRows: group("video", true),
		reviewOnlyVideoRows: group("video", false),
	};
}

const groups = pickerGroups(pickerRows);
const toapisVideoChoices: ReviewOnlyRow[] = [];
for (const { key } of toapisVideoRows) {
	const existing = toapisVideoChoices.find((row) => row.model === key.model);
	if (existing) {
		existing.operations.push(key.operation);
	} else {
		const operations: string[] = [key.operation];
		toapisVideoChoices.push({
			provider: "toapis",
			model: key.model,
			media: "video",
			operations,
			queue: operations,
			reason: "",
		});
	}
}
/** Derived image rows with any operation that can Queue: text-to-image, edit or both. */
export const queueImageRows = groups.queueImageRows;
export const reviewOnlyImageRows = groups.reviewOnlyImageRows;
/** Derived video rows with an operation that can Queue (text-to-video or a frame mode), with the video composer. */
export const queueVideoRows = groups.queueVideoRows;
/** Queue choices include handwritten ToAPIs video descriptors beside generated Poyo.ai rows. */
export const queuedVideoChoices: readonly ReviewOnlyRow[] = [
	...queueVideoRows,
	...toapisVideoChoices,
];
/**
 * ToAPIs text-to-video keys held after a paid check settled their container (G11a), each with its
 * first missing fact: the `MiniMax-Hailuo-02` and `MiniMax-Hailuo-2.3` pages state no ratio or
 * output size, and `wan2.6`'s check returned 1,920 × 1,080 for a 720p request its page's table
 * gives as 1280 × 720 (rule 7).
 */
const toapisHeldVideoRows: readonly ReviewOnlyRow[] = [
	{
		provider: "toapis",
		model: "MiniMax-Hailuo-02",
		media: "video",
		operations: ["text-to-video"],
		reason: "ToAPIs does not document this model's video frame size",
	},
	{
		provider: "toapis",
		model: "MiniMax-Hailuo-2.3",
		media: "video",
		operations: ["text-to-video"],
		reason: "ToAPIs does not document this model's video frame size",
	},
	{
		provider: "toapis",
		model: "wan2.6",
		media: "video",
		operations: ["text-to-video"],
		reason: "ToAPIs returned a larger video than this model's documented frame size",
	},
];
/** Derived video rows that only Review: Poyo.ai's, then ToAPIs' held text keys. */
export const reviewOnlyVideoRows: readonly ReviewOnlyRow[] = [
	...groups.reviewOnlyVideoRows,
	...toapisHeldVideoRows,
];
/** Review-only rows grouped by provider, in picker order, leaving out a provider with none. */
export const reviewOnlyGroups = (rows: readonly ReviewOnlyRow[]) =>
	(Object.keys(providerNames) as PickerProvider[])
		.map((provider) => ({ provider, rows: rows.filter((row) => row.provider === provider) }))
		.filter((group) => group.rows.length > 0);
/** A queueable derived video row as the picker lists it: its model and its MP4 output. */
export const videoRowLabel = (model: string) => `${model} · MP4`;
