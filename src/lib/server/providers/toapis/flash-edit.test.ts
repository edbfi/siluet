import { expect, test } from "bun:test";
import { countNoteBlocker } from "./count-notes";
import {
	flashEditAdmission,
	flashEditBlocker,
	flashEditReviewEvidence,
	measuredFlashEvidence,
	measuredFlashEvidenceProblem,
	seedancePricingGuide,
	videoUploadGuide,
} from "./flash-edit";
import inventory from "./video-rows-inventory.json";
import { videoStatusGuide } from "./video-status-guide";

test("measured Flash edits bind all four sources without changing public URL admission", () => {
	const evidence = measuredFlashEvidence();
	expect(evidence).toEqual({
		page: "d75d19fe902677157f00e018592504a3b0842204d18e3d2473d900a09d534f09",
		statusGuide: "36c9dc0fade4716f7bf4232530ff1fdecf76070c18b593c2650657e72da98f63",
		pricingGuide: "cda43173850fc52508115592aef3f716e2a74e49676d0cbc09ee18319691e5cf",
		uploadGuide: "979b4fdb7814d6fa15be35f57ba7338aafd433b6b48994304e5f8dd5beb400ff",
	});
	expect(measuredFlashEvidenceProblem(evidence)).toBeNull();
	expect(measuredFlashEvidenceProblem({ ...evidence, page: undefined })).toBe(countNoteBlocker);
	expect(flashEditAdmission).toEqual({ ...flashEditReviewEvidence, qualified: false });
	expect(flashEditBlocker(flashEditAdmission)).toBeString();
});

test("a re-pin of each watched source holds measured Flash edits until reviewed", () => {
	const generation = inventory.text.find(({ model }) => model === "seedance-2-5-flash");
	if (!generation) throw new Error("Missing Flash generation page");
	const reviewed = measuredFlashEvidence();
	const changed = "a".repeat(64);
	for (const [field, source] of [
		["page", generation],
		["statusGuide", videoStatusGuide],
		["pricingGuide", seedancePricingGuide],
		["uploadGuide", videoUploadGuide],
	] as const) {
		const previous = source.sha256;
		try {
			Object.assign(source, { sha256: changed });
			const current = measuredFlashEvidence();
			expect(current).toEqual({ ...reviewed, [field]: changed });
			const problem = measuredFlashEvidenceProblem(current);
			if (field === "page" || field === "statusGuide") expect(problem).toBe(countNoteBlocker);
			else expect(problem).toContain(field === "pricingGuide" ? "pricing" : "upload");
			if (field === "uploadGuide")
				expect(flashEditBlocker({ ...flashEditAdmission, qualified: true })).toBeNull();
		} finally {
			Object.assign(source, { sha256: previous });
		}
		expect(measuredFlashEvidence()).toEqual(reviewed);
	}
});
