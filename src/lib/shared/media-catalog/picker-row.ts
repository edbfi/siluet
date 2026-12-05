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
