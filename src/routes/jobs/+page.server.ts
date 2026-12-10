import { error, fail, type RequestEvent } from "@sveltejs/kit";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, depends, request }) => {
	depends("studio:jobs");
	// Listing Gallery first records any missing file, so the jobs show it.
	await locals.studio.gallery.list();
	// A retry that finishes during the history read may have committed after it: one more reload
	// shows its saved count.
	const retriedBefore = locals.studio.autoSave.missingRetries();
	const history = await locals.studio.jobs.history();
	// "Saving k of N" for each set whose try is running.
	const saving: Record<string, { saved: number; requested: number }> = {};
	// Sets whose Retry missing positions is queued or running; Jobs reloads until it ends.
	const retrying: Record<string, true> = {};
	for (const job of history.jobs) {
		const progress = locals.studio.autoSave.progress(job.id);
		if (progress) saving[job.id] = progress;
		if (retriedBefore.has(job.id) || locals.studio.autoSave.retryingMissing(job.id))
			retrying[job.id] = true;
	}
	const claimIds = [...history.jobs, ...history.batches].map(({ id }) => id);
	const prompts = await locals.studio.prompts.previews(claimIds).catch(() => ({
		revision: null,
		state: "unavailable" as const,
		previews: {},
	}));
	return {
		...history,
		saving,
		retrying,
		now: Date.now(),
		prompts,
		promptRead: Number(request.headers.get(promptReadHeader)),
	};
};

async function jobId({ request }: RequestEvent) {
	const id = (await request.formData()).get("id");
	if (typeof id !== "string" || !id || id.length > 128) error(400, "Invalid job.");
	return id;
}

export const actions = {
	lookup: async (event) => {
		const id = await jobId(event);
		await event.locals.studio.jobs.lookup(id);
		return { id, message: "Submission check finished. See the current job status." };
	},
	refresh: async (event) => {
		const id = await jobId(event);
		await event.locals.studio.jobs.refresh(id);
		return { id, message: "" };
	},
	download: async (event) => {
		const id = await jobId(event);
		// Retry download and Download again arm the job; the worker downloads in the background.
		if (await event.locals.studio.autoSave.retry(id)) return { id, message: "Download requested." };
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
