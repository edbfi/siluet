// Reviewed on 2026-12-10. BytePlus raw HTML includes dynamic markup, so drift watches its
// transcribed evidence in the embedded Markdown. BFL and Poyo.ai publish stable Markdown.
const accessedAt = "2026-12-10";
export const textFrameEvidence = {
	"seedance-2": {
		poyo: {
			url: "https://docs.poyo.ai/api-manual/video-series/seedance-2.md",
			sha256: "58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
			accessedAt,
		},
		vendor: [
			{
				url: "https://docs.byteplus.com/en/docs/modelark/create-video-generation-task-api",
				sha256: "9ea70467db7a46efad05f12fae67785aa1d8bf6242e0915850a0ac4e7bc4590a",
				accessedAt,
				escapedRow:
					"|1080p\\u003Cbr\\u003E\\u003Cbr\\u003E(Dreamina\\\\-Seedance\\\\-2.5\\\\-flash and Dreamina\\\\-Seedance\\\\-2.0\\\\-fast\\u002Fmini are not currently supported) |`16:9` |1920×1080 |1920×1080 |\\n||`4:3` |1664×1248 |1664×1248 |\\n||`1:1` |1440×1440 |1440×1440 |\\n||`3:4` |1248×1664 |1248×1664 |\\n||`9:16` |1080×1920 |1080×1920 |\\n||`21:9` |2206×946 |2206×946 |\\n",
			},
			{
				url: "https://docs.byteplus.com/en/docs/modelark/model-list",
				sha256: "bebfdcd4479d06ffda08ccb85319b9781471242dcd76b77fde95b32a1452c9f1",
				accessedAt,
				escapedRow:
					"|[dreamina-seedance-2-0-260128](https:\\u002F\\u002Fai.byteplus.com\\u002Fark\\u002Fregion:ap-southeast-1\\u002Fmodel\\u002Fdetail?Id=dreamina-seedance-2-0) |`.mp4` |480p (8\\\\-bit)\\u003Cbr\\u003E\\u003Cbr\\u003E720p (8\\\\-bit)\\u003Cbr\\u003E\\u003Cbr\\u003E1080p (8\\\\-bit)\\u003Cbr\\u003E\\u003Cbr\\u003E4K (10\\\\-bit) |24 fps |4\\\\-15 seconds |\\n",
			},
		],
	},
	"flux-3/text-to-video": {
		poyo: {
			url: "https://docs.poyo.ai/api-manual/video-series/flux-3.md",
			sha256: "31bbd2c36a77434666132b180f21ce55d25a772d1d1338c1ac706f6f69024445",
			accessedAt,
		},
		vendor: [
			{
				url: "https://docs.bfl.ml/flux_3/flux3_video.md",
				sha256: "55c70e04d19ff76d8d0778749075149d5cbda7e8fd3f524b9a9dae49e5c3705e",
				accessedAt,
				quotes: ["2176 × 928", "2016 × 1024", "1920 × 1088", "1088 × 1920"],
			},
		],
	},
} as const;
