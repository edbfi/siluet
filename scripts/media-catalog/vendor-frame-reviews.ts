// Model makers' pages read under the vendor frame evidence rule (decisions, "Vendor frame
// evidence") that bound no frame. Each is pinned so that `catalog:drift` reports a change, which is
// the cue to read the page again for the keys it names. Each key stays frame-held until a source
// states its frame, or for a frame operation that its output follows the starting frame.

/** A page read for frame evidence, the keys it was read for, and why it binds none of them. */
export type VendorFrameReview = {
	readonly url: string;
	readonly accessedAt: string;
	readonly sha256: string;
	readonly keys: readonly { readonly model: string; readonly operations: readonly string[] }[];
	readonly finding: string;
};

const first = ["first-frame-to-video"];
const both = ["first-frame-to-video", "first-and-last-frame-to-video"];
const kling = (path: string, sha256: string) => ({
	url: `https://kling.ai/document-api/${path}.md`,
	accessedAt: "2026-12-10",
	sha256,
});
/**
 * Kling's image-to-video pages give a resolution tier and an input range ("the aspect ratio of the
 * image should fall within the range of 1:2.5 to 2.5:1") but no output ratio, no output size, and no
 * words that the output follows the starting frame.
 */
const noImageFrame =
	"states only the output tier and the input image's 1:2.5 to 2.5:1 range: no output ratio or size, and no words that the output follows the starting frame";

export const vendorFrameReviews: readonly VendorFrameReview[] = [
	{
		...kling(
			"guides/capability-map/video",
			"9be2a822552b7df8d7173aa239fbd04bf3af6869f58486efd827043fff4d3132",
		),
		keys: [
			{ model: "kling-2.1/pro", operations: both },
			{ model: "kling-2.1/standard", operations: first },
		],
		finding:
			"lists Kling 4.0, 4.0 Flash, 3.0 Turbo, 3.0, 3.0 Omni, O1, 2.6 and 2.5 Turbo; Kling's API documentation has no Kling 2.1 page",
	},
	{
		...kling(
			"api/video/2-5-turbo/image-to-video",
			"3eaa931f19b1b8d810f8ba9d56312472618c5dd80546be6b9bac468ef00b56f1",
		),
		keys: [{ model: "kling-2.5-turbo-pro", operations: both }],
		finding: `${noImageFrame}; first and last frames are 1080p only`,
	},
	{
		...kling(
			"api/video/2-6/image-to-video",
			"b01726dfe6789eb58ab4feb40dd478f9a721daa4505f00cddd5c581790f06465",
		),
		keys: [{ model: "kling-2.6", operations: both }],
		finding: `${noImageFrame}; first and last frames are 1080p only`,
	},
	{
		...kling(
			"api/video/3-0-turbo/image-to-video",
			"8b28bf30140fd9c437c9f904f46101795a21e71787dd01aac965c31485870a90",
		),
		keys: [
			{ model: "kling-3.0-turbo/pro", operations: first },
			{ model: "kling-3.0-turbo/standard", operations: first },
		],
		finding: noImageFrame,
	},
	{
		...kling(
			"api/video/3-0-omni/image-to-video",
			"e85f804e4badf692706edabb84e52693b81584038af1999b22ff98508a09279e",
		),
		keys: [
			{ model: "kling-3.0/pro", operations: both },
			{ model: "kling-3.0/standard", operations: both },
			{ model: "kling-3.0/4K", operations: both },
		],
		finding: `${noImageFrame}; 4k is over Gallery's limits in any case`,
	},
	{
		...kling(
			"api/video/3-0-omni/video-omni",
			"6f2df01ff6f871df867ef40be8b0209f7f1ab76c3718d6df8a4ea6dc2f134b71",
		),
		keys: [
			{ model: "kling-o3/pro", operations: ["text-to-video", ...both, "image-reference-to-video"] },
			{
				model: "kling-o3/standard",
				operations: ["text-to-video", ...both, "image-reference-to-video"],
			},
			{ model: "kling-o3/4K", operations: [...both, "reference-to-video"] },
		],
		finding:
			"Kling 3.0 Omni's page never names O3, standard or pro: it states the tiers 720p, 1080p and 4k and the ratios 16:9, 9:16 and 1:1, required without a first frame or reference video, but no tier for Poyo.ai's standard or pro and no words that a first frame sets the output; at 4k every frame is over Gallery's limits",
	},
];
