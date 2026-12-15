import { klingSetKey } from "../../../../src/lib/shared/gallery/kling-image-set";
import {
	qualifiedClasses,
	videoQualifiedClasses,
} from "../../../../src/lib/shared/media-catalog/eligibility";
import type { Key } from "../../assignment";
import type { DerivedRow } from "../../derive";
import { queueRow } from "../../queue-build";

export const poyoCoverage = {
	name: "Poyo.ai",
	manyReferencesSlice: "G6b",
	imageClasses(rows: readonly DerivedRow[]) {
		const classes = qualifiedClasses(undefined, "poyo");
		// The only elements representative can still queue ordinary edits after an evidence change.
		const kling = rows.find((row) => row.model === klingSetKey.model);
		const edit = kling && queueRow(kling, "reference-image-edit");
		return typeof edit !== "string" && edit?.references?.elements
			? classes
			: classes.filter((name) => name !== "elements");
	},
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
