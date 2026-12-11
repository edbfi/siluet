import type { ReviewOnlyRow } from "./picker-row";

/**
 * A derived row's picker value, `provider:model`: two providers may list the same exact ID. No
 * provider name contains a colon, so the token splits at the first one.
 */
export const pickerToken = (row: Pick<ReviewOnlyRow, "provider" | "model">) =>
	`${row.provider}:${row.model}`;
