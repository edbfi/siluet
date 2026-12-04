import projection from "./poyo-picker.json";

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

/** Every derived Poyo.ai row the picker lists, in projection order. */
export const pickerRows = projection.rows as ReviewOnlyRow[];

/** The contract family a derived row belongs to, as the picker groups it. */
export const reviewOnlyFamily = (media: ReviewOnlyRow["media"]) => `Poyo.ai ${media}`;

/** Derived image rows with any operation that can Queue: text-to-image, edit or both. */
export const queueImageRows = pickerRows.filter(
	(row) => row.media === "image" && row.queue?.length,
);
export const reviewOnlyImageRows = pickerRows.filter(
	(row) => row.media === "image" && !row.queue?.length,
);
/** Derived video rows with an operation that can Queue (text-to-video or a frame mode), with the video composer. */
export const queueVideoRows = pickerRows.filter(
	(row) => row.media === "video" && row.queue?.length,
);
export const reviewOnlyVideoRows = pickerRows.filter(
	(row) => row.media === "video" && !row.queue?.length,
);
/** A queueable derived video row as the picker lists it: its model and its MP4 output. */
export const videoRowLabel = (model: string) => `${model} · MP4`;
