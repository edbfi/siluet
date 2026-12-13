import { videoPromptBytes } from "../video-studio/prompt-limit";
import type { QueueCombination, VideoComposerRow } from "./queue-row";

// Offline only. Neither key is part of the production composer projection.
export const museCombinedMiB = 11;
const operations = ["text-to-video", "image-reference-to-video"] as const;
const route = "POST /v1/videos/generations";

export function isMuseKey(key: unknown) {
	return (
		!!key &&
		typeof key === "object" &&
		"provider" in key &&
		key.provider === "toapis" &&
		"model" in key &&
		key.model === "muse-video" &&
		"route" in key &&
		key.route === route &&
		"operation" in key &&
		operations.some((operation) => operation === key.operation)
	);
}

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
				references: { min: 1, max: 9, order: { caveat: true }, httpsOnly: true },
			}),
		}) as const satisfies VideoComposerRow,
);
