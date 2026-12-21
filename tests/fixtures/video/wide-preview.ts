import type { seedanceProClips } from "./seedance-pro";
import { writeTextFrameClip } from "./text-frame-mp4";

// Each digest pins the interleaved file used for both verification and playback.
// The 46 s pair exercises the presentation allowance and coded padding at 60 fps.
const landscape = {
	width: 2206,
	height: 946,
	seconds: 46,
	fps: 60,
	sha256: "23b31004c77e51c732978cbae07ec52d000e02353be78c2851d06d8d7d7a4491",
} as const;
const portrait = {
	width: 946,
	height: 2206,
	seconds: 46,
	fps: 60,
	sha256: "5188fd45c6616d33d7e080ae07a272317fa699e7c8ceb420671887970b2a0bdc",
} as const;

export const wideClips = [
	{
		width: 2206,
		height: 946,
		seconds: 45,
		fps: 24,
		sha256: "51255d1d5cdc6e58c0f7ba228dcc6f6b313974a8d48a0e9cdf28bb4a8b025788",
	},
	landscape,
	portrait,
	{
		width: 2048,
		height: 1000,
		seconds: 45,
		fps: 24,
		sha256: "d9203a98fc35c20e108f2474d5947d9c12142ad2e1d263766b677e0b1163545f",
	},
	{
		width: 1664,
		height: 1248,
		seconds: 45,
		fps: 24,
		sha256: "2895c8515baeff027e4f84dba5832ba061fe6ba3f31dd3c67c0cc59b538ce47e",
	},
	{
		width: 1248,
		height: 1664,
		seconds: 45,
		fps: 24,
		sha256: "c91f6df0fa1ae48d32af687464d616c383689c089a68e85024f22eb5ade12bde",
	},
	{
		width: 1920,
		height: 1088,
		seconds: 45,
		fps: 24,
		sha256: "12f398e62dfd98dc11b6aa9617b40eb956c901073ead82a26a6c22aa4985b42f",
	},
	{
		width: 1088,
		height: 1920,
		seconds: 45,
		fps: 24,
		sha256: "e589b0f59f706d04d60d62f1abc69be85f122a15a25e1627c10382c85ffd209a",
	},
] as const;

type WideClip =
	(typeof wideClips)[number] | (typeof seedanceProClips)[keyof typeof seedanceProClips];

export async function writeWideClip(path: string, clip: WideClip) {
	const { width, height, seconds, fps, sha256 } = clip;
	const fixture = await writeTextFrameClip(
		path,
		{ width, height, seconds, fps },
		{ interleave: true },
	);
	if (fixture.sha256 !== sha256) throw new Error("Unexpected wide preview fixture digest.");
	return fixture;
}

export const wideMixedPins = {
	ordinary: [
		"9da6e02b50848082001297a891c1b40cde9b89005589e7ad5406381719d83274",
		"c9e49718cfb6e54f9f16ae82e3dd2e085b59b798ac0da799e94261f4e2033f9e",
	],
	landscape: [landscape.sha256, "1c52a80375ee262a73b8f3cfe61d518c6919e94bff28f4fd040d684ee2e2d8bc"],
	portrait: [portrait.sha256, "34686ceadf0a3b0438dae6f237daaca36d894d92144b4ec2348ee722685369a0"],
} as const;
