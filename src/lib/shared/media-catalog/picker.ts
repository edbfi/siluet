import projection from "./poyo-picker.json";
import { expandRows, type Tabulated } from "./projection-tables";

/** A derived Poyo.ai row the picker lists as Review-only, with the one reason it cannot queue. */
export type ReviewOnlyRow = {
	model: string;
	media: "image" | "video";
	operations: string[];
	/** The operations that can Queue, when any can. */
	queue?: string[];
	/** Why the row, or its operations outside `queue`, are Review-only. */
	reason: string;
};

/** Every derived Poyo.ai row the picker lists, expanded once from the compact projection. */
export const pickerRows = expandRows<ReviewOnlyRow>(projection as unknown as Tabulated);

/** The contract family a derived row belongs to, as the picker groups it. */
export const reviewOnlyFamily = (media: ReviewOnlyRow["media"]) => `Poyo.ai ${media}`;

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
