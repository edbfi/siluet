import { error, fail, redirect } from "@sveltejs/kit";
import { parsePairReference } from "#lib/server/services/gallery/media-route.ts";
import { removalWords } from "#lib/shared/gallery/image-set.ts";
import { savedTitle } from "#lib/shared/gallery/saved-title.ts";
import type { Actions, PageServerLoad } from "./$types";

function pairQuery(url: URL) {
	return url.searchParams.has("position") || url.searchParams.has("revision");
}

function selection(url: URL) {
	const query = url.searchParams;
	if (query.size !== 2) return null;
	return parsePairReference({
		position: query.get("position") ?? "",
		revision: query.get("revision") ?? "",
	});
}

export const load: PageServerLoad = async ({ locals, params, url, request, parent }) => {
	const { gallery, autoSave } = locals.studio;
	if (pairQuery(url)) {
		const ref = selection(url);
		const pair = ref && (await gallery.pairDetail?.(params.jobId, request.signal));
		const selected = pair?.gallery?.members.find((m) => m.position === ref?.position);
		if (!selected || !("revision" in selected) || selected.revision !== ref?.revision)
			error(404, "Open the current file in Gallery before removing both files.");
		return {
			selected,
			jobId: params.jobId,
			kind: selected.position === 1 ? "Video" : "Last frame",
			description:
				"This removes the video and last frame, including any replacements saved before you confirm, and stops both saves. The job, available provider links and exported copies remain.",
		};
	}
	const { image, captured } = await parent();
	if (!image) error(404, "This item is no longer in Gallery.");
	const layers = image.layerCount !== undefined;
	const video = image.mime === "video/mp4";
	const kind = savedTitle(image);
	const files = layers
		? "the base image, layers and layer details"
		: image.members
			? captured
				? "every original and preview for this job"
				: removalWords(image.set?.saved ?? image.members.length, image.series)
			: video
				? "the video"
				: "the image";
	return {
		jobId: params.jobId,
		kind,
		description: `This deletes ${files} from this device and stops saving. You can still find the job and any provider links in Jobs.`,
		linksExpired:
			(layers || !!image.members) &&
			(await autoSave.linksExpired(params.jobId)) &&
			"The provider's links for this set have expired. After removal, Download again cannot recover it.",
	};
};

export const actions = {
	default: async ({ locals, request, params, url }) => {
		const fields = await request.formData();
		const confirm = fields.get("confirm");
		const count = Array.from(fields).length;
		const { gallery } = locals.studio;
		if (pairQuery(url) || confirm === "remove-both") {
			const ref = selection(url);
			if (
				!ref ||
				confirm !== "remove-both" ||
				count !== 3 ||
				fields.get("position") !== String(ref.position) ||
				fields.get("revision") !== ref.revision
			)
				return fail(400, { message: "Confirm both files from Gallery." });
			const result = await gallery
				.removeGalleryPair?.(
					params.jobId,
					ref.position,
					ref.revision,
					"remove-both",
					request.signal,
				)
				.catch(() => "error" as const);
			if (result === "error")
				return fail(503, {
					message: "Removal could not finish. Reopen Gallery to check both files.",
				});
			if (!result || result === "refused")
				return fail(409, { message: "Reopen the item in Gallery to confirm removal." });
			redirect(303, "/gallery");
		}
		if (confirm !== "remove" || count !== 1)
			return fail(400, { message: "Confirm removal of this item." });
		try {
			if (!(await gallery.remove(params.jobId)))
				return fail(409, { message: "This item can’t be removed here." });
		} catch {
			return fail(503, {
				message: "Removal could not finish. Check the installation directory and restart Siluet.",
			});
		}
		redirect(303, "/gallery");
	},
} satisfies Actions;
