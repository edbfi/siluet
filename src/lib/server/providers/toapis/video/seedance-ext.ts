import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { toapisManyVideoReferencesQualified } from "../../../../shared/media-catalog/derived-verified";
import type {
	QueueKey,
	VideoComposerRow,
	VideoQueueRow,
} from "../../../../shared/media-catalog/queue-row";
import {
	extMixedLimits,
	isExtMixed,
	isExtModel,
	isExtReference,
} from "../../../../shared/media-catalog/seedance-ext";
import { extReferenceRows } from "../../../../shared/media-catalog/toapis-video-rows";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import { seedancePricingGuide } from "../flash-edit";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";
import {
	contractDigest,
	frameCatalog,
	frameErrors,
	frameStatus,
	reference,
} from "./frame-evidence";
import { happyWanCandidateFor } from "./happywan";
import { seedanceContracts } from "./seedance";

function manyEvidence() {
	if (!toapisManyVideoReferencesQualified()) return;
	const evidence = happyWanCandidateFor({
		provider: "toapis",
		model: "happywan",
		route: "POST /v1/videos/generations",
		operation: "multimodal-reference-to-video",
	})?.contract;
	// A new Standard descriptor must qualify the extended range again.
	return evidence === "463818b91c4825467600eb0c91a652593e339e96231863e256c4891ba61bc356"
		? evidence
		: undefined;
}
export function qualifiedExtReferences<Row extends VideoComposerRow>(row: Row) {
	return isExtReference(row.key) && row.references && row.references.max > 10 && !manyEvidence()
		? { ...row, references: { ...row.references, max: 10 } }
		: row;
}

// G11c, reviewed 2026-12-19. Both guides document MP4 at 720p and 24 fps.
// Status reads the first item. Neither guide gives an output count.
function descriptor(
	composer: (typeof extReferenceRows)[number],
	limit: number,
	dependency?: string,
) {
	const { key, references } = composer;
	if (!isExtModel(key.model)) throw new Error("Unknown Seedance Ext model.");
	const text = seedanceContracts[key.model];
	const large = key.model === "seedance-2.5-ext";
	const note = { key, page: text.page.sha256, reviewed: "2026-12-19", statusGuide: frameStatus };
	const row = {
		...text,
		...composer,
		source: `${reference}/videos/${key.model.replace(".", "-")}/generation`,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		pricingGuide: seedancePricingGuide.sha256,
		...(dependency && { manyEvidence: dependency }),
		countNote: {
			...note,
			lines: large ? [26, 64, 99, 139, 205] : [26, 60, 79, 117, 159],
			statusLines: [395, 397, 501],
		},
		recoveryNote: { ...note, lines: large ? [88, 167, 205] : [68, 119, 159] },
		mediaNote: { ...note, lines: large ? [34, 44, 60, 64, 99, 100, 135] : [56, 60, 79, 113] },
		framingNote: { ...note, lines: large ? [50, 56] : [46, 52] },
		recorded: text.recorded?.filter(({ wire }) => wire !== "reference_images"),
		references: {
			...references,
			max: limit,
			documentedMax: references.max,
			localMax: 0,
			wire: "reference_images",
		},
		rateKey: `${key.model}:${key.operation}`,
		submitObjects: ["generation.task"],
	} as const;
	return { ...row, contract: contractDigest(row) } satisfies VideoQueueRow;
}

const pins: Record<number, string> = {
	9: "a0335609708eae234a404d997e19d371055ef2f3cbdb376fc425690472dcf0ac",
	10: "5575d562b79ea9cb92e9ac1042578326803d6af0d693c977baa1ebf625da93fe",
	30: "7e535eb89e8db9e619be05b7cf2bab6d3b12e1b3cc51dfaa9b046342114baa84",
};
export function extDescriptorFor(key: QueueKey) {
	if (!isExtReference(key)) return;
	const row = extReferenceRows.find((r) => r.key.model === key.model);
	if (!row) return;
	const dependency = row.references.max > 10 ? manyEvidence() : undefined;
	return descriptor(row, dependency ? 30 : Math.min(10, row.references.max), dependency);
}

// Images, clips and audio together, reviewed 2026-12-22 against the same guide. Each note names its
// own lines. More than ten links rest on the HappyWan review, so losing it holds the operation.
// Slice 2 registers this row with the composer. Until then production neither reviews nor queues it.
export function extMixedRow() {
	const dependency = manyEvidence();
	const composer = extReferenceRows.find(({ key }) => key.model === "seedance-2.5-ext");
	if (!dependency || !composer) return;
	const text = seedanceContracts["seedance-2.5-ext"];
	const key = { ...composer.key, operation: "multimodal-reference-to-video" } as const;
	const note = { key, page: text.page.sha256, reviewed: "2026-12-22", statusGuide: frameStatus };
	const row = {
		...text,
		...composer,
		key,
		source: `${reference}/videos/seedance-2-5-ext/generation`,
		catalog: frameCatalog,
		errorGuide: frameErrors,
		pricingGuide: seedancePricingGuide.sha256,
		manyEvidence: dependency,
		countNote: { ...note, lines: [10, 26, 157, 205], statusLines: [395, 397, 501] },
		recoveryNote: { ...note, lines: [88, 167, 205] },
		mediaNote: { ...note, lines: [34, 44, 64, 68, 75, 80, 101] },
		framingNote: { ...note, lines: [50, 56] },
		mediaLimits: extMixedLimits,
		recorded: text.recorded?.filter(
			({ wire }) => !["reference_images", "video_with_roles", "audio_with_roles"].includes(wire),
		),
		references: {
			...composer.references,
			min: 0,
			documentedMax: composer.references.max,
			localMax: 0,
			wire: "reference_images",
		},
		rateKey: `${key.model}:${key.operation}`,
		submitObjects: ["generation.task"],
	} as const;
	return { ...row, contract: contractDigest(row) } satisfies VideoQueueRow;
}
const mixedPin = "ac422f4e29fe2fd2c414b4169d0d147df64843cb48a469cb934db4b3d5f2799e";

export function extEvidenceProblem(row: VideoQueueRow, statusGuide?: string) {
	const { contract, ...definition } = row;
	const mixed = isExtMixed(row.key);
	const current = mixed ? extMixedRow() : extDescriptorFor(row.key);
	const guides = inventory.text.filter((entry) => entry.model === row.key.model);
	const page = guides[0];
	return !current ||
		guides.length !== 1 ||
		page.disposition !== "covered" ||
		page.source !== current.source ||
		page.sha256 !== current.page.sha256 ||
		page.accessed !== current.page.accessed ||
		sources.pages.catalog.sha256 !== frameCatalog ||
		errorGuide.url !== `${reference}/errors.md` ||
		errorGuide.sha256 !== frameErrors ||
		videoStatusGuide.url !== `${reference}/tasks/video-status.md` ||
		videoStatusGuide.sha256 !== frameStatus ||
		seedancePricingGuide.url !== `${reference}/videos/seedance/pricing.md` ||
		!row.countNote ||
		countNoteProblem(row, statusGuide) ||
		current.contract !== (mixed ? mixedPin : pins[current.references.max]) ||
		current.contract !== contract ||
		contractDigest(definition) !== contract
		? "Seedance Ext reference evidence changed. Review and Queue are on hold."
		: null;
}
