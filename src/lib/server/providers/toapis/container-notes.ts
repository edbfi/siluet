import { createHash } from "node:crypto";
import { canonicalJson } from "../../../shared/media-catalog/canonical";
import type { QueueRow, Rule7Adoption } from "../../../shared/media-catalog/queue-row";
import geminiOmni11 from "./gemini-omni-1.1-flash-preview-official.check.json";
import geminiOmni from "./gemini-omni-flash-preview-official.check.json";
import grok from "./grok-video-1.5.check.json";
import happyhorse from "./happyhorse-1.1.check.json";
import kling30Turbo from "./kling-3.0-turbo.check.json";
import kling40 from "./kling-4.0.check.json";
import kling40Flash from "./kling-4.0-flash.check.json";
import klingV26 from "./kling-v2-6.check.json";
import klingV3 from "./kling-v3.check.json";
import klingV3Omni from "./kling-v3-omni.check.json";
import h3 from "./MiniMax-H3.check.json";
import h3Highspeed from "./MiniMax-H3-Highspeed.check.json";
import h3Lite from "./MiniMax-H3-Lite.check.json";
import h3Max from "./MiniMax-H3-Max.check.json";
import hailuo23 from "./MiniMax-Hailuo-2.3.check.json";
// Hailuo 02's owner-approved retry; its refused first attempt stays in MiniMax-Hailuo-02.check.json.
import hailuo02 from "./MiniMax-Hailuo-02.retry.check.json";
import { videoStatusGuide } from "./video-status-guide";
import viduQ3Pro from "./viduq3-pro.check.json";
import viduQ3Turbo from "./viduq3-turbo.check.json";
import wan26 from "./wan2.6.check.json";
import standard from "./wan3.0-video.check.json";
import prime from "./wan3.0-video-prime.check.json";

type Envelope = { readonly status: number; readonly body: Readonly<Record<string, unknown>> };
/**
 * One paid container check (G11a Wan 3.0 amendment, *Record*): the redacted request, acknowledgement
 * and status reads, the downloaded file's facts and the page and status-guide digests it ran under.
 * The raw record and the clip stay outside Git.
 */
export type ContainerRecord = {
	readonly model: string;
	readonly page: { readonly sha256: string };
	readonly statusGuide: { readonly sha256: string };
	readonly request?: { readonly body: Readonly<Record<string, unknown>> };
	readonly acknowledgement?: Envelope;
	readonly reads?: readonly Envelope[];
	readonly download?: { readonly status: number; readonly bytes: number; readonly sha256: string };
	readonly notes?: readonly { readonly note: string }[];
	readonly file: {
		readonly sha256: string;
		readonly bytes?: number;
		readonly frame: { readonly width: number; readonly height: number };
		readonly duration?: number;
	};
	readonly outcome: string;
};

/**
 * The committed check records that settle MP4, each for its own ID alone. Most recorded
 * `outcome: "mp4"`. Batch 2's six checks settled MP4 too: Vidu Q3 Pro and Turbo and Kling v3 Omni
 * on hedged pages (rule 5), and Kling v2.6, 3.0 Turbo and v3, which settled their acknowledgement
 * too (rule 6). The `wan2.6`, `kling-4.0` and `kling-4.0-flash` records keep the `outcome: "other"`
 * they recorded under the earlier submit rule; rule 7 adopts each through its note, which binds it
 * only while it passes rule 3 and rule 7. `MiniMax-Hailuo-02` settled MP4 on its owner-approved
 * retry of 2026-12-10; its refused first attempt binds only the held tier in video/hailuo.ts.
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
	wan26,
	kling40,
	kling40Flash,
	hailuo02,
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
	 * after the API host change and Wan 3.0's reviewed guide link. Otherwise the record ran under
	 * `page` and `statusGuide`.
	 */
	readonly recordRanUnder?: { readonly page: string; readonly statusGuide: string };
	/**
	 * Rule 7's adoption of a record whose acknowledgement said `video` on a page that states
	 * `generation.task` without a hedge. The record keeps its outcome; the note binds it only while
	 * it passes rule 3 and rule 7.
	 */
	readonly rule7?: Rule7Adoption;
};

const wanPage = "98ab2eeaa29b75026411d646bf25ac8f4b3c8f082ff189fa2cd179bba541ea70";
const guide = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
// Both checks ran under the 2026-12-08 pins. On 2026-12-09 ToAPIs changed only its API host on
// both pages, from toapis.com to api.toapis.com (and toapis.cn to api.toapis.cn); the review that
// day rebound both notes to the new digests. The 2026-12-18 review removed only the four-line
// DashScope tip to reproduce the December 9 page. Rule 3 retains these observations only for
// the six unified Wan 3.0 text and frame keys. The status guide is unchanged.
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
const adopted = (
	model: string,
	record: string,
	page: string,
	statement: Rule7Adoption["page"],
	d6: { clip: string; frame: { width: number; height: number }; duration: number },
): ContainerNote => ({
	...checked(model, record, page),
	rule7: { page: statement, d6: { ran: "2026-12-10", passed: true, ...d6 } },
});
const h3Page = "82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3";
const viduPage = "4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb";
export const containerNotes: readonly ContainerNote[] = [
	{
		model: "wan3.0-video",
		reviewed: "2026-12-18",
		record: "200132052915298a4d0ee22f6788d7e9a93e8f00a5c9bae874be7cf2a65bff84",
		page: wanPage,
		statusGuide: guide,
		recordRanUnder: ranUnder,
	},
	{
		model: "wan3.0-video-prime",
		reviewed: "2026-12-18",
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
	// Neither Hailuo check establishes a ratio or output dimensions for other clips.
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
	// Rule 7: each page states `generation.task` without a hedge at the digest its record ran under,
	// which still hashed on 2026-12-10, and each acknowledgement said `video`. D6 ran once, on
	// 2026-12-10, on each clip kept outside Git under ~/.local/share/siluet-evidence/; each `clip` is
	// the SHA-256 that run observed, which the record's file must match.
	// Wan 2.6's frame contradicts line 191 for its 720p × 16:9 text request. The bound record
	// omitted disable_nsfw, so the measured frame cannot admit that tier-and-ratio wire in production.
	// The explicit-size text row gets frame evidence separately from lines 74–90 of the same pin.
	adopted(
		"wan2.6",
		"7a742cab07e1b741067162a8429be417908ad26bcba68d4eee2d0d0e0f74d78c",
		"a8a3e900f582e23b42b687a8b9fc5a61a35d16dc71e39c80cc6f4080819f90c9",
		{ line: 205, quote: "Object type, always `generation.task`" },
		{
			clip: "49bb5d67444463d4dcd9e4871c3a68d0861e5d9bb731d6e9fc58147e4b721772",
			frame: { width: 1920, height: 1080 },
			duration: 2.035,
		},
	),
	// Kling 4.0 and Flash state the submit object only in their response examples.
	adopted(
		"kling-4.0",
		"2d4e652551c78a74793ace7be98a045dab42fe01d6f96d358319df822b167c04",
		"de80f88ac622854c553be1fd21f2c6866cb5301c96c24bd0821be4c3054db847",
		{ line: 197, quote: '"object": "generation.task",' },
		{
			clip: "57aa1e7cff3d82f4fd38f2f9519cf0c4af1358a77f642f7bc3219312a9fec472",
			frame: { width: 1280, height: 720 },
			duration: 3.042,
		},
	),
	adopted(
		"kling-4.0-flash",
		"06cfdb60d7954e224b07278986f92b0fc7dee25ea7106f23ddccd2c2cf286894",
		"a8b6dc61d065cf588864d85ee9ca1504912faa28a20de69ccaf754a89b962e43",
		{ line: 170, quote: '"object": "generation.task",' },
		{
			clip: "47dd8787d16cd486475398cafda58d30c527e83c989fd3933935a1c406a41592",
			frame: { width: 1280, height: 720 },
			duration: 3.042,
		},
	),
	// The owner-approved retry of 2026-12-10 ran under the page and guide the refused first attempt
	// did, which still hashed that day.
	checked(
		"MiniMax-Hailuo-02",
		"4c9cd4ddf60f4dd208a488421013257a0a7c525cbd9855c692cf6659667ca2a0",
		"d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
	),
];

export const containerNoteBlocker =
	"Queue waits for a review: ToAPIs' page does not state this model's container, and Siluet has no current check record that settles MP4 for it.";

// Kept local: the catalog deriver reads these notes and must not reach the adapters' modules.
const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);
// The adapter's task ID shape (`isTaskId`).
const isTaskId = (value: unknown) =>
	typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value);
// A word that hedges the submit object, as rule 5's pages do.
const hedge = /\b(usually|typically|generally|normally|often|may|might)\b/i;

const states = ["queued", "in_progress", "completed", "failed"];
const succeeded = (status: number) => status >= 200 && status < 300;

/**
 * Whether a record that a rule 7 note adopts passes rule 3 and rule 7 together, on the same terms
 * the adapter applies to a live job (`video.ts`). This replaces only the `outcome: "mp4"`
 * assertion: a successful `video` acknowledgement on an unhedged page carrying a task ID and the
 * exact model, with `task_id` equal to `id` where present, the business ID sent where it carries
 * one, no `error` and `success` not false; every successful status read `generation.task` in a
 * documented state with the same ID (and `task_id`, where present), model and business ID, with
 * `success` not false and no `error` unless it failed; a completed read with `result.type: "video"`
 * and one item whose `format` is `mp4`, compared case-insensitively and not trimmed; a download
 * whose SHA-256 is the file's; and D6's result, recorded at adoption against the SHA-256 of the
 * clip it read.
 */
function passesRule7(record: ContainerRecord, adoption: Rule7Adoption) {
	const { request, acknowledgement: ack, download, file, model } = record;
	if (!adoption.page.quote.includes("generation.task") || hedge.test(adoption.page.quote))
		return false;
	if (!request || request.body.model !== model || !ack || !succeeded(ack.status)) return false;
	const business = request.body.client_business_id;
	// The adapter's task envelope: the object, the exact model, a task ID, `success` not false and
	// the business ID sent wherever it appears.
	const envelope = (body: Readonly<Record<string, unknown>>, object: string) =>
		body.object === object &&
		body.model === model &&
		isTaskId(body.id) &&
		(!("success" in body) || body.success === true) &&
		(!("client_business_id" in body) || body.client_business_id === business);
	const { id } = ack.body;
	if (
		!envelope(ack.body, "video") ||
		ack.body.error != null ||
		("task_id" in ack.body && ack.body.task_id !== id)
	)
		return false;
	// A 429, a 5xx or another response that did not succeed carries no task envelope, so it is never
	// a contradiction. Every successful read does, whatever its status code.
	const reads = (record.reads ?? []).filter((read) => succeeded(read.status));
	if (
		!reads.length ||
		!reads.every(
			({ body }) =>
				envelope(body, "generation.task") &&
				states.includes(body.status as string) &&
				body.id === id &&
				(!("task_id" in body) || body.task_id === id) &&
				(body.status === "failed" || body.error == null),
		)
	)
		return false;
	const last = reads[reads.length - 1].body;
	const result = last.result;
	const item = isRecord(result) && Array.isArray(result.data) ? result.data : [];
	if (
		last.status !== "completed" ||
		!isRecord(result) ||
		result.type !== "video" ||
		item.length !== 1 ||
		!isRecord(item[0]) ||
		typeof item[0].format !== "string" ||
		item[0].format.toLowerCase() !== "mp4"
	)
		return false;
	if (
		download?.status !== 200 ||
		download.sha256 !== file.sha256 ||
		(file.bytes !== undefined && download.bytes !== file.bytes)
	)
		return false;
	// Only the digest D6 observed attests: a record's own "D6 passed" note names no clip.
	const { d6 } = adoption;
	return (
		isRecord(d6) &&
		d6.passed === true &&
		d6.clip === file.sha256 &&
		d6.frame.width === file.frame.width &&
		d6.frame.height === file.frame.height &&
		d6.duration === file.duration
	);
}

/**
 * Why a row whose container rests on a paid check cannot queue, or null. Its note must bind the
 * row's page digest, the status guide digest Siluet watches now and the digest of a committed
 * record for the same ID, which ran under the digests the note names. That record settled MP4
 * (rule 3), or its note adopts it under rule 7 and it passes rule 3 and rule 7. An adopted note
 * names the digests the record ran under itself, so any re-pin drops it. Otherwise the row is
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
	// Rule 7: a re-pin of the page or status guide drops the adoption, so an adopted note binds the
	// current digests directly and never carries a host-only rebind.
	if (note?.rule7 && note.recordRanUnder) return containerNoteBlocker;
	const ranUnder = note?.recordRanUnder ?? note;
	return note &&
		ranUnder &&
		record &&
		(note.rule7 ? passesRule7(record, note.rule7) : record.outcome === "mp4") &&
		note.record === containerRecordDigest(record) &&
		note.page === row.page?.sha256 &&
		record.page.sha256 === ranUnder.page &&
		note.statusGuide === statusGuide &&
		record.statusGuide.sha256 === ranUnder.statusGuide
		? null
		: containerNoteBlocker;
}
