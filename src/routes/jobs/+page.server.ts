import { error, fail, type RequestEvent } from "@sveltejs/kit";
import type { UploadActivity } from "#lib/shared/activity/activity.ts";
import { promptReadHeader } from "#lib/shared/prompts/jobs-read.ts";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, depends, request }) => {
	depends("studio:jobs");
	// Listing Gallery first records any missing file, so the jobs show it.
	await locals.studio.gallery.list();
	// A retry that finishes during the history read may have committed after it: one more reload
	// shows its saved count.
	const retriedBefore = await locals.studio.autoSave.missingRetries();
	const history = await locals.studio.jobs.history();
	const retriedAfter = await locals.studio.autoSave.missingRetries();
	// "Saving k of N" for each set whose try is running.
	const saving: Record<string, { saved: number; requested: number }> = {};
	// Sets whose Retry missing positions is queued or running; Jobs reloads until it ends.
	const retrying: Record<string, true> = {};
	const uploads: Record<string, UploadActivity> = {};
	for (const job of history.jobs) {
		const upload = job.state === "submitting" && locals.studio.activity.uploadFor(job);
		if (upload) uploads[job.id] = upload;
		const progress = locals.studio.autoSave.progress(job.id);
		if (progress) saving[job.id] = progress;
		if (retriedBefore.has(job.id) || retriedAfter.has(job.id)) retrying[job.id] = true;
	}
	const failures = [
		...history.jobs,
		...history.batches.flatMap((batch) => batch.requests.flatMap((request) => request.attempts)),
	]
		.filter(
			(job) =>
				job.state === "failed" ||
				job.state === "rejected" ||
				job.state === "unknown" ||
				job.state === "unsent" ||
				job.library === "failed",
		)
		.map(({ id }) => id);
	// Dispatch interruption events belong to the batch ID, even if no attempt exists.
	const candidates = failures.concat(history.batches.map(({ id }) => id));
	let reports: string[] = [];
	if (candidates.length) {
		const { diagnostics } = locals.studio;
		await diagnostics.ready;
		reports = await diagnostics.jobsWithReports(candidates).catch(() => []);
	}
	const claimIds = [...history.jobs, ...history.batches].map(({ id }) => id);
	const prompts = await locals.studio.prompts.previews(claimIds).catch(() => ({
		revision: null,
		state: "unavailable" as const,
		previews: {},
		studios: {} as Record<string, "image" | "video">,
	}));
	return {
		...history,
		uploads,
		saving,
		retrying,
		reports,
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
		await event.locals.studio.jobs.refresh(id);
		return { id, message: "" };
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
