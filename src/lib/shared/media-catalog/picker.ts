import { providerIds } from "../providers/connections";
import {
	type ModelGroup,
	type PickerModel,
	type PickerProvider,
	type ReviewOnlyRow,
	reviewOnlyFamily,
	reviewOnlyGroups,
} from "./picker-row";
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
export const reviewOnlyVideoRows = groups.reviewOnlyVideoRows;
export {
	parsePickerToken,
	pickerToken,
	reviewOnlyFamily,
	reviewOnlyGroups,
	videoRowLabel,
} from "./picker-row";

/** Share the page's row objects with model switching. SvelteKit sends each object once.
 * Image groups by provider. Video lists all Queue groups before the Review-only groups. */
export function modelGroups(
	media: ReviewOnlyRow["media"],
	released: readonly ModelGroup[],
	queued: readonly PickerModel[],
	held: readonly ReviewOnlyRow[],
): ModelGroup[] {
	const queue = (provider: PickerProvider) => ({
		label: `${reviewOnlyFamily(media, provider)} · Queue`,
		routes: queued.filter((row) => row.provider === provider),
	});
	const review = (provider: PickerProvider, routes: readonly ReviewOnlyRow[]) => ({
		label: reviewOnlyFamily(media, provider),
		routes,
	});
	const groups = [...released];
	if (media === "video") {
		groups.push(...providerIds.map(queue));
		for (const { provider, rows } of reviewOnlyGroups(held)) groups.push(review(provider, rows));
	} else {
		for (const provider of providerIds) {
			const group = queue(provider);
			if (group.routes.length) groups.push(group);
			groups.push(
				review(
					provider,
					held.filter((row) => row.provider === provider),
				),
			);
		}
	}
	return groups;
}
