import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { QueueRow } from "../../../shared/media-catalog/queue-row";
import { videoStatusGuide } from "./video-status-guide";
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

/** The committed check records. Each settles the container for its own ID alone. */
export const containerRecords: readonly ContainerRecord[] = [standard, prime];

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
