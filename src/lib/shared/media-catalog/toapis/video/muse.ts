import { videoPromptBytes } from "../../../video-studio/prompt-limit";
import { operations, route } from "../../muse";
import type { QueueCombination, VideoComposerRow } from "../../queue-row";
import { toapisImageLinks } from "../../toapis-image-links";

// ToAPIs Muse generation, lines 43–63. Express both directions so the duration
// selector and ratio buttons disable the same pairs the validator refuses.
const shorter = [2, 3, 4, 5, 6, 7, 8, 9];
const tenOnly = ["5:4", "4:5", "21:9"];
export const museRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", ...tenOnly];
const combinations: QueueCombination[] = [
	...shorter.map((duration) => ({ when: { duration }, refuses: { aspect_ratio: tenOnly } })),
	...tenOnly.map((aspect_ratio) => ({ when: { aspect_ratio }, refuses: { duration: shorter } })),
];

export const museComposers = operations.map(
	(operation) =>
		({
			key: { provider: "toapis", model: "muse-video", route, operation },
			prompt: { min: 1, max: videoPromptBytes, maxBytes: videoPromptBytes, documented: false },
			fields: [
				{ wire: "duration", kind: "integer", min: 2, max: 10, preselect: 10 },
				{ wire: "aspect_ratio", kind: "enum", values: museRatios, preselect: "16:9" },
			],
			combinations,
			...(operation === "image-reference-to-video" && {
				references: toapisImageLinks,
			}),
		}) as const satisfies VideoComposerRow,
);
