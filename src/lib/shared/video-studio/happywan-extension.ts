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
