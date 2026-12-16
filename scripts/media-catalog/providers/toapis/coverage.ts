import { qualifiedClasses } from "../../../../src/lib/shared/media-catalog/eligibility";
import { manyReferencesClass } from "../../../../src/lib/shared/media-catalog/review-evidence";
import type { Key } from "../../assignment";
import type { DerivedRow } from "../../derive";

/** Seedance 2.5's generation/edit and Mini's reference inputs. */
const toapisVideoClasses = [
	"prompt",
	// G11a Wan 3.0 negative prompt on Standard (toapis-wan30-d2.qualification.test.ts and toapis-wan30.spec.ts).
	"free text",
	"enum",
	"integer",
	// Gemini Omni Flash text and Kling v3 text, start and pair.
	"number",
	// Hailuo 02 text, with three independently optional Boolean children.
	"nested object",
	"boolean",
	"frames",
	"source video",
	// M1b and M2 cover Standard Seedance 2.5 edits with optional AAC-LC.
	"local source video (MP4)",
	"image references",
	// G11c HappyWan Standard exercises 11 images with WAV and 50 with MP3.
	manyReferencesClass,
	"reference video",
	// M3 covers local MP4 references on Seedance 2 Mini.
	"local reference video (MP4)",
	// G11c covers public image and audio references. W1 and S2 cover the Mini WAV slot.
	"reference audio",
	"local audio (WAV)",
	// G11b Mini Starting frame. The D2 and built-app mini-local-frame tests exercise both formats.
	"local frames",
];

export const toapisCoverage = {
	name: "ToAPIs",
	manyReferencesSlice: "G10b",
	imageClasses: () => qualifiedClasses(undefined, "toapis"),
	videoClasses: () => toapisVideoClasses,
	localKinds: {
		// D11 defers local single-frame GIF for the ToAPIs image family.
		image: ["local WebP"],
		video: [
			"local frames",
			"local audio (WAV)",
			"local source video (MP4)",
			"local reference video (MP4)",
		],
	},
	/** A model's operations can have different typed descriptors. */
	indexRows(rows: readonly DerivedRow[]) {
		const byOperation = new Map<string, DerivedRow>();
		for (const row of rows)
			for (const operation of row.operations) byOperation.set(`${row.model} ${operation}`, row);
		return ({ model, operation }: Key) => byOperation.get(`${model} ${operation}`);
	},
};
