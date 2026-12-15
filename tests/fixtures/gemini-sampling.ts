// G10. Generation pages pinned 2026-12-09 under docs.toapis.com/docs/en/api-reference/images/
// gemini-2.5-flash-official 87–103, 202–208, gemini-3-pro-image-official 95–111, 246–252,
// gemini-3.1-flash-official 90–106, 245–251. All three link the shared image task status guide.
export const samplingRepresentative = "gemini-3.1-flash-image-official";
export const samplingModels = [
	samplingRepresentative,
	"gemini-2.5-flash-image-official",
	"gemini-3-pro-image-official",
] as const;

export const samplingCases = [
	{ temperature: 0.12345, topP: 0.67891 },
	{ temperature: 0 },
	{ topP: 1 },
	{},
	{ temperature: 2, topP: 0 },
	{ temperature: 1, topP: 0.95 },
] as const;

export function samplingRequest(model: string, selection: { temperature?: number; topP?: number }) {
	const tier = model !== "gemini-2.5-flash-image-official";
	const metadata = { ...(tier && { resolution: "4K", grounding: "none" }), ...selection };
	return {
		options: Object.fromEntries(
			Object.entries(metadata).map(([field, value]) => [`metadata.${field}`, value]),
		),
		wire: Object.keys(metadata).length ? { metadata } : {},
	};
}
