import { isFrameOperation } from "../../../../src/lib/shared/media-catalog/frame-roles";

// Both editions document one MP4. Delivery remains pending for every mode.
const editions = new Map([
	["seedance-2.6", 10],
	["seedance-2.6-flash", 5],
]);

export function seedance26(model: string) {
	const clips = editions.get(model);
	if (!clips) return;
	return {
		clips,
		frameHold(operation: string) {
			if (isFrameOperation(operation))
				return "the full range of starting frame shapes needs qualification";
			if (operation === "reference-to-video")
				return "reference framing with auto needs qualification";
		},
	};
}
