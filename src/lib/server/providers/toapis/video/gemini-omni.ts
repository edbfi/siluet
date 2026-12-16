import type { RecordedVideoField } from "../../../../shared/media-catalog/queue-row";
import { admitted, media } from "./contract";

/**
 * Gemini Omni Flash Official and 1.1 (rule 3): no `client_business_id`, so recovery is uncorrelated
 * (decision 2); the acknowledgement's `object` is `video` with a matching `task_id` (1.0 85–95, 1.1
 * 88–98), and each page names the status route. Each states one output: "Only a single candidate
 * video is generated" (1.0 81, 1.1 82). Each ID's own paid check settled MP4. Neither page
 * documents a D4 field, so both rows are open-absent and send `disable_nsfw: false`.
 */
const geminiContract = (
	model: string,
	sha256: string,
	lines: { images: number; videos: number; metadata: number },
	fixed: Readonly<Record<string, string>> = {},
) =>
	admitted(
		model,
		sha256,
		{ seconds: 10, quote: "Video duration in seconds, integer `3`-`10`." },
		{
			fixed: { ...fixed, disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			countStated: true,
			recovery: "uncorrelated",
			submitObjects: ["video"],
			recorded: [
				media("image_urls", "string[]", lines.images, "Optional reference image URL array", 10),
				media("video_list", "object[]", lines.videos, "Optional input videos", 3),
				{
					wire: "metadata.delivery",
					type: "string",
					values: ["uri"],
					reason: "held",
					line: lines.metadata,
					quote: '`delivery` (`"uri"` only)',
				},
				// Neither guide defines a source, scope or type. A task ID is not evidence of an interaction ID.
				{
					wire: "metadata.previous_interaction_id",
					type: "unknown",
					reason: "held",
					line: lines.metadata,
					quote: "cannot be combined with `previous_interaction_id`",
				},
				// Omit the selector as in both checked requests. The model infers the mode.
				{
					wire: "metadata.task",
					type: "string",
					reason: "operation selector",
					line: lines.metadata,
					quote:
						"`task` (`text_to_video`, `image_to_video`, `reference_to_video`, `edit`, or `extend`)",
					operationByValue: {
						text_to_video: "text-to-video",
						image_to_video: "first-frame-to-video",
						reference_to_video: "multimodal-reference-to-video",
						edit: "video-edit",
						extend: "video-extension",
					},
				},
				...["candidateCount", "candidate_count"].map(
					(field): RecordedVideoField => ({
						wire: `metadata.${field}`,
						type: "integer",
						reason: "held",
						line: lines.metadata,
						quote:
							"`candidateCount` / `candidate_count` is accepted for compatibility only and has no effect",
					}),
				),
				{
					wire: "metadata.top_p",
					type: "number",
					range: { min: 0, max: 1 },
					reason: "alias",
					line: lines.metadata,
					quote: "`topP` / `top_p` (`0.0`-`1.0`)",
				},
			],
		},
	);

export const geminiContracts = {
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-flash-preview-official/generation
	// Only 720p (62–69).
	"gemini-omni-flash-preview-official": geminiContract(
		"gemini-omni-flash-preview-official",
		"46f7de343bf1e258bace3511a4fa2f20fd0a12f968362e71c17f3daccfcebe45",
		{ images: 73, videos: 77, metadata: 81 },
		{ resolution: "720p" },
	),
	// https://docs.toapis.com/docs/en/api-reference/videos/gemini-omni-1.1-flash-preview-official/generation
	"gemini-omni-1.1-flash-preview-official": geminiContract(
		"gemini-omni-1.1-flash-preview-official",
		"b8c82667793c707b75d3fa378c8c9811e548e0c3e7a7142bbf242489c4e79198",
		{ images: 74, videos: 78, metadata: 82 },
	),
};
