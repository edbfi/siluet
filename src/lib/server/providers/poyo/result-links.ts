import { qualifiedLayerMembers } from "../../../shared/gallery/positioned-layers";
import { isRecord } from "../connection-check";
import { putResultFile, type ResultFile, validResultCount } from "../result-links";
import type { PoyoMedia } from "./status";

const otherRoles = new Set([
	"input",
	"source",
	"reference",
	"reference_image",
	"reference_video",
	"first_frame",
	"last_frame",
	"upload",
]);

function output(entry: unknown, media: "image" | "video"): ResultFile {
	if (
		!isRecord(entry) ||
		entry.file_type !== media ||
		("type" in entry && entry.type !== media) ||
		("role" in entry && entry.role !== media && entry.role !== "output") ||
		("label" in entry &&
			(typeof entry.label !== "string" ||
				!entry.label.trim() ||
				otherRoles.has(entry.label.trim().toLowerCase())))
	)
		return { state: "invalid" };
	return { entry, url: entry.file_url };
}

// Like the corresponding status contracts, the legacy single image counts images,
// while Seedream originals and video require one raw file. Placement, consecutive
// layers and local format declarations are Save checks, not link identities.
export function poyoResultFiles(files: unknown, media: PoyoMedia): (ResultFile | undefined)[] {
	if (!Array.isArray(files)) return [];
	if (media === "image") {
		const images = files.filter((entry) => isRecord(entry) && entry.file_type === "image");
		return images.length === 1 ? [output(images[0], "image")] : [];
	}
	if (media === "video" || "model" in media) {
		const type = media === "video" || media.kind === "h3-original" ? "video" : "image";
		return files.length === 1 ? [output(files[0], type)] : [];
	}
	const { count } = media;
	if (files.length > count) return [];
	const positions: (ResultFile | undefined)[] = [];
	if (media.kind === "positioned-layers") {
		if (!Number.isInteger(count) || count < 2 || count > qualifiedLayerMembers) return [];
		for (const entry of files) {
			if (isRecord(entry) && isRecord(entry.layer))
				putResultFile(positions, entry.layer.z_index, count, output(entry, "image"));
		}
	} else {
		if (!validResultCount(count)) return [];
		positions.length = count;
		for (const [index, entry] of files.entries()) positions[index] = output(entry, "image");
	}
	return positions;
}
