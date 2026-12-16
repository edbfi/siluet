import { createHash } from "node:crypto";
import { canonicalJson } from "../../../../../shared/media-catalog/canonical";
import {
	happyWanInputs,
	poyoHappyWanModels,
} from "../../../../../shared/media-catalog/poyo-happywan";
import { type Schema, validateInput } from "../../../../../shared/media-catalog/schema";
import type { HappyWanExtension } from "../../../../../shared/video-studio/happywan-extension";
import pinned from "../../queue-schemas.json";
import { videoRules } from "./rules";
import { sources } from "./schemas";

// The duration quote covers extension too. Bind only that rule locally, leaving
// generation admission and the projected Queue keys unchanged.
const operation = "video-extension";
const durationRules = videoRules
	.filter((rule) => rule.id === `happywan-generation-duration-${rule.source}`)
	.map((rule) => ({
		...rule,
		id: `happywan-extension-duration-${rule.source}`,
		operations: [operation],
	}));

// Read the shared raw inputs by digest, independently of any generation row.
const schemas: Record<string, Schema> = pinned.schemas;

export function happyWanExtensionSchemasMatch(
	model: string,
	input: Record<string, unknown>,
): boolean {
	return (
		poyoHappyWanModels.some((id) => id === model) &&
		input.reference_task_type === "extend" &&
		Object.hasOwn(input, "duration") &&
		sources.every((source) => {
			const sha256 = happyWanInputs[source];
			const schema = schemas[sha256];
			return (
				!!schema &&
				createHash("sha256").update(canonicalJson(schema)).digest("hex") === sha256 &&
				validateInput(schema, input, { source, sha256, model, operation, rules: durationRules })
					.length === 0
			);
		})
	);
}

export function poyoHappyWanExtension({
	model,
	resolution,
	duration,
	prompt,
	url,
	audio,
}: HappyWanExtension) {
	return {
		model,
		input: {
			prompt,
			reference_task_type: "extend",
			reference_video_urls: [url],
			resolution,
			duration,
			aspect_ratio: "adaptive",
			generate_audio: audio,
			output_format: "mp4",
			return_last_frame: false,
		},
	};
}
