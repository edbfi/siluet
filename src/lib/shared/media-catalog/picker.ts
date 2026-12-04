import poyoProjection from "./poyo-picker.json";
import { expandRows, type Tabulated } from "./projection-tables";
import toapisProjection from "./toapis-picker.json";

/** A provider whose derived rows the picker lists. */
export type PickerProvider = "poyo" | "toapis";

/** A derived row the picker lists as Review-only, with the one reason it cannot queue. */
export type ReviewOnlyRow = {
	provider: PickerProvider;
	model: string;
	media: "image" | "video";
	operations: string[];
	/** The operations that can Queue, when any can. */
	queue?: string[];
	/** Why the row, or its operations outside `queue`, are Review-only. */
	reason: string;
};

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
/** Derived image rows with any operation that can Queue: text-to-image, edit or both. */
export const queueImageRows = groups.queueImageRows;
export const reviewOnlyImageRows = groups.reviewOnlyImageRows;
/** Derived video rows with an operation that can Queue (text-to-video or a frame mode), with the video composer. */
export const queueVideoRows = groups.queueVideoRows;
export const reviewOnlyVideoRows = groups.reviewOnlyVideoRows;
/** A queueable derived video row as the picker lists it: its model and its MP4 output. */
export const videoRowLabel = (model: string) => `${model} · MP4`;
