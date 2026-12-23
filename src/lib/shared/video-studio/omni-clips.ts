export type ReferenceLimits = {
	max: number;
	images: number;
	ignores?: string;
	/** Seedance 2.5 Ext's third list and its messages. */
	mixed?: MixedRules;
};
/** What the page says when a mix of images, clips and sounds cannot be sent. */
export type MixedRules = {
	sounds: number;
	count: string;
	many: string;
	media: string;
	alone: string;
	seconds: string;
	repeated: string;
};
/** One operation's lists as the composer shows them. The links describe a clip, then a sound. */
export type ReferenceLists = ReferenceLimits & {
	legend: string;
	links: readonly string[];
	guide: string;
};

export const omniClipLimits = {
	"gemini-omni-1.1-flash": { max: 1, images: 5, ignores: "duration" },
	"gemini-omni-1.2-flash": { max: 3, images: 10 },
} satisfies Record<string, ReferenceLimits>;

/** What Review and Jobs call each clip, by its 1-based position. */
export const clipLabel = (position: number) => `Reference video ${position}`;

/** Public clips a Gemini Omni reference request takes, the images allowed beside them and the setting a clip overrides. */
export const omniClips = (key: Readonly<Record<string, unknown>>) =>
	key.provider === "poyo" &&
	key.route === "POST /api/generate/submit" &&
	key.operation === "reference-to-video"
		? (omniClipLimits as Partial<Record<string, ReferenceLimits>>)[String(key.model)]
		: undefined;
