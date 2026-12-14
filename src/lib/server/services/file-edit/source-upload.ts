import { canonicalJson } from "../../../shared/media-catalog/canonical";
import { parseMp4StageDescriptor } from "../../../shared/media-staging/descriptor";
import { fileProviders } from "./file-providers";
import type { FileDispatch } from "./request";

/** Check every slot, including repeats. Zero means this operation accepts no MP4. */
export function matchesSourceUpload(
	live: FileDispatch,
	model: string | null,
	operation: string | null,
	route?: string,
) {
	const adapter = fileProviders[live.input.provider];
	const limit = adapter.mp4Limit(model, operation, route);
	if (!limit)
		return (
			!live.files.some(({ stage }) => stage.mime === "video/mp4") &&
			!live.slots.some((slot) => slot.kind === "file" && slot.stage.mime === "video/mp4")
		);
	return (
		live.video === adapter.video &&
		live.slots.length >= 1 &&
		live.slots.length <= limit &&
		live.files.length === live.slots.length &&
		live.slots.every((slot, index) => {
			const file = live.files[index];
			return (
				file?.position === index + 1 &&
				slot.kind === "file" &&
				!!parseMp4StageDescriptor(file.stage) &&
				canonicalJson(slot.stage) === canonicalJson(file.stage)
			);
		})
	);
}
