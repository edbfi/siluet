export const miniTextKey = {
	provider: "toapis",
	model: "seedance-2-mini",
	route: "POST /v1/videos/generations",
	operation: "text-to-video",
} as const;

export const miniSeedLimits = { min: -1, max: 4_294_967_295 } as const;
export const miniVideoReferenceLimits = { min: 1, max: 3 } as const;

/** Each medium's role array and role on the ToAPIs wire, with its documented maximum. */
export const seedanceMediaWires = {
	image: { wire: "image_with_roles", role: "reference_image", documentedMax: 9 },
	video: { wire: "video_with_roles", role: "reference_video", documentedMax: 3 },
	audio: { wire: "audio_with_roles", role: "reference_audio", documentedMax: 3 },
} as const;

export const miniImageAudioMax =
	seedanceMediaWires.image.documentedMax + seedanceMediaWires.audio.documentedMax;
