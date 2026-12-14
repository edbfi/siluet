import { admitted, media } from "./contract";

/**
 * The MiniMax H3 family (rule 3): one page for four IDs, each with `client_business_id` lookup on
 * the status route (158–160) and a `generation.task` acknowledgement (306–312, 328). Each ID's own
 * paid check settled MP4. `disable_nsfw` is declared with eligibility wording (186–197). Max alone
 * takes `metadata.extra.prompt_expansion_mode` (172–180) and refuses `seed` (156).
 */
// https://docs.toapis.com/docs/en/api-reference/videos/minimax-h3/generation
const h3Contract = (model: string, minSeconds: number) => {
	const max = model === "MiniMax-H3-Max";
	return admitted(
		model,
		"82b777cdef26df159938ce3fa9f602e21faf26f5341872701fdc8f0cb0e688e3",
		{
			seconds: 15,
			quote: max
				? "`MiniMax-H3-Max` and `MiniMax-H3-Max-Turbo` accept integer values from `5` through `15`."
				: "`MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite` accept `4` through `15`",
		},
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "declared" },
			accountRegion: true,
			containerChecked: true,
			recorded: [
				{
					wire: "seconds",
					type: "integer",
					default: 5,
					range: { min: minSeconds, max: 15 },
					reason: "alias",
					line: 52,
					quote: "Compatible `seconds` string/integer alias is also accepted.",
				},
				media("image_urls", "string[]", 83, "Image URL array for compatibility."),
				media("image_with_roles", "array", 95, "Images with explicit roles."),
				media(
					"video_with_roles",
					"array",
					114,
					"Reference videos for multimodal reference mode, up to `3` videos.",
					3,
				),
				media(
					"audio_with_roles",
					"array",
					132,
					"Reference audio for multimodal reference mode, up to `3` audio files.",
					3,
				),
				...(max
					? [
							{
								wire: "seed",
								type: "integer",
								reason: "not this model",
								line: 156,
								quote:
									"Optional random seed for reproducible generation (supported on `MiniMax-H3`, `MiniMax-H3-Highspeed`, and `MiniMax-H3-Lite`; also accepted under `metadata.seed`).",
							} as const,
						]
					: []),
				// The page documents no trace ID.
				{
					wire: "client_business_id",
					type: "string",
					reason: "business identifier",
					line: 160,
					quote: "Your business identifier, such as an order or transaction ID.",
				},
				{
					wire: "callback_url",
					type: "string",
					reason: "callback",
					line: 164,
					quote: "ToAPIs task-completion callback URL.",
				},
				max
					? {
							wire: "metadata.extra.prompt_expansion_mode",
							type: "string",
							default: "balanced",
							values: ["disabled", "balanced", "quality"],
							// A nested object the family has not qualified.
							reason: "held",
							line: 172,
							quote: "Controls how the model expands your prompt before generation:",
						}
					: {
							wire: "metadata",
							type: "object",
							reason: "not this model",
							line: 180,
							quote:
								"Do not send it with `MiniMax-H3`, `MiniMax-H3-Highspeed`, or `MiniMax-H3-Lite`, which do not accept `extra`.",
						},
			],
		},
	);
};

export const h3Contracts = {
	"MiniMax-H3": h3Contract("MiniMax-H3", 4),
	"MiniMax-H3-Highspeed": h3Contract("MiniMax-H3-Highspeed", 4),
	"MiniMax-H3-Lite": h3Contract("MiniMax-H3-Lite", 4),
	"MiniMax-H3-Max": h3Contract("MiniMax-H3-Max", 5),
};
