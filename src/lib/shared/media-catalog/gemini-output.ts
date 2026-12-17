export const geminiOutput = {
	mime: "metadata.imageOutputOptions.mimeType",
	quality: "metadata.imageOutputOptions.compressionQuality",
} as const;
export const geminiMimeTypes = ["image/png", "image/jpeg", "image/webp"] as const;

export const geminiOutputModels = [
	"gemini-2.5-flash-image-official",
	"gemini-3-pro-image-official",
	"gemini-3.1-flash-image-official",
	"gemini-nano-banana-2.1-official",
] as const;
