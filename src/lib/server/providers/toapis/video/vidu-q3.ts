import { admitted, media } from "./contract";

/**
 * Vidu Q3 Pro and Turbo (rule 5, batch 2): one page, no `client_business_id`, so recovery is
 * uncorrelated (decision 2); the acknowledgement's `object` is "usually" `generation.task` (199),
 * and each paid check was acknowledged with `video`, so both are accepted. The page links the
 * status guide (293). Each ID's own paid check settled MP4. The page documents no D4 field, so the
 * rows are open-absent and send `disable_nsfw: false` with ToAPIs' disclosure.
 */
// https://docs.toapis.com/docs/en/api-reference/videos/viduq3/generation
const viduContract = (model: string) =>
	admitted(
		model,
		"4580b5cbd9c40eeadccda06936813a4dbc104f6cdfc552dcdce33cdd22f443cb",
		{ seconds: 16, quote: "`viduq3-pro` / `viduq3-turbo`: `1` to `16`" },
		{
			fixed: { disable_nsfw: false },
			d4: { d4: "open-absent" },
			containerChecked: true,
			recovery: "uncorrelated",
			submitObjects: ["video", "generation.task"],
			recorded: [
				{
					wire: "size",
					type: "string",
					default: "16:9",
					reason: "alias",
					line: 74,
					quote: "Video aspect ratio (compatible alias: `size`).",
				},
				media("image_urls", "string[]", 80, "Reference image URL array"),
				{
					wire: "generate_audio",
					type: "boolean",
					default: true,
					reason: "alias",
					line: 97,
					quote: "Whether to enable audio-video output (compatible alias: `generate_audio`).",
				},
				// Generation 80–89, 111–121, 175–181 reserve both inputs for base viduq3.
				{
					wire: "metadata.videos",
					type: "string[]",
					reason: "not this model",
					line: 113,
					quote:
						"Reference video URL array (for `viduq3` reference-to-video; publicly accessible URLs only).",
				},
				{
					wire: "metadata.subjects",
					type: "array",
					reason: "not this model",
					line: 117,
					quote: "Subject list (Subjects mode, `viduq3` only).",
				},
				{
					wire: "metadata.auto_subjects",
					type: "boolean",
					default: false,
					reason: "held",
					line: 134,
					quote: "Whether to use intelligent entity library, defaults to `false`.",
				},
				{
					wire: "metadata.bgm",
					type: "boolean",
					reason: "held",
					line: 144,
					quote: "Whether to add background music to the generated video.",
				},
				{
					wire: "metadata.voice_id",
					type: "string",
					reason: "held",
					line: 148,
					quote: "Voice ID for specifying the voice character in the video.",
				},
				{
					wire: "metadata.off_peak",
					type: "boolean",
					default: false,
					reason: "held",
					line: 161,
					quote: "Off-peak mode, defaults to `false`.",
				},
				{
					wire: "metadata.payload",
					type: "string",
					reason: "callback",
					line: 169,
					quote: "Custom callback data returned as-is without modification",
				},
				{
					wire: "callback_url",
					type: "string",
					reason: "callback",
					line: 173,
					quote: "ToAPIs final Task Webhook.",
				},
			],
		},
	);

export const viduContracts = {
	"viduq3-pro": viduContract("viduq3-pro"),
	"viduq3-turbo": viduContract("viduq3-turbo"),
};
