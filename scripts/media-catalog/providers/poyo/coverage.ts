import {
	qualifiedClasses,
	videoQualifiedClasses,
} from "../../../../src/lib/shared/media-catalog/eligibility";
import type { Key } from "../../assignment";
import type { DerivedRow } from "../../derive";

export const poyoCoverage = {
	name: "Poyo.ai",
	manyReferencesSlice: "G6b",
	imageClasses: () => qualifiedClasses(undefined, "poyo"),
	videoClasses: videoQualifiedClasses,
	localKinds: {
		// The pinned bria-rmbg-3.0 image_urls schema accepts WebP and GIF as inputs.
		image: ["local WebP", "local GIF"],
		video: ["local frames", "local reference images"],
	},
	/** One catalog row describes every operation on the model. */
	indexRows(rows: readonly DerivedRow[]) {
		const byModel = new Map(rows.map((row) => [row.model, row]));
		return ({ model }: Key) => byModel.get(model);
	},
};
