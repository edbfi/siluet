/** Absolute canvas corners. The provider's normalized approximation is ancillary. */
export type LayerBox = readonly [left: number, top: number, right: number, bottom: number];

export function layerBox(value: unknown): LayerBox | null {
	if (!Array.isArray(value) || value.length !== 4 || !value.every(Number.isSafeInteger))
		return null;
	const [left, top, right, bottom] = value as [number, number, number, number];
	return left >= 0 && top >= 0 && left < right && top < bottom ? [left, top, right, bottom] : null;
}

export const layerMetadataBytes = 256 * 1024;
export const layerManifestMembers = 100;
export const qualifiedLayerMembers = 15;

export const fitsCanvas = (box: LayerBox, width: number, height: number) =>
	box[2] <= width && box[3] <= height;

export type LayerRun = {
	text: string;
	style?: Partial<{
		similar_font_family: string;
		foreground_color: string;
		bold: boolean;
		italic: boolean;
		underline: boolean;
		strikethrough: boolean;
		shadow: boolean;
		translucent: boolean;
	}>;
};

export type LayerText = {
	name?: string;
	description?: string;
	ocr?: { text?: string; lines: { box: LayerBox; runs: LayerRun[] }[] };
	omitted?: true;
};

export const poyoLayerModel = "seedream-5.5-layerize";
export const layerOperation = "image-layer-decomposition";
export const poyoLayerRate = `${poyoLayerModel}:${layerOperation}` as const;
export const poyoLayerKey = {
	provider: "poyo",
	model: poyoLayerModel,
	route: "POST /api/generate/submit",
	operation: layerOperation,
} as const;

/** Media routes can name any manifest position. Ordinary sets still check their own limits. */
export function parseMediaPosition(segment: string) {
	return /^(?:[1-9][0-9]?|100)$/.test(segment) ? Number(segment) : null;
}

export type GalleryLayer = LayerText & {
	position: number;
	mime: "image/png" | "image/jpeg";
	width: number;
	height: number;
	size: number;
	box: LayerBox | null;
};

export const layerCountText = (count: number) =>
	count === 0 ? "No layers returned" : `${count} ${count === 1 ? "layer" : "layers"}`;
