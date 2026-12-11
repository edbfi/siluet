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

/** Review-only rows grouped by provider, in picker order, leaving out a provider with none. */
export const reviewOnlyGroups = (rows: readonly ReviewOnlyRow[]) =>
	(Object.keys(providerNames) as PickerProvider[])
		.map((provider) => ({ provider, rows: rows.filter((row) => row.provider === provider) }))
		.filter((group) => group.rows.length > 0);
/** A queueable derived video row as the picker lists it: its model and its MP4 output. */
export const videoRowLabel = (model: string) => `${model} · MP4`;
