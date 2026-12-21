import type { ClipShape } from "./text-frame-mp4";

// Synthetic extremes combine the independent edge and area limits. The control fits ordinary Save.
// Digests pin complete 64 MiB interleaved files, including the 4 MiB moov.
export const seedanceProClips = {
	landscape: {
		width: 2176,
		height: 960,
		seconds: 11,
		fps: 60,
		sha256: "d2e6221994fe58df4af40ef6a3069d59f4ebd0ccb65da7c98a543940e80bfdb5",
	},
	portrait: {
		width: 960,
		height: 2176,
		seconds: 11,
		fps: 60,
		sha256: "d15cb20a593b99d3537c280d9c73081febb45ab75a276a97ddc1fa5f9bc4a0cf",
	},
	control: {
		width: 1440,
		height: 1440,
		seconds: 11,
		fps: 60,
		sha256: "28b53faf9a1e79f4f0a5b63fa5b81c9a01bc660256decf01a871ebebc5c640ec",
	},
} as const satisfies Record<string, ClipShape & { sha256: string }>;
