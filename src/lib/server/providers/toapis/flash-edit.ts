import { flashEditOperation } from "../../../shared/media-catalog/registry";
import { countNoteBlocker } from "./count-notes";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";

// G11d only. Read together: generation.md lines 48–106, 143–190, and video-status.md
// lines 337–419 and 501. No count parameter or multi-video promise; check the raw array.
export const flashEditCountNote = {
	page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
	statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
} as const;

const page = inventory.text.find(({ model }) => model === flashEditOperation.key.model)?.sha256;

export type FlashEditAdmission = {
	readonly qualified: boolean;
	readonly page: string | undefined;
	readonly statusGuide: string;
};

export const flashEditAdmission: FlashEditAdmission = {
	// The revised G11d terms await council. Only the offline fixture build enables Queue.
	qualified: false,
	page,
	statusGuide: videoStatusGuide.sha256,
};

export function flashEditEvidenceMatches({ page, statusGuide }: FlashEditAdmission) {
	return page === flashEditCountNote.page && statusGuide === flashEditCountNote.statusGuide;
}

export function flashEditBlocker(admission: FlashEditAdmission) {
	if (!flashEditEvidenceMatches(admission)) return countNoteBlocker;
	return admission.qualified
		? null
		: "Queue requires current reviewed Flash edit evidence and offline qualification.";
}
