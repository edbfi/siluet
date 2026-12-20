import { isDeepStrictEqual } from "node:util";
import {
	hailuo02Key,
	hailuo23Key,
	isHailuoFrame,
	isHailuoText,
} from "../../../../shared/media-catalog/hailuo";
import {
	type QueueKey,
	type RecordedVideoField,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { hailuoFrameRows } from "../../../../shared/media-catalog/toapis/video/hailuo";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { containerNoteProblem } from "../container-notes";
import { countNoteProblem } from "../count-notes";
import refused from "../MiniMax-Hailuo-02.check.json";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { admitted, media } from "./contract";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameEvidenceChanged,
	frameStatus,
	reference,
} from "./frame-evidence";

// https://docs.toapis.com/docs/en/api-reference/videos/minimax-hailuo/generation.md
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-hailuo-2.3/generation.md
// Both acknowledge video and poll generation.task (168/153). Neither offers request lookup.
// These exact text keys use the separate count and MP4 checks under G11a rules 1–3.
const pages = {
	[hailuo02Key.model]: "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
	[hailuo23Key.model]: "75dc932f62542b63b5b37b99586f0925d3ef48e23040168940a7321ca12a6f8b",
} as const;

// 2026-12-09: HTTP 400, code 2013, no ID. 11.6 credits remain provisional.
// This binds only the refused 512P × 6 s pair. The retry alone established MP4.
const refusal = {
	record: "e06dedb438adce211da2dc5309d07b85cffeb4a51de4442e3b652ac91229e430",
	page: "d83b376f3b1ff59dcaae35422ab6579e7068d52963f96893a4d59dd214ad7733",
	statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
};
const digest = contractDigest(refused);

// Bind the full descriptor, including optionality, Boolean defaults and exact metadata paths.
// Generation 02 lines 104–120 and 2.3 lines 91–107. Both show partial objects at 10 s.
const contracts = {
	[hailuo02Key.model]: "8fcdff99e5f0b19a1ca5c2cf1510bf69eccd23abc27d1dda99f52402673f65fb",
	[hailuo23Key.model]: "726ae2420cd3a9f153e273df6f360dbd78048393539c356217fb7e5429b1ece3",
};
const metadataWires = new Set([
	"metadata.prompt_optimizer",
	"metadata.fast_pretreatment",
	"metadata.aigc_watermark",
]);
const blocker = "Queue waits for a review of this Hailuo model’s generation and status evidence.";

export function hailuoEvidenceProblem(row: VideoQueueRow, guide: string = videoStatusGuide.sha256) {
	if (isHailuoFrame(row.key)) return frameProblem(row, guide);
	if (!isHailuoText(row.key))
		return row.fields.some(({ wire }) => metadataWires.has(wire)) ? blocker : null;
	const { contract, ...descriptor } = row;
	const note = row.refusedTier;
	const standard = row.key.model === hailuo02Key.model;
	const model = standard ? hailuo02Key.model : hailuo23Key.model;
	const guides = inventory.text.filter((entry) => entry.model === model);
	if (
		contract === contracts[model] &&
		contractDigest(descriptor) === contract &&
		row.page?.sha256 === pages[model] &&
		guides.length === 1 &&
		guides[0].disposition === "covered" &&
		guides[0].source === `${reference}/videos/minimax-hailuo${standard ? "" : "-2.3"}/generation` &&
		guides[0].sha256 === pages[model] &&
		guides[0].accessed === row.page.accessed &&
		!countNoteProblem(row, guide) &&
		!containerNoteProblem(row, guide) &&
		(!standard
			? !note
			: note &&
				note.record === digest &&
				note.record === refusal.record &&
				note.page === row.page?.sha256 &&
				note.page === refused.page.sha256 &&
				note.statusGuide === guide &&
				note.statusGuide === refused.statusGuide.sha256)
	)
		return null;
	return blocker;
}

function hailuoContract(model: keyof typeof pages) {
	const standard = model === hailuo02Key.model;
	const callbackLine = standard ? 124 : 111;
	const recorded: RecordedVideoField[] = [
		media("image_urls", "string[]", standard ? 72 : 73, "First frame image URL array.", 1),
		...["callback_url", "metadata.callback_url"].map((wire) => ({
			wire,
			type: "string" as const,
			reason: "callback" as const,
			line: callbackLine,
			quote: "ToAPIs final Task Webhook",
		})),
	];
	if (standard)
		recorded.push(
			media(
				"metadata.last_frame_image",
				"string",
				92,
				"Last frame image URL for **first-last-frame generation mode**.",
			),
		);
	return admitted(
		model,
		pages[model],
		{ seconds: 10, quote: "Options: `6` or `10`" },
		{
			accessed: "2026-12-14",
			fixed: { disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video"],
			recorded,
		},
	);
}

export const hailuoContracts = {
	[hailuo02Key.model]: { ...hailuoContract(hailuo02Key.model), refusedTier: refusal },
	[hailuo23Key.model]: hailuoContract(hailuo23Key.model),
};

// G11b rule 4 carries only the exact edition’s text MP4 sample. The generation
// tables and the status guide independently support the single-clip count note.
const records = {
	[hailuo02Key.model]: "4c9cd4ddf60f4dd208a488421013257a0a7c525cbd9855c692cf6659667ca2a0",
	[hailuo23Key.model]: "810474129eda42d452b540892eee2306cfa3f5235fa61ecbfe32c363c48a192e",
};
const pins: Readonly<Record<string, string>> = {
	"MiniMax-Hailuo-02/first-frame-to-video":
		"514d27c4cd92f1a4ab9a00a131f96d822535b5680edfb6aca73bb49ed2e89ceb",
	"MiniMax-Hailuo-02/first-and-last-frame-to-video":
		"c88d6d207bcd228545288be542983b9e137b95ddae29912b75afac2a30f8a234",
	"MiniMax-Hailuo-2.3/first-frame-to-video":
		"48c2e40f3bfb407285c4897f779754b1b95e1fd5a1ee316e343eee7eabc46b5e",
};
export const hailuoFrameCandidates = hailuoFrameRows.map((composer) => {
	const { key } = composer;
	const standard = key.model === hailuo02Key.model;
	const paired = key.operation === "first-and-last-frame-to-video";
	const base = hailuoContract(key.model);
	const page = pages[key.model];
	const reviewed = "2026-12-16";
	const evidence = { key, reviewed, page, statusGuide: frameStatus };
	const descriptor = {
		...base,
		...composer,
		catalog: frameCatalog,
		errors: frameErrors,
		source: `${reference}/videos/minimax-hailuo${standard ? "" : "-2.3"}/generation`,
		countNote: {
			...evidence,
			lines: standard ? [136, 138, 140] : [122, 125],
			statusLines: [395, 397, 501],
		},
		recoveryNote: { ...evidence, lines: standard ? [168, 199, 223, 255] : [153, 184, 205, 237] },
		framingNote: {
			key,
			reviewed,
			page,
			lines: standard ? (paired ? [72, 92, 96, 98, 138] : [72, 96, 138]) : [73, 76, 122, 125],
		},
		...(standard && !paired && { refusedTier: refusal }),
		frames: composer.frames.map(({ role }) =>
			role === "start"
				? { role, index: 0, wire: "image_urls", quote: "First frame image URL array." }
				: {
						role,
						wire: "metadata.last_frame_image",
						quote: "Last frame image URL for **first-last-frame generation mode**.",
					},
		),
		recorded: base.recorded?.filter(
			({ wire }) => wire !== "image_urls" && (!paired || wire !== "metadata.last_frame_image"),
		),
		rateKey: null,
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export const hailuoFrameDescriptorFor = (key: QueueKey) =>
	hailuoFrameCandidates.find((candidate) => sameQueueKey(candidate.key, key));

function frameProblem(row: VideoQueueRow, guide: string) {
	const candidate = hailuoFrameDescriptorFor(row.key);
	if (!candidate) return blocker;
	const { key, source } = candidate;
	if (
		inventory.text.find((entry) => entry.model === key.model)?.accessed !== candidate.page.accessed
	)
		return blocker;
	if (candidate.refusedTier && digest !== refusal.record) return blocker;
	return frameEvidenceChanged(
		row,
		{ source, page: pages[key.model], record: records[key.model] },
		pins[`${key.model}/${key.operation}`],
		guide,
	)
		? blocker
		: null;
}

export function hailuoFrameBodyProblem(body: unknown, draft: DerivedVideoDraft) {
	const { duration, resolution } = draft.options;
	const metadata: Record<string, unknown> = {};
	for (const wire of metadataWires) {
		if (Object.hasOwn(draft.options, wire))
			metadata[wire.slice("metadata.".length)] = draft.options[wire];
	}
	if (draft.operation === "first-and-last-frame-to-video")
		metadata.last_frame_image = draft.frames?.[1];
	return !isDeepStrictEqual(body, {
		model: draft.model,
		prompt: draft.prompt,
		duration,
		resolution,
		disable_nsfw: false,
		image_urls: [draft.frames?.[0]],
		...(Object.keys(metadata).length && { metadata }),
	});
}
