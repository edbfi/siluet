import { type ProviderId, providerIds, providerNames } from "../providers/connections";

/** A provider whose derived rows the picker lists. */
export type PickerProvider = ProviderId;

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
	if (at < 0) return null;
	const provider = providerIds.find((id) => id === token.slice(0, at));
	return provider ? { provider, model: token.slice(at + 1) } : null;
}

/** Review-only rows grouped by provider, in picker order, leaving out a provider with none. */
export const reviewOnlyGroups = (rows: readonly ReviewOnlyRow[]) =>
	providerIds
		.map((provider) => ({ provider, rows: rows.filter((row) => row.provider === provider) }))
		.filter((group) => group.rows.length > 0);
/** A queueable derived video row as the picker lists it: its model and its MP4 output. */
export const videoRowLabel = (model: string) => `${model} · MP4`;

/** Queue choices omit the reason a Review-only row must explain. */
export type PickerModel = Pick<ReviewOnlyRow, "provider" | "model"> & { reason?: never };
type ModelOption = { id: string; label: string; reason?: string | null };
export type ModelGroup = {
	label: string;
	routes: readonly (ModelOption | PickerModel | ReviewOnlyRow)[];
};

/** Only Poyo.ai keeps its bare video IDs in the derived picker. */
export const videoPickerValue = (row: Pick<ReviewOnlyRow, "provider" | "model">) =>
	row.provider === "poyo" ? row.model : pickerToken(row);

// The same compact rows also drive model switching. Review-only models are selectable.
export function modelOption(row: ModelGroup["routes"][number], video: boolean): ModelOption {
	if ("id" in row) return row;
	return {
		id: video ? videoPickerValue(row) : pickerToken(row),
		label:
			"reason" in row
				? `${row.model} (Review only: ${row.reason})`
				: video
					? videoRowLabel(row.model)
					: row.model,
	};
}
