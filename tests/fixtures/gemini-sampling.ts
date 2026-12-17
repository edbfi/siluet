// G10. Generation pages pinned 2026-12-09 under docs.toapis.com/docs/en/api-reference/images/
// gemini-2.5-flash-official 87–103, 202–208, gemini-3-pro-image-official 95–111, 246–252,
// gemini-3.1-flash-official 90–106, 245–251. All three link the shared image task status guide.
export const samplingRepresentative = "gemini-3.1-flash-image-official";
export const samplingModels = [
	samplingRepresentative,
	"gemini-2.5-flash-image-official",
	"gemini-3-pro-image-official",
] as const;

const nano = "gemini-nano-banana-2.1-official";
export const geminiOutputModels = [...samplingModels, nano] as const;

type Sampling = { temperature?: number; topP?: number };
type Output = { mimeType: string; compressionQuality?: number };

// Pair the six recordings with the sampling cases. Nano Banana 2.1 has no sampling controls.
export function geminiRecordings(model: string) {
	const pair = (selection: Sampling, output: Output) => ({
		selection: model === nano ? {} : selection,
		output,
	});
	return [
		pair(
			{ temperature: 0.12345, topP: 0.67891 },
			{ mimeType: "image/jpeg", compressionQuality: 83 },
		),
		pair({ temperature: 0 }, { mimeType: "image/jpeg", compressionQuality: 0 }),
		pair({ topP: 1 }, { mimeType: "image/jpeg", compressionQuality: 100 }),
		pair({}, { mimeType: "image/jpeg" }),
		pair({ temperature: 2, topP: 0 }, { mimeType: "image/webp" }),
		pair({ temperature: 1, topP: 0.95 }, { mimeType: "image/png" }),
	];
}

export function samplingRequest(
	model: string,
	selection: Sampling,
	output: Output = { mimeType: "image/png" },
) {
	const tier = model !== "gemini-2.5-flash-image-official";
	const metadata = { ...(tier && { resolution: "4K", grounding: "none" }), ...selection };
	return {
		options: {
			...Object.fromEntries(
				Object.entries(metadata).map(([field, value]) => [`metadata.${field}`, value]),
			),
			"metadata.imageOutputOptions.mimeType": output.mimeType,
			...(output.compressionQuality !== undefined && {
				"metadata.imageOutputOptions.compressionQuality": output.compressionQuality,
			}),
		},
		wire: { metadata: { ...metadata, imageOutputOptions: output } },
	};
}
