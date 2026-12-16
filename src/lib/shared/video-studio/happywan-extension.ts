import { documentedPrompt, promptProblem } from "./prompt-limit";

type Provider = "poyo" | "toapis";
type Direction = "before" | "after";
const template = "happywan-direction-v1";
const limit = documentedPrompt(25000);

// SPEC-video-extension.md, HappyWan one-way extension. Direction is an instruction,
// never a claim about the duration or the content of the supplied video.
function instructionFor(provider: Provider, direction: Direction) {
	const clip = provider === "poyo" ? "Video1" : "Video 1";
	return direction === "before"
		? `Extend ${clip} only before its first frame.`
		: `Extend ${clip} only after its last frame.`;
}

export function happyWanPrompt(provider: Provider, direction: unknown, scene: unknown) {
	if ((direction !== "before" && direction !== "after") || typeof scene !== "string") return null;
	const description = scene.trim();
	if (!description) return null;
	const instruction = instructionFor(provider, direction);
	const prompt = `${instruction}\n${description}`;
	if (promptProblem(limit, prompt)) return null;
	return { template, direction, instruction, description, prompt };
}

/** Run again only strips a prefix we can reproduce exactly from the saved version. */
export function restoreHappyWanPrompt(provider: Provider, version: string, prompt: string) {
	if (version === template) {
		for (const direction of ["before", "after"] as const) {
			const prefix = `${instructionFor(provider, direction)}\n`;
			if (!prompt.startsWith(prefix)) continue;
			const scene = prompt.slice(prefix.length);
			if (happyWanPrompt(provider, direction, scene)?.prompt === prompt)
				return { direction, prompt: scene };
		}
	}
	return { direction: null, prompt };
}

export type HappyWanExtension = {
	model: "happywan" | "happywan-prime";
	resolution: "480p" | "720p" | "1080p";
	duration: number;
	prompt: string;
	url: string;
	audio: boolean;
};

export const happyWanExtensionPrompt = {
	...limit,
	directions: ["before", "after"],
	directionVerified: false,
	originalIncludedVerified: false,
	chargePossibleOnFailureOrDifferentClip: true,
} as const;

// Both providers document the same per-clip and aggregate constraints.
// This first one-way trial sends one URL without reading the remote file.
export const happyWanExtensionSource = {
	count: 1,
	documentedMax: 10,
	url: "public HTTP(S)",
	checkedBy: "provider",
	directDownload: true,
	sourceReads: 0,
	seconds: [2, 45],
	totalSecondsMax: 45,
	maxMegabytes: 200,
	videoCodecs: ["H.264", "H.265"],
	audioCodecs: { mp4: ["AAC", "MP3"], mov: ["AAC", "MP3", "PCM"] },
	fps: [24, 60],
	vfr: true,
	edgePixels: [240, 4096],
	maxAspectRatio: "8:1",
} as const;
