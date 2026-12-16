import { error, fail, type RequestEvent } from "@sveltejs/kit";
import type { Actions } from "./$types";

function readId(form: FormData) {
	const id = form.get("id");
	if (typeof id !== "string" || !id || id.length > 128) error(400, "Invalid job.");
	return id;
}

async function jobId({ request }: RequestEvent) {
	return readId(await request.formData());
}

export const actions = {
	remove: async (event) => {
		const form = await event.request.formData();
		const id = readId(form);
		const confirmation = form.get("confirm");
		if (confirmation !== "remove" && confirmation !== "retry")
			return fail(400, { id, message: "Confirm removal of all originals." });
		const { gallery } = event.locals.studio;
		try {
			if (await gallery.removeOriginals(id, confirmation))
				return { id, message: "Removed all originals for this job." };
			return fail(409, { id, message: "These originals are no longer available." });
		} catch {
			return fail(503, {
				id,
				message: "Removal could not finish. Check the installation directory and retry removal.",
			});
		}
	},
	leave: async (event) => {
		const id = await jobId(event);
		const outcome = await event.locals.studio.files.leave(id).catch(() => null);
		if (outcome === null)
			return fail(503, {
				id,
				message: "Couldn’t confirm whether you left the line. Check this job before trying again.",
			});
		if (outcome === "left") return { id, message: "" };
		if (outcome === "closing")
			return fail(503, {
				id,
				message: "Siluet is shutting down. Check this job after it restarts.",
			});
		return fail(409, {
			id,
			message:
				outcome === "started" ? "The upload already started." : "This job is no longer waiting.",
		});
	},
	lookup: async (event) => {
		const id = await jobId(event);
		await event.locals.studio.jobs.lookup(id);
		return { id, message: "Submission check finished. See the current job status." };
	},
	refresh: async (event) => {
		const id = await jobId(event);
		await event.locals.studio.jobs.refresh(id, "status");
		return { id, message: "" };
	},
	preview: async (event) => {
		const form = await event.request.formData();
		const id = readId(form);
		const revision = form.get("revision") ?? undefined;
		if (
			revision !== undefined &&
			(typeof revision !== "string" || !/^[0-9a-f]{32}$/.test(revision))
		)
			return fail(400, { id, message: "Invalid original revision." });
		if (await event.locals.studio.autoSave.retryPreview(id, revision))
			return { id, message: "Retrying the preview from the saved original." };
		return fail(409, { id, message: "This preview cannot be retried now." });
	},
	download: async (event) => {
		const id = await jobId(event);
		// Retry download and Download again arm the job; the worker downloads in the background.
		if (
			(await event.locals.studio.autoSave.retry(id)) ||
			(await event.locals.studio.jobs.refreshPausedSave(id))
		)
			return { id, message: "Download requested." };
		return fail(409, { id, message: "This result cannot be downloaded again now." });
	},
	missing: async (event) => {
		const id = await jobId(event);
		// Reads the recorded task again and fetches only the unavailable positions; never a POST.
		if (await event.locals.studio.autoSave.retryMissing(id))
			return { id, message: "Retrying the missing images." };
		return fail(409, { id, message: "The missing images cannot be retried now." });
	},
} satisfies Actions;
