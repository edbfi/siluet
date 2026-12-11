/**
 * Reviewed 2026-12-11. Each publication adds only a leading search metadata block to the pinned
 * Markdown. The suffix after that block hashes to the original pin byte for byte. Drift accepts
 * the exact published digest alongside the original, so a change anywhere in either edition
 * is still visible and the source digests in signed frame claims and paid checks stay valid.
 */
export const videoMarkdownPublications: Readonly<
	Record<string, { readonly pinned: string; readonly published: string } | undefined>
> = {
	"https://docs.poyo.ai/api-manual/video-series/flux-3.md": {
		pinned: "31bbd2c36a77434666132b180f21ce55d25a772d1d1338c1ac706f6f69024445",
		published: "e72d9c18501f409e5505e8253e7902d5d964afb5f2a99e6d98088d34e0c7bab7",
	},
	"https://docs.poyo.ai/api-manual/video-series/seedance-2.md": {
		pinned: "58e89ce6154b85d7b7b161cc950ff0c5c4cbc08c75b46859f1499072686890f7",
		published: "05af18dcab3574a43e54e58e5bba434dd6d0578acf0a246f171b3139c233f465",
	},
	"https://docs.poyo.ai/api-manual/video-series/wan2.2-text-to-video-fast.md": {
		pinned: "6c3555aa59d1bd40b80a9ce8188bce5e99aac40c55ecfdd77a0541e574d0da61",
		published: "be209e95627d03b531214927219009134c99f4058ab6e3ec161ee6263b65a540",
	},
	"https://docs.poyo.ai/api-manual/video-series/omni-flash.md": {
		pinned: "7c91129a9f2fe43953cc2738d27ee2eb296e5aa2aebd556398a2d0f88c67dc7e",
		published: "151abbce2ec635a3fa1f962a4f19dbf934d114131c431e89403d4a8900b56f43",
	},
	"https://docs.bfl.ml/flux_3/flux3_video.md": {
		pinned: "55c70e04d19ff76d8d0778749075149d5cbda7e8fd3f524b9a9dae49e5c3705e",
		published: "c44a17c4bc5a9f4eb0b668565d0d29ded6b424dfaf99b5f41e8f59ea1f0b17fc",
	},
};
