import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import {
	type QueueKey,
	sameQueueKey,
	type VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import { klingFrameComposers } from "../../../../shared/media-catalog/toapis/video/legacy-kling-frames";
import type { DerivedVideoDraft } from "../../../../shared/video-studio/derived-video";
import { statedShape } from "../../../../shared/video-studio/frame-shape";
import { containerNoteProblem, containerNotes, containerRecords } from "../container-notes";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import { klingContracts } from "./kling";

const reviewed = "2026-12-14";
const frameCatalog = "f8da21172cbde7c3a1edbaccaa8068a2553c25f8722ec09bed25dd24ca06e486";
const frameStatus = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
const frameErrors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";
const reference = "https://docs.toapis.com/docs/en/api-reference";
const contractDigest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

// G11b. Each generation page links the status guide and leaves count and container
// unstated. Bind rules 4 and 6 to that ID's own text record, including the criteria
// recorded before submission. The count and framing inferences are per operation.
const klingFramePins = {
	"kling-v2-6": {
		source: `${reference}/videos/kling-2-6/generation`,
		page: "891de742631e9a53fe5945baa08685d60e614da1da486e3e3268fedcd62ee6d5",
		record: "d9c26f36024dabf7e481b104a7053e56ecfdac04bf206b086331f154b069f7d3",
		criteria: "f505a5b27e0aef538b06aebace033a065a89c604ea096f0d052b357c5270dbf0",
		lines: [71, 93, 100, 152],
	},
	"kling-v3": {
		source: `${reference}/videos/kling-v3/generation`,
		page: "ab1fdbf93bf13b8e3e5f048e19b4abaad488c54cacf096173a8791be972e43c7",
		record: "e1032bc21c79a7933cf5d145f679ce574b280eb6acdc46ec8ddfc7eb0cee2e1b",
		criteria: "72dd806dc5df100a29662813ba4a57ba7a0ff92b1c8faf17f0cec84cb42a4f40",
		lines: [72, 94, 101, 102, 204],
	},
	"kling-3.0-turbo": {
		source: `${reference}/videos/kling-3.0-turbo/generation`,
		page: "7087860c5459df4e82605d1fa696faefce8ca04eadfbe34354b5778112599b4b",
		record: "771054b407dac53ed59dcff2c9d48cb5401355afd164da8708769b2b38de3a56",
		criteria: "eba00541c9ee8632dca27da1c0c72d9a240cf87a400260671329b71fd16630e5",
		lines: [50, 54, 78],
	},
} as const;

export const klingFrameCandidates = klingFrameComposers.map((composer) => {
	const { key } = composer;
	const { model } = key;
	const turbo = model === "kling-3.0-turbo";
	const base = klingContracts[model];
	const { page, source, criteria, lines } = klingFramePins[model];
	const descriptor = {
		...base,
		...composer,
		fixed: { disable_nsfw: false, ...(model === "kling-v2-6" && { audio: false }) },
		catalog: frameCatalog,
		errors: frameErrors,
		source,
		criteria,
		page: { ...base.page, accessed: reviewed },
		countNote: { key, reviewed, page, statusGuide: frameStatus },
		followingNote: { key, reviewed, page, lines },
		frames: composer.frames.map(({ role }, index) => ({
			role,
			index,
			wire: "image_with_roles",
			quote: turbo
				? '`image_with_roles` with `role: "first_frame"`'
				: role === "start"
					? "`first_frame`: start frame"
					: "`last_frame`: end frame",
		})),
		recorded: base.recorded?.filter(({ wire }) => wire !== "image_with_roles"),
		rateKey: null,
	} as const;
	return Object.freeze({ ...descriptor, contract: contractDigest(descriptor) });
}) satisfies readonly VideoQueueRow[];

export function klingFrameDescriptorFor(key: QueueKey) {
	return klingFrameCandidates.find((item) => sameQueueKey(item.key, key));
}

// Reviewed independently of the generated projection. Recomputing a changed
// descriptor's digest cannot qualify a new combination of evidence or fields.
const frameContracts: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	"kling-v2-6": {
		"first-frame-to-video": "9600ea0eaae6f789a98043025aa5af10ecab844f07f9c867cc8e7a8868917b5c",
	},
	"kling-v3": {
		"first-frame-to-video": "978e2efa188211793d62b1e9a937d77391b28545ddc56d9aa256fc3ba255604e",
		"first-and-last-frame-to-video":
			"abc3db5072d38d1fa8ce3fbfc073eeee3ba48509dc65852cf6a0ad131db2ec2e",
	},
	"kling-3.0-turbo": {
		"first-frame-to-video": "8f9f10858b1f67c8f7d50cf12b209437fce7da830a4d2debe6e2ea79379e25ba",
	},
};

export function klingFrameEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...descriptor } = row;
	const candidate = klingFrameDescriptorFor(row.key);
	if (!candidate) return "No evidence for this frame operation.";
	const { model, operation } = candidate.key;
	const { page, source, record } = klingFramePins[model];
	const guides = inventory.text.filter((entry) => entry.model === model);
	const notes = containerNotes.filter((entry) => entry.model === model);
	const records = containerRecords.filter((entry) => entry.model === model);
	if (
		guides.length !== 1 ||
		guides[0].disposition !== "covered" ||
		guides[0].source !== source ||
		guides[0].sha256 !== page ||
		sources.pages.catalog.sha256 !== frameCatalog ||
		errorGuide.url !== `${reference}/errors.md` ||
		errorGuide.sha256 !== frameErrors ||
		videoStatusGuide.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== frameStatus ||
		countNoteProblem(row, statusGuide) ||
		notes.length !== 1 ||
		notes[0].record !== record ||
		notes[0].page !== page ||
		notes[0].statusGuide !== frameStatus ||
		records.length !== 1 ||
		containerNoteProblem(row, statusGuide, records) ||
		contract !== frameContracts[model]?.[operation] ||
		contractDigest(descriptor) !== contract ||
		(statedShape("720p")?.ratio ?? 0) < 2.5
	)
		return "Kling frame requests require current evidence for this operation.";
	return null;
}

// Check the final wire independently of the shared emitter. Only the adapter
// may add the reserved business ID.
export function klingFrameBodyProblem(
	row: VideoQueueRow,
	body: Readonly<Record<string, unknown>>,
	draft: DerivedVideoDraft,
) {
	const { model, operation } = row.key;
	const { duration, audio, watermark } = draft.options;
	const [first, last] = draft.frames ?? [];
	return !isDeepStrictEqual(JSON.parse(JSON.stringify(body)), {
		model,
		prompt: draft.prompt,
		duration,
		watermark,
		disable_nsfw: false,
		...(model === "kling-3.0-turbo"
			? { resolution: "720p" }
			: { mode: "std", audio: model === "kling-v2-6" ? false : audio }),
		image_with_roles: [
			{ url: first, role: "first_frame" },
			...(operation === "first-and-last-frame-to-video" ? [{ url: last, role: "last_frame" }] : []),
		],
	});
}
