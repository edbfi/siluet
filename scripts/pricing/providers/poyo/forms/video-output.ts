import {
	happyWanOperations,
	poyoHappyWanModels,
} from "../../../../../src/lib/shared/media-catalog/poyo-happywan.ts";
import type { PriceForm } from "./billing.ts";

// acf5d25 capability-catalog.json SHA-256 2e51b1d5abf3cd1b3e706e52c642633bf1173288534aeb9a20af26f524ba7f4b
// Text, public frames and reference images send zero input video seconds. Pin the input table so Prime’s
// lower input rates cannot replace output rates. Requested duration is not billed seconds.
function happyWanForms(model: "happywan" | "happywan-prime"): PriceForm[] {
	const prime = model === "happywan-prime";
	return happyWanOperations.map((operation) => ({
		model,
		operation,
		kind: "per-second-table",
		rule: {
			credits: null,
			type: "parameterized",
			unit: "second",
			formula:
				"input_video_seconds * input_credits_per_second[resolution] + output_seconds * output_credits_per_second[resolution]",
			input_credits: null,
			output_credits: null,
			parameters: {
				duration:
					"2–45 seconds (default 5) for generation and extension; -1 for video editing (output length follows the source video).",
				resolution: prime
					? "Output seconds: 480p (12.24 credits/s), 720p (25.2 credits/s), 1080p (50.4 credits/s). Input video seconds: 480p (7.344 credits/s), 720p (15.12 credits/s), 1080p (30.24 credits/s)."
					: "480p (8 credits/s), 720p (16 credits/s), or 1080p (32 credits/s) for both input video seconds and generated output seconds.",
				other_options:
					"Text prompts, still images, audio references, aspect_ratio, generate_audio, return_last_frame, and output_format keep the same per-second rate.",
			},
			input_resolution_credits_per_second: prime
				? { "480p": 7.344, "720p": 15.12, "1080p": 30.24 }
				: { "480p": 8, "720p": 16, "1080p": 32 },
		},
		prices: {
			field: "output_resolution_credits_per_second",
			expected: prime
				? { "480p": 12.24, "720p": 25.2, "1080p": 50.4 }
				: { "480p": 8, "720p": 16, "1080p": 32 },
			steps: [{ wire: "resolution", keys: ["1080p", "480p", "720p"] }],
		},
	}));
}

export const outputSecondForms = poyoHappyWanModels.flatMap(happyWanForms);
