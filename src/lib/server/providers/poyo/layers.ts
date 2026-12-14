import { standardProfile } from "../../../shared/gallery/limits";
import { layerBox, qualifiedLayerMembers } from "../../../shared/gallery/positioned-layers";
import { isRecord } from "../connection-check";
import { imageResultUrl, type PositionedEntry } from "../image-job";
import { privateLayerText } from "./layer-text";

export const poyoLayerOcrStatusBytes = 512 * 1024;
export type PoyoLayerResult = {
	kind: "positioned-layers";
	count: number;
	ocr: boolean;
	limits: { statusBytes: number };
};

export function positionedPoyoFiles(files: unknown, { count, ocr }: PoyoLayerResult, key: string) {
	if (
		count < 2 ||
		count > qualifiedLayerMembers ||
		!Array.isArray(files) ||
		!files.length ||
		files.length > count
	)
		return { unsupportedLayers: true } as const;
	const entries: PositionedEntry[] = [];
	for (const file of files) {
		if (!isRecord(file) || file.file_type !== "image" || !isRecord(file.layer))
			return { unsupportedLayers: true } as const;
		const { layer } = file;
		const index = layer.z_index;
		const url = imageResultUrl(file.file_url);
		if (
			typeof index !== "number" ||
			!Number.isInteger(index) ||
			index < 0 ||
			index >= files.length ||
			(entries.length === 0 && index !== 0) ||
			!url
		)
			return { unsupportedLayers: true } as const;
		const box = isRecord(layer.bounding_box) ? layerBox(layer.bounding_box.absolute) : null;
		if (index > 0 && !box) return { unsupportedLayers: true } as const;
		entries.push({
			index,
			url,
			box,
			width: file.width,
			height: file.height,
			format: file.format,
			contentType: file.content_type,
			size: file.file_size,
			...privateLayerText(
				{
					name: layer.name,
					description: layer.description,
					ocr: ocr ? layer.text_recognition : undefined,
				},
				standardProfile.edge,
				standardProfile.edge,
				key,
			),
		});
	}
	entries.sort((a, b) => a.index - b.index);
	return entries.every((entry, index) => entry.index === index)
		? { positionedLayers: entries }
		: ({ unsupportedLayers: true } as const);
}
