// Where each documented operation is assigned: an engine slice, a Phase 3 family or an evidence
// question. Coverage, the holds and the picker read it; it imports nothing that derives rows.
import type { D4State } from "../../src/lib/shared/media-catalog/filtering";

export type Provider = "poyo" | "toapis";
export type Key = { provider: Provider; model: string; route: string; operation: string };

export const sameKey = (a: Omit<Key, "provider"> & { provider: string }, b: typeof a) =>
	a.provider === b.provider &&
	a.model === b.model &&
	a.route === b.route &&
	a.operation === b.operation;

export const p3 = (family: string) => `P3 · ${family}`;
export const q = (question: string) => `Q · ${question}`;
// Where each documented operation is assigned, as the inventory records it.
const assignments: Record<Provider, Record<string, string>> = {
	poyo: {
		"text-to-image": "G4",
		"text-to-long-image": "G4 within G13's 20 MP, else a later slice · Q: documented output bound",
		"reference-image-edit": "G5",
		"image-translation": "G5",
		"image-background-removal": "G5",
		"reference-guided-long-image-generation":
			"G5 within G13's 20 MP, else a later slice · Q: documented output bound",
		"text-to-video": "G7",
		"first-frame-to-video": "G8",
		"first-and-last-frame-to-video": "G8",
		"reference-to-video": "G8b",
		"image-reference-to-video": "G8b",
		"image-and-driving-audio-to-avatar-video": p3("audio and avatar inputs"),
		"character-video-and-driving-audio-to-avatar-video": p3("audio and avatar inputs"),
		"public-avatar-and-driving-audio-to-video": p3("audio and avatar inputs"),
		"public-avatar-and-text-to-video": p3("audio and avatar inputs"),
		"driving-audio-to-video": p3("audio and avatar inputs"),
		"text-to-gif": p3("GIF and SVG output"),
		"image-to-svg": p3("GIF and SVG output"),
		"text-to-svg": p3("GIF and SVG output"),
		"reference-guided-text-to-svg": p3("GIF and SVG output"),
		"image-layer-decomposition": p3("layer decomposition"),
		"mask-image-edit": p3("mask, markup and localized edits"),
		"localized-mask-image-edit": p3("mask, markup and localized edits"),
		"sequential-image-set": p3("multi-output and image sets"),
		"multi-shot-video-generation": p3("multi-shot"),
		"music-task-to-cover-image": p3("music and parent-task prerequisites"),
		"music-track-to-video": p3("music and parent-task prerequisites"),
		"positioned-keyframes-to-video": p3("positioned, last-frame and multi keyframes"),
		"last-frame-to-video": p3("positioned, last-frame and multi keyframes"),
		"video-edit": p3("source-video operations on Poyo.ai"),
		"image-and-motion-video-to-video": p3("source-video operations on Poyo.ai"),
		"video-to-video": p3("source-video operations on Poyo.ai"),
		"video-background-removal": p3("source-video operations on Poyo.ai"),
		"video-dubbing-and-subtitle-translation": p3("source-video operations on Poyo.ai"),
		"draft-to-final-video": p3("draft and draft-to-final chain"),
		"video-upscaling": p3("source-video operations on Poyo.ai"),
		"video-character-replacement": p3("source-video operations on Poyo.ai"),
		"video-extension": p3("video extension"),
	},
	toapis: {
		"text-to-image": "G10a",
		"text-to-webpage-image": q("documented output bound"),
		"reference-image-edit": "G10b",
		"reference-guided-webpage-image":
			"G10b within G13's 20 MP, else a later slice · Q: documented output bound",
		"reference-guided-ecommerce-image":
			"G10b within G13's 20 MP, else a later slice · Q: documented output bound",
		"text-to-video": "G11a",
		"first-frame-to-video": "G11b",
		"first-and-last-frame-to-video": "G11b",
		"image-to-video": "G11b",
		"image-reference-to-video": "G11c",
		"video-reference-to-video": "G11c",
		"frame-and-image-reference-to-video": "G11c",
		"video-edit": "G11d",
		"file-reference-to-video": q("file and webpage references (accepted types, who fetches)"),
		"webpage-reference-to-video": q("file and webpage references (accepted types, who fetches)"),
		"draft-video-generation": p3("draft and draft-to-final chain"),
		"draft-to-final-video": p3("draft and draft-to-final chain"),
		"text-to-gif": p3("GIF and SVG output"),
		"image-to-gif": p3("GIF and SVG output"),
		"image-to-svg": p3("GIF and SVG output"),
		"text-to-svg": p3("GIF and SVG output"),
		"image-layer-decomposition": p3("layer decomposition"),
		"text-to-layered-image": p3("layer decomposition"),
		"image-upscaling": p3("image upscaling"),
		"mask-image-edit": p3("mask, markup and localized edits"),
		"markup-guided-image-edit": p3("mask, markup and localized edits"),
		"sequential-image-set": p3("multi-output and image sets"),
		"multi-shot-video-generation": p3("multi-shot"),
		"keyframes-to-video": p3("positioned, last-frame and multi keyframes"),
		"last-frame-to-video": p3("positioned, last-frame and multi keyframes"),
		"character-reference-to-video": p3("subjects and non-URL characters"),
		"subjects-to-video": p3("subjects and non-URL characters"),
		"video-extension": p3("video extension"),
		"multimodal-reference-to-video": p3("video or audio references"),
		"subject-and-media-reference-to-video": p3("video or audio references"),
		"image-and-video-reference-to-video": p3("video or audio references"),
		"image-and-motion-video-to-video": p3("video or audio references"),
		"subject-and-motion-reference-to-video": p3("video or audio references"),
		"image-and-audio-reference-to-video": p3("video or audio references"),
	},
};

/**
 * The slice, Phase 3 family or evidence question that holds one key. A closed-absent Poyo.ai
 * image row queues only after the acknowledgement, which lands with G6.
 */
export function assignment({ provider, model, route, operation }: Key, d4?: D4State) {
	if (
		provider === "toapis" &&
		route === "POST /v1/dashscope/api/v1/services/aigc/video-generation/video-synthesis"
	)
		return p3("DashScope video synthesis");
	if (provider === "poyo" && /^midjourney(?:-|$)/.test(model)) return p3("Midjourney actions");
	if (provider === "toapis" && route.startsWith("POST /v1/midjourney/"))
		return p3("Midjourney actions");
	if (
		provider === "toapis" &&
		route.startsWith("POST /v1/videos") &&
		!route.startsWith("POST /v1/videos/generations")
	)
		return p3("ToAPIs /v1/videos envelope, remix and extend");
	if (
		provider === "toapis" &&
		["seedance-2-mini", "seedance-2.5-ext", "happywan", "happywan-prime"].includes(model) &&
		route === "POST /v1/videos/generations" &&
		operation === "multimodal-reference-to-video"
	)
		return "G11c";
	const label = assignments[provider][operation];
	if (!label) throw new Error(`No assignment for ${provider} ${operation}.`);
	return provider === "poyo" &&
		operation !== "image-translation" &&
		d4 === "closed-absent" &&
		/^G[45]$/.test(label)
		? "G6"
		: label;
}
