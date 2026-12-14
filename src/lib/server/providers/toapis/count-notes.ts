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
	// Hailuo generation tables specify one duration and resolution but no output count.
	{
		model: "MiniMax-Hailuo-02",
		reviewed: "2026-12-14",
		page: "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	{
		model: "MiniMax-Hailuo-2.3",
		reviewed: "2026-12-14",
		page: "75dc932f62542b63b5b37b99586f0925d3ef48e23040168940a7321ca12a6f8b",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	{
		model: "seedance-2-5-flash",
		reviewed: "2026-12-11",
		page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	{
		model: "seedance-2-ext",
		reviewed: "2026-12-09",
		page: "eb54633fa5b94f7897084716bcbb15f4a9dca06615fdd680c1672b8d3c7ffeab",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	{
		model: "seedance-2.5-ext",
		reviewed: "2026-12-09",
		page: "d2e508dff1dd0961c22fbaf3df124ced76c153bcef965d5816aad1028238a5e6",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	// Wan 2.6's multi-shot option describes cinematic cuts (173–177); no output count is stated.
	{
		model: "wan2.6",
		reviewed: "2026-12-10",
		page: "a8a3e900f582e23b42b687a8b9fc5a61a35d16dc71e39c80cc6f4080819f90c9",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	// One page for both Wan 3.0 IDs (11, 49), read again for the Wan 3.0 amendment. Every note was
	// rebound on 2026-12-09, after a review proved that its page and the status guide changed only
	// ToAPIs' API host.
	...["wan3.0-video", "wan3.0-video-prime"].map((model) => ({
		model,
		reviewed: "2026-12-09",
		page: "1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	})),
	// Read on 2026-12-10 for the rule 3 admissions: none documents a count field or states a count.
	{
		model: "grok-video-1.5",
		reviewed: "2026-12-10",
		page: "d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	{
		model: "happyhorse-1.1",
		reviewed: "2026-12-10",
		page: "6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	},
	// One page for the four H3 IDs; it reads the result from `result.data[0].url` (328).
	...["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max"].map((model) => ({
		model,
		reviewed: "2026-12-10",
		page: "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	})),
	// Batch 2, read on 2026-12-10: one page for both Vidu Q3 IDs. It says only that a task ID
	// returns (11) and documents no count field.
	...["viduq3-pro", "viduq3-turbo"].map((model) => ({
		model,
		reviewed: "2026-12-10",
		page: "4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	})),
	// The four Kling pages, read on 2026-12-10: each says only that a task ID returns (11) and
	// documents no count field.
	...(
		[
			["kling-v3", "ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7"],
			["kling-v2-6", "891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5"],
			["kling-3.0-turbo", "7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b"],
			["kling-v3-omni", "642f5631886542857171423c80f8512e9cb48a136401c7bf63c27d432fe90f6e"],
		] as const
	).map(([model, page]) => ({
		model,
		reviewed: "2026-12-10",
		page,
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
	})),
	// Kling 4.0 and Flash (rule 7), read on 2026-12-10: each says only that submission returns the
	// platform task ID (7) and documents no count field.
	...(
		[
			["kling-4.0", "de80f88ac622854c553be1fd21f2c6866cb5301c96c24bd0821be4c3054db847"],
			["kling-4.0-flash", "a8b6dc61d065cf588864d85ee9ca1504912faa28a20de69ccaf754a89b962e43"],
		] as const
	).map(([model, page]) => ({
		model,
		reviewed: "2026-12-10",
		page,
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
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
