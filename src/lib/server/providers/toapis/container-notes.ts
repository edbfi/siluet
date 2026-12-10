import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { QueueRow } from "../../../shared/media-catalog/queue-row";
import geminiOmni11 from "./gemini-omni-1.1-flash-preview-official.check.json";
import geminiOmni from "./gemini-omni-flash-preview-official.check.json";
import grok from "./grok-video-1.5.check.json";
import happyhorse from "./happyhorse-1.1.check.json";
import kling30Turbo from "./kling-3.0-turbo.check.json";
import klingV26 from "./kling-v2-6.check.json";
import klingV3 from "./kling-v3.check.json";
import klingV3Omni from "./kling-v3-omni.check.json";
import h3 from "./MiniMax-H3.check.json";
import h3Highspeed from "./MiniMax-H3-Highspeed.check.json";
import h3Lite from "./MiniMax-H3-Lite.check.json";
import h3Max from "./MiniMax-H3-Max.check.json";
import hailuo23 from "./MiniMax-Hailuo-2.3.check.json";
import { videoStatusGuide } from "./video-status-guide";
import viduQ3Pro from "./viduq3-pro.check.json";
import viduQ3Turbo from "./viduq3-turbo.check.json";
import standard from "./wan3.0-video.check.json";
import prime from "./wan3.0-video-prime.check.json";

/**
 * One paid container check (G11a Wan 3.0 amendment, *Record*): the redacted request, acknowledgement
 * and status reads, the downloaded file's facts and the page and status-guide digests it ran under.
 * The raw record and the clip stay outside Git.
 */
export type ContainerRecord = {
	readonly model: string;
	readonly page: { readonly sha256: string };
	readonly statusGuide: { readonly sha256: string };
	readonly file: {
		readonly sha256: string;
		readonly frame: { readonly width: number; readonly height: number };
	};
	readonly outcome: string;
};

/**
 * The committed check records that settled MP4. Each settles the container for its own ID alone.
 * The 2026-12-09 checks' other records (`wan2.6`, `kling-4.0`, `kling-4.0-flash`, the refused
 * `MiniMax-Hailuo-02`) await an owner or council decision and stay unbound. Batch 2's six checks
 * also settled MP4: Vidu Q3 Pro and Turbo and Kling v3 Omni on hedged pages (rule 5), and Kling
 * v2.6, 3.0 Turbo and v3, which settled their acknowledgement too (rule 6).
 */
export const containerRecords: readonly ContainerRecord[] = [
	standard,
	prime,
	grok,
	h3,
	h3Highspeed,
	h3Lite,
	h3Max,
	happyhorse,
	hailuo23,
	geminiOmni,
	geminiOmni11,
	viduQ3Pro,
	viduQ3Turbo,
	klingV3Omni,
	klingV26,
	kling30Turbo,
	klingV3,
];

/** A record's digest, over its canonical JSON. */
export const containerRecordDigest = (record: ContainerRecord) =>
	createHash("sha256").update(canonicalJson(record)).digest("hex");

/**
 * A reviewed container note (decision rule 3): the ID's page does not state its container, and a
 * recorded paid check settled MP4. It binds that record's digest, the ID's page digest and the status
 * guide digest. A re-pin that records a new digest leaves it stale until a review rebinds it.
 */
export type ContainerNote = {
	readonly model: string;
	readonly reviewed: string;
	readonly record: string;
	readonly page: string;
	readonly statusGuide: string;
	/**
	 * The page and status guide digests the record ran under, when a later review rebound the note
	 * to pages it proved differ from those only by ToAPIs' API host. Absent, the record ran under
	 * `page` and `statusGuide`.
	 */
	readonly recordRanUnder?: { readonly page: string; readonly statusGuide: string };
};

const wanPage = "1b65e95d8b79a23028fff546ce7c2b5de257899ae7000ada8efe297502f08c89";
const guide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
// Both checks ran under the 2026-12-08 pins. On 2026-12-09 ToAPIs changed only its API host on
// both pages, from toapis.com to api.toapis.com (and toapis.cn to api.toapis.cn); the review that
// day rebound both notes to the new digests.
const ranUnder = {
	page: "2d06c45f733cb58876f8f9f93e11121fa4a53a41b5541e65a22ec416d6f015a0",
	statusGuide: "db6d92181116c2626d5ac868a8d847715c66c1dcefcf82af6121f6cfac3077f7",
};
// The 2026-12-09 checks ran under the pins they bind: on 2026-12-10 each page and the status guide
// still hashed to the digest its record names, so no note carries earlier digests. Batch 2's pages
// were read again on 2026-12-10 with the same result.
const checked = (model: string, record: string, page: string): ContainerNote => ({
	model,
	reviewed: "2026-12-10",
	record,
	page,
	statusGuide: guide,
});
const h3Page = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";
const viduPage = "4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb";
export const containerNotes: readonly ContainerNote[] = [
	{
		model: "wan3.0-video",
		reviewed: "2026-12-09",
		record: "200132052915298a4d0ee22f6788d7e9a93e8f00a5c9bae874be7cf2a65bff84",
		page: wanPage,
		statusGuide: guide,
		recordRanUnder: ranUnder,
	},
	{
		model: "wan3.0-video-prime",
		reviewed: "2026-12-09",
		record: "d3b47f069b704c0f09aea48f6bc5f3d5e20208e16b3523466e526c80a46bc0a3",
		page: wanPage,
		statusGuide: guide,
		recordRanUnder: ranUnder,
	},
	checked(
		"grok-video-1.5",
		"00ca43c2d8e294fef611a70f1a4d9d292bd31dcaadbafde0b71ce0fac374b991",
		"d1d173d17c0b03925b2498f3cac7d50c0520965dddfeda8d16ce20873e573089",
	),
	// One page for the four H3 IDs; each ID's own check binds its note.
	checked("MiniMax-H3", "0e315fa249d2b98dde69f49279a7485ede18eecbc69e96fbade330a028ae2fb0", h3Page),
	checked(
		"MiniMax-H3-Highspeed",
		"c68e6418ed8847ba3db7a7e04e2be297583782da942ef3e3f4811ed6e6b29a96",
		h3Page,
	),
	checked(
		"MiniMax-H3-Lite",
		"e548ffb6a82cb3447cbfc55702d5f83bb6345b9030fce354c69bb85b5fa27c1e",
		h3Page,
	),
	checked(
		"MiniMax-H3-Max",
		"b1c4413553c94021cd1e0ede4122cfacc76aae9a649a9e37b1dcdd03cf9f5563",
		h3Page,
	),
	checked(
		"happyhorse-1.1",
		"a0ee85c6dd0441bd1d06a4f7996aa8ff24bf4fff2731d70ee61d792016320ba6",
		"6d7f96c2c8f3f757532594ec194f149438f6e24a2e3db157c99f5346bb14a093",
	),
	// Settles the container only: the page states no ratio or output size, so frames still hold it.
	checked(
		"MiniMax-Hailuo-2.3",
		"810474129eda42d452b540892eee2306cfa3f5235fa61ecbfe32c363c48a192e",
		"75dc932f62542b63b5b37b99586f0925d3ef48e23040168940a7321ca12a6f8b",
	),
	checked(
		"gemini-omni-flash-preview-official",
		"272073efaf3f6e012714c780ebacfeeccc3f451a0f89b27e1f3a28a84cf48da8",
		"46f7de343bf1e258bace3511a4fa2f20fd0a12f968362e71c17f3daccfcebe45",
	),
	checked(
		"gemini-omni-1.1-flash-preview-official",
		"70f40c6e163c69837880a57c8d658d36e62585f92ce78dcc241514fb9c369bfa",
		"b8c82667793c707b75d3fa378c8c9811e548e0c3e7a7142bbf242489c4e79198",
	),
	// Batch 2: one page for both Vidu Q3 IDs; each ID's own check binds its note.
	checked(
		"viduq3-pro",
		"dfbc3cfcc3d03c9dc49a86ab5021f9a96ae57ad90ff0ccdfac6f1a5f5a3acf0d",
		viduPage,
	),
	checked(
		"viduq3-turbo",
		"e0b0a454448eeb919a52ef0f06435e786390314db53238533d61c700551877e6",
		viduPage,
	),
	checked(
		"kling-v3-omni",
		"10ffd9e6a64306fccc36755734d37bc3324c2bff2128faf33dbf41fbc4c38684",
		"642f5631886542857171423c80f8512e9cb48a136401c7bf63c27d432fe90f6e",
	),
	// Rule 6: each of these also settled its acknowledgement against criteria kept in its record.
	checked(
		"kling-v2-6",
		"d9c26f36024dabf7e481b104a7053e56ecfdac04bf206b086331f154b069f7d3",
		"891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
	),
	checked(
		"kling-3.0-turbo",
		"771054b407dac53ed59dcff2c9d48cb5401355afd164da8708769b2b38de3a56",
		"7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
	),
	checked(
		"kling-v3",
		"e1032bc21c79a7933cf5d145f679ce574b280eb6acdc46ec8ddfc7eb0cee2e1b",
		"ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
	),
];

export const containerNoteBlocker =
	"Queue waits for a review: ToAPIs' page does not state this model's container, and Siluet has no current check record that settles MP4 for it.";

/**
 * Why a row whose container rests on a paid check cannot queue, or null. Its note must bind the
 * row's page digest, the status guide digest Siluet watches now and the digest of a committed MP4
 * record for the same ID, which ran under the digests the note names; otherwise the row is
 * Review-only.
 */
export function containerNoteProblem(
	row: Pick<QueueRow, "key" | "page" | "containerNote">,
	statusGuide: string = videoStatusGuide.sha256,
	records: readonly ContainerRecord[] = containerRecords,
) {
	const note = row.containerNote;
	if (note === undefined) return null;
	const record = records.find((candidate) => candidate.model === row.key.model);
	const ranUnder = note?.recordRanUnder ?? note;
	return note &&
		ranUnder &&
		record?.outcome === "mp4" &&
		note.record === containerRecordDigest(record) &&
		note.page === row.page?.sha256 &&
		record.page.sha256 === ranUnder.page &&
		note.statusGuide === statusGuide &&
		record.statusGuide.sha256 === ranUnder.statusGuide
		? null
		: containerNoteBlocker;
}
