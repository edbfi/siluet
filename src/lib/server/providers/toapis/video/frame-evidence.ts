import { createHash } from "node:crypto";
import sources from "../../../../../../scripts/media-catalog/sources/toapis-pages.json";
import { canonicalJson } from "../../../../shared/media-catalog/canonical";
import type { VideoQueueRow } from "../../../../shared/media-catalog/queue-row";
import { containerNoteProblem, containerNotes, containerRecords } from "../container-notes";
import { countNoteProblem } from "../count-notes";
import { errorGuide } from "../error-guide";
import inventory from "../video-rows-inventory.json";
import { videoStatusGuide } from "../video-status-guide";

export const frameCatalog = "d8d9ce3063377198778c00a60863c0fea6dbfc43d367d4f94ade7b33f7193111";
export const frameStatus = "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63";
export const frameErrors = "73bdf2e2257cdfcbf1bad06ed16c5b53f17e95a9fe70c7c10bcec239b5c80e1a";
export const reference = "https://docs.toapis.com/docs/en/api-reference";
export const contractDigest = (descriptor: unknown) =>
	createHash("sha256").update(canonicalJson(descriptor)).digest("hex");

// Both G11b families carry MP4 evidence only from the same model, route
// and guides. The reviewed contract pin also covers all operation-specific notes.
export function frameEvidenceChanged(
	row: VideoQueueRow,
	{ page, source, record }: { page: string; source: string; record: string },
	expected: string | undefined,
	statusGuide?: string,
) {
	const { contract, ...descriptor } = row;
	const { model } = row.key;
	const guides = inventory.text.filter((entry) => entry.model === model);
	const notes = containerNotes.filter((entry) => entry.model === model);
	const records = containerRecords.filter((entry) => entry.model === model);
	return (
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
		contract !== expected ||
		contractDigest(descriptor) !== contract
	);
}
