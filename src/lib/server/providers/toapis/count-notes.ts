import type { QueueRow } from "../../../shared/media-catalog/queue-row";
import { videoStatusGuide } from "./video-status-guide";

/**
 * A reviewed one-output count note (G11a decision 1): a text-to-video page with no count field,
 * no stated count for any of its IDs and no multi-output prose counts as one output, read with the
 * status guide's `result.data[0].url` (501) and "Video data array" (395–397). The note binds both
 * Markdown digests. A re-pin that records a new digest leaves it stale until a review rebinds it.
 */
export type CountNote = {
	readonly model: string;
	readonly reviewed: string;
	/** The ID's API page digest the review read. */
	readonly page: string;
	/** The status guide digest the review read. */
	readonly statusGuide: string;
};

export const countNotes: readonly CountNote[] = [
	{
		model: "seedance-2-5-flash",
		reviewed: "2026-12-08",
		page: "e881f4f04c776f969409a667ff0df8c3d0c428e061a7a1b54b6513f93b07a88b",
		statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
	},
	{
		model: "seedance-2-ext",
		reviewed: "2026-12-08",
		page: "acdf08afbdca03af750cc44d684573be80dcc7b3404a3ef82458d665cc639eb6",
		statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
	},
	{
		model: "seedance-2.5-ext",
		reviewed: "2026-12-08",
		page: "308e43454876fb9bdba7b3c605779d5b501c8c5d07c90d394f121060a2538396",
		statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
	},
	// One page for both Wan 3.0 IDs (11, 49), read again for the Wan 3.0 amendment.
	...["wan3.0-video", "wan3.0-video-prime"].map((model) => ({
		model,
		reviewed: "2026-12-08",
		page: "2d06c45f733cb58876f8f9f93e11121fa4a53a41b5541e65a22ec416d6f015a0",
		statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
	})),
];

export const countNoteBlocker =
	"Queue waits for a review: ToAPIs does not state how many clips this model returns, and Siluet has no one-output note for this model's current pages.";

/**
 * Why a row that needs a count note cannot queue, or null. The note must exist and bind the row's
 * page digest and the status guide digest Siluet watches now; otherwise the row is Review-only.
 */
export function countNoteProblem(
	row: Pick<QueueRow, "page" | "countNote">,
	statusGuide: string = videoStatusGuide.sha256,
) {
	const note = row.countNote;
	if (note === undefined) return null;
	return note && note.page === row.page?.sha256 && note.statusGuide === statusGuide
		? null
		: countNoteBlocker;
}
