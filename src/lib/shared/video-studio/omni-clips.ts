export type OmniClips = { max: number; images: number; ignores?: string };

export const omniClipLimits = {
	"gemini-omni-1.1-flash": { max: 1, images: 5, ignores: "duration" },
	"gemini-omni-1.2-flash": { max: 3, images: 10 },
} satisfies Record<string, OmniClips>;

/** What Review and Jobs call each clip, by its 1-based position. */
export const clipLabel = (position: number) => `Reference video ${position}`;

/** Public clips a Gemini Omni reference request takes, the images allowed beside them and the setting a clip overrides. */
export const omniClips = (key: Readonly<Record<string, unknown>>) =>
	key.provider === "poyo" &&
	key.route === "POST /api/generate/submit" &&
	key.operation === "reference-to-video"
		? (omniClipLimits as Partial<Record<string, OmniClips>>)[String(key.model)]
		: undefined;
